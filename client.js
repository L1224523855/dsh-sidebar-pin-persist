// dsh-sidebar-pin-persist — browser half
//
// Two things the host does not do, both fixed without editing it:
//
// 1. Pin state is memory-only (ui-sidebar's panel-pins.ts), so every restart
//    resets which panels are pinned. We persist it in this browser.
// 2. Panel order is fixed at registration order. We add drag-and-drop reorder
//    with two INDEPENDENT orderings — one for the pinned list, one for the
//    unpinned list behind More — and let a panel be dragged across the
//    boundary in either direction.
//
// Both work by wrapping the sidebar slot entry's component and replacing the
// props that carry pin state and panel order (useEntryPins, setPinned,
// usePanels, renderFactorySlot). The renderer caches an entry's inject face on
// first render but re-reads entry.component every render, so wrapping the
// component is timing-independent.

window.__ModuleLoader__.load({
  id: 'dsh-sidebar-pin-persist',
  factory: (require) => {
    const React = require('react')

    /** Panel that always shows and can never be unpinned (ui-sidebar's fixed seat). */
    const FIXED_PANEL_ID = 'plugins'
    /** Current persisted shape. */
    const STORAGE_KEY = 'dsh.sidebar.pins.v2'
    /** Pre-ordering shape, read once for migration. */
    const LEGACY_KEY = 'dsh.sidebar.pins.v1'
    const LOG = '[dsh-sidebar-pin-persist]'
    /** Pointer travel before a press becomes a drag. */
    const DRAG_THRESHOLD = 4

    const inject = ['slots']
    const noop = () => {}

    // ---------------------------------------------------------------- storage

    /** Keep only usable ids: strings, not the fixed seat, no duplicates. */
    function cleanIds (value) {
      if (!Array.isArray(value)) return []
      const seen = new Set()
      const out = []
      for (const id of value) {
        if (typeof id !== 'string' || id === FIXED_PANEL_ID || seen.has(id)) continue
        seen.add(id)
        out.push(id)
      }
      return out
    }

    /** Write the state; a failed write must not break the interaction that caused it. */
    function writeSaved (value) {
      try {
        if (typeof localStorage === 'undefined') return
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ pinned: value.pinned, unpinned: value.unpinned }))
      } catch (error) {
        console.error(LOG, 'could not save the panel order:', error)
      }
    }

    /**
     * Read the saved state. Unreadable data degrades to empty; anything the
     * sanitizer had to change is written back, so a corrupt entry heals once
     * instead of being re-sanitized on every load.
     */
    function readSaved () {
      const empty = { pinned: [], unpinned: [] }
      try {
        if (typeof localStorage === 'undefined') return empty
        const raw = localStorage.getItem(STORAGE_KEY)
        if (raw !== null) {
          let parsed = null
          try {
            parsed = JSON.parse(raw)
          } catch (_notJson) {
            parsed = null
          }
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
            writeSaved(empty)
            return empty
          }
          const state = { pinned: cleanIds(parsed.pinned), unpinned: cleanIds(parsed.unpinned) }
          if (JSON.stringify(state) !== raw) writeSaved(state)
          return state
        }
        const legacy = localStorage.getItem(LEGACY_KEY)
        if (legacy === null) return empty
        let migrated = empty
        try {
          migrated = { pinned: [], unpinned: cleanIds(JSON.parse(legacy)) }
        } catch (_legacyNotJson) {
          migrated = empty
        }
        writeSaved(migrated)
        return migrated
      } catch (_unreadable) {
        return empty
      }
    }

    // ------------------------------------------------------------------ state

    let state = readSaved()
    const listeners = new Set()

    function getSnapshot () { return state }
    function subscribe (listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }

    /** Replace the state, notify only real changes, and persist. */
    function setState (next) {
      const same = next.pinned.length === state.pinned.length
        && next.pinned.every((id, i) => id === state.pinned[i])
        && next.unpinned.length === state.unpinned.length
        && next.unpinned.every((id, i) => id === state.unpinned[i])
      if (same) return
      state = { pinned: next.pinned, unpinned: next.unpinned }
      writeSaved(state)
      for (const listener of [...listeners]) {
        try {
          listener()
        } catch (error) {
          console.error(LOG, 'order subscriber failed:', error)
        }
      }
    }

    /**
     * Pin or unpin one panel, keeping each group's own order.
     * @param {string} id - Panel id.
     * @param {boolean} pinned - Whether the launcher shows in the sidebar.
     */
    function setPinned (id, pinned) {
      if (id === FIXED_PANEL_ID) return
      const isPinned = !state.unpinned.includes(id)
      if (pinned === isPinned) return
      const next = { pinned: state.pinned.slice(), unpinned: state.unpinned.slice() }
      if (pinned) {
        next.unpinned = next.unpinned.filter((entry) => entry !== id)
        if (!next.pinned.includes(id)) next.pinned.push(id)
      } else {
        next.pinned = next.pinned.filter((entry) => entry !== id)
        if (!next.unpinned.includes(id)) next.unpinned.push(id)
      }
      setState(next)
    }

    /**
     * Move one panel into a group at an index, materialising the full order.
     * @param {string} id - Panel id.
     * @param {'pinned'|'unpinned'} group - Destination group.
     * @param {number} index - Insertion index inside that group.
     * @param {string[]} visual - Current visual order of the destination group.
     */
    function movePanel (id, group, index, visual) {
      if (id === FIXED_PANEL_ID) return
      const next = { pinned: state.pinned.slice(), unpinned: state.unpinned.slice() }
      next.pinned = next.pinned.filter((entry) => entry !== id)
      next.unpinned = next.unpinned.filter((entry) => entry !== id)
      const base = (Array.isArray(visual) ? visual : (group === 'pinned' ? next.pinned : next.unpinned))
        .filter((entry) => entry !== id)
      const at = Math.max(0, Math.min(index, base.length))
      base.splice(at, 0, id)
      if (group === 'pinned') next.pinned = base
      else next.unpinned = base
      setState(next)
    }

    // ------------------------------------------------------------ panel order

    /**
     * Reorder registered panels: known ids in their persisted order, then
     * never-ordered panels in registration order. The fixed seat keeps its slot.
     * @param {Array} panels - Registered panels, as the host sorted them.
     * @param {object} order - Persisted order state.
     * @returns the reordered array.
     */
    function orderPanels (panels, order) {
      if (!Array.isArray(panels) || panels.length === 0) return panels
      const rank = new Map()
      let next = 0
      for (const id of order.pinned) rank.set(id, next++)
      for (const id of order.unpinned) rank.set(id, next++)
      const movable = panels.filter((panel) => panel && panel.id !== FIXED_PANEL_ID)
      const known = movable.filter((panel) => rank.has(panel.id))
        .sort((a, b) => rank.get(a.id) - rank.get(b.id))
      const unknown = movable.filter((panel) => !rank.has(panel.id))
      const ordered = [...known, ...unknown]
      const out = panels.slice()
      let cursor = 0
      for (let i = 0; i < out.length; i += 1) {
        if (out[i] && out[i].id === FIXED_PANEL_ID) continue
        out[i] = ordered[cursor]
        cursor += 1
      }
      return out
    }

    // ------------------------------------------------------------- drag layer

    let drag = null
    let swallowClick = false
    let styleInjected = false
    /** Latest registered panel list, published by the wrapper for label lookups. */
    let knownPanels = []

    function injectStyle () {
      if (styleInjected || typeof document === 'undefined') return
      styleInjected = true
      const style = document.createElement('style')
      style.setAttribute('data-dsh-sidebar-pin-persist', '')
      style.textContent = [
        '.dsh-pin-drag-ghost{position:fixed;z-index:2147483000;pointer-events:none;padding:4px 10px;border-radius:6px;',
        'font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary,#1f2328);background:var(--dsw-alias-bg-elevated,#fff);',
        'box-shadow:0 4px 14px rgba(0,0,0,.18);opacity:.95;white-space:nowrap}',
        '.dsh-pin-drag-source{opacity:.4}',
        '.dsh-pin-drop-line{position:fixed;z-index:2147483000;pointer-events:none;height:2px;border-radius:1px;',
        'background:var(--dsw-alias-label-primary,#1f2328)}',
        '.dsh-pin-drop-target{outline:2px solid var(--dsw-alias-label-primary,#1f2328);outline-offset:-2px;border-radius:6px}',
      ].join('')
      document.head.appendChild(style)
    }

    /** The panel-list nav: the one carrying the More launcher. */
    function findNav () {
      if (typeof document === 'undefined') return null
      for (const nav of document.querySelectorAll('nav')) {
        if (nav.querySelector('button[aria-haspopup="menu"]') !== null) return nav
      }
      return null
    }

    /** Panel id carried by the glyph wrapper inside one row element. */
    function idOfRow (row) {
      const marked = row.querySelector('[data-panel-id]')
      if (marked === null) return null
      const id = marked.getAttribute('data-panel-id')
      return id === null || id === '' ? null : id
    }

    /** Collect the pinned rows in visual order. */
    function pinnedRows (nav) {
      const rows = []
      for (const button of nav.querySelectorAll('button[class*="panelRow"]')) {
        if (button.getAttribute('aria-haspopup') === 'menu') continue
        const entry = button.parentElement
        if (entry === null) continue
        const id = idOfRow(entry)
        if (id === null) continue
        rows.push({ id, row: entry, rect: entry.getBoundingClientRect() })
      }
      return rows
    }

    function moreButton (nav) { return nav.querySelector('button[aria-haspopup="menu"]') }

    /** Whether the More menu is currently open. */
    function moreOpen (nav) {
      const button = moreButton(nav)
      return button !== null && button.getAttribute('aria-expanded') === 'true'
    }

    /**
     * Label -> panel id for every registered panel.
     *
     * The More menu is rendered by ui-entry-customization with its OWN factory
     * renderer, so our data-panel-id marker never reaches those rows. Resolve
     * them by the visible label instead, which is the only identity both sides
     * share. Duplicate labels resolve to the first registration; that only
     * affects which of two identically named panels a menu row means.
     */
    function labelIndex (panels) {
      const index = new Map()
      for (const panel of panels) {
        if (panel === undefined || panel === null || panel.label === undefined) continue
        const label = String(panel.label).trim()
        if (label === '' || index.has(label)) continue
        index.set(label, panel.id)
      }
      return index
    }

    /** Panel id a menu row stands for, from its label text. */
    function idOfMenuRow (item, index) {
      const marked = idOfRow(item)
      if (marked !== null) return marked
      const title = item.querySelector('span[class*="entryTitle"]')
      const label = (title === null ? item.textContent : title.textContent) || ''
      const key = label.trim()
      if (key === '') return null
      if (index.has(key)) return index.get(key)
      // The pin affordance's aria-label is "Pin <name>"; use it as a fallback.
      const pin = item.querySelector('button[class*="pinButton"]')
      const aria = pin === null ? null : pin.getAttribute('aria-label')
      if (aria !== null) {
        const match = /[（(]?(.+?)[）)]?$/.exec(aria)
        if (match !== null && index.has(match[1].trim())) return index.get(match[1].trim())
      }
      return null
    }

    /** Unpinned rows currently listed in the open More menu, in visual order. */
    function menuRows (index) {
      const rows = []
      if (typeof document === 'undefined') return rows
      for (const item of document.querySelectorAll('div[class*="itemWrap"]')) {
        if (item.querySelector('button[role="menuitem"]') === null) continue
        const id = idOfMenuRow(item, index)
        if (id === null) continue
        rows.push({ id, row: item, rect: item.getBoundingClientRect() })
      }
      return rows
    }

    /** Insertion index for a pointer position among vertical row rects. */
    function indexAt (rows, y) {
      let index = 0
      for (const { rect } of rows) {
        if (y > rect.top + rect.height / 2) index += 1
      }
      return index
    }

    function labelOf (row) {
      const text = (row.textContent || '').trim()
      return text.length > 0 ? text.slice(0, 40) : '面板'
    }

    function beginDrag (event, id, row, group) {
      if (typeof document === 'undefined' || event.button !== 0) return
      injectStyle()
      drag = {
        id,
        group,
        row,
        startX: event.clientX,
        startY: event.clientY,
        active: false,
        ghost: null,
        line: null,
        target: null,
      }
    }

    /** Resolve the drop target under the pointer. */
    function resolveTarget (x, y) {
      const nav = findNav()
      if (nav === null) return null
      const pinned = pinnedRows(nav)
      const more = moreButton(nav)
      const index = labelIndex(knownPanels)
      const menu = menuRows(index)

      // Over an open More row: reorder the unpinned group at that row.
      if (menu.length > 0) {
        const first = menu[0].rect
        const last = menu[menu.length - 1].rect
        if (y >= first.top - 6 && y <= last.bottom + 6) {
          const visible = menu.filter((entry) => entry.id !== drag.id)
          return { group: 'unpinned', index: indexAt(visible, y), visual: menu.map((e) => e.id), rows: visible }
        }
      }

      if (more !== null) {
        const rect = more.getBoundingClientRect()
        if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
          // Hovering the More launcher opens the unpinned list so the pointer
          // can continue into a specific slot. Dropping here without entering
          // the menu still moves the panel to the end of the unpinned group.
          if (!moreOpen(nav) && openMore(more)) drag.openedMore = true
          return { group: 'unpinned', index: Number.MAX_SAFE_INTEGER, visual: state.unpinned.slice(), rows: [], more: rect }
        }
      }

      if (pinned.length > 0) {
        const first = pinned[0].rect
        const last = pinned[pinned.length - 1].rect
        const navRect = nav.getBoundingClientRect()
        const bottom = more === null ? last.bottom : Math.max(last.bottom, more.getBoundingClientRect().bottom)
        if (y >= first.top - 6 && y <= bottom + 6 && x >= navRect.left && x <= navRect.right) {
          const visible = pinned.filter((entry) => entry.id !== drag.id)
          return { group: 'pinned', index: indexAt(visible, y), visual: pinned.map((e) => e.id), rows: visible }
        }
      }
      return null
    }

    /**
     * Open the More menu without selecting anything.
     * @returns whether this call is what opened it.
     */
    function openMore (button) {
      if (button === null) return false
      if (button.getAttribute('aria-expanded') === 'true') return false
      button.click()
      return true
    }

    function paintTarget (target) {
      if (drag.line === null) {
        drag.line = document.createElement('div')
        drag.line.className = 'dsh-pin-drop-line'
        document.body.appendChild(drag.line)
      }
      const nav = findNav()
      const button = nav === null ? null : moreButton(nav)
      if (target.more !== undefined) {
        drag.line.style.display = 'none'
        if (button !== null) button.classList.add('dsh-pin-drop-target')
        return
      }
      if (button !== null) button.classList.remove('dsh-pin-drop-target')
      const rows = target.rows
      let top
      let left
      let width
      if (rows.length === 0) {
        if (nav === null) { drag.line.style.display = 'none'; return }
        const rect = nav.getBoundingClientRect()
        top = rect.top + 4
        left = rect.left + 8
        width = rect.width - 16
      } else {
        const index = Math.max(0, Math.min(target.index, rows.length))
        const ref = index < rows.length ? rows[index].rect : rows[rows.length - 1].rect
        top = index >= rows.length ? ref.bottom : ref.top
        left = ref.left
        width = ref.width
      }
      drag.line.style.display = 'block'
      drag.line.style.top = top + 'px'
      drag.line.style.left = left + 'px'
      drag.line.style.width = width + 'px'
    }

    function clearPaint () {
      if (drag === null) return
      if (drag.line !== null) drag.line.style.display = 'none'
      const nav = findNav()
      const button = nav === null ? null : moreButton(nav)
      if (button !== null) button.classList.remove('dsh-pin-drop-target')
    }

    function onPointerMove (event) {
      if (drag === null) return
      if (!drag.active) {
        const dx = event.clientX - drag.startX
        const dy = event.clientY - drag.startY
        if (Math.abs(dx) < DRAG_THRESHOLD && Math.abs(dy) < DRAG_THRESHOLD) return
        drag.active = true
        drag.row.classList.add('dsh-pin-drag-source')
        const ghost = document.createElement('div')
        ghost.className = 'dsh-pin-drag-ghost'
        ghost.textContent = labelOf(drag.row)
        document.body.appendChild(ghost)
        drag.ghost = ghost
      }
      if (drag.ghost !== null) {
        drag.ghost.style.left = (event.clientX + 12) + 'px'
        drag.ghost.style.top = (event.clientY + 10) + 'px'
      }
      const target = resolveTarget(event.clientX, event.clientY)
      drag.target = target
      if (target === null) clearPaint()
      else paintTarget(target)
    }

    function finishDrag () {
      if (drag === null) return
      const session = drag
      drag = null
      if (session.ghost !== null) session.ghost.remove()
      if (session.line !== null) session.line.remove()
      session.row.classList.remove('dsh-pin-drag-source')
      const nav = findNav()
      const button = nav === null ? null : moreButton(nav)
      if (button !== null) button.classList.remove('dsh-pin-drop-target')
      if (!session.active) return
      swallowClick = true
      setTimeout(() => { swallowClick = false }, 0)
      const target = session.target
      if (target !== null) {
        const index = target.index === Number.MAX_SAFE_INTEGER
          ? (target.visual || []).filter((entry) => entry !== session.id).length
          : target.index
        movePanel(session.id, target.group, index, target.visual)
      }
      // Leave the sidebar as we found it: a menu we opened for the drag closes
      // again once the drop has landed, so closing cannot disturb the move.
      if (session.openedMore && nav !== null && moreOpen(nav) && button !== null) button.click()
    }

    function onPointerDown (event) {
      if (event.button !== 0 || drag !== null) return
      const nav = findNav()
      if (nav === null) return
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('button[class*="panelUnpin"],button[class*="pinButton"]') !== null) return

      const menuRow = target.closest('div[class*="itemWrap"]')
      if (menuRow !== null && menuRow.querySelector('button[role="menuitem"]') !== null) {
        const id = idOfMenuRow(menuRow, labelIndex(knownPanels))
        if (id !== null && id !== FIXED_PANEL_ID) beginDrag(event, id, menuRow, 'unpinned')
        return
      }

      const rowButton = target.closest('button[class*="panelRow"]')
      if (rowButton === null || rowButton.getAttribute('aria-haspopup') === 'menu') return
      const entry = rowButton.parentElement
      if (entry === null) return
      const id = idOfRow(entry)
      if (id === null || id === FIXED_PANEL_ID) return
      beginDrag(event, id, entry, 'pinned')
    }

    function onPointerUp () { finishDrag() }

    function onPointerCancel () {
      if (drag === null) return
      const session = drag
      drag = null
      if (session.ghost !== null) session.ghost.remove()
      if (session.line !== null) session.line.remove()
      session.row.classList.remove('dsh-pin-drag-source')
    }

    /** Swallow the click a finished drag would otherwise turn into. */
    function onClickCapture (event) {
      if (!swallowClick) return
      swallowClick = false
      event.stopPropagation()
      event.preventDefault()
    }

    function installDrag () {
      if (typeof document === 'undefined') return noop
      injectStyle()
      document.addEventListener('pointerdown', onPointerDown, true)
      document.addEventListener('pointermove', onPointerMove, true)
      document.addEventListener('pointerup', onPointerUp, true)
      document.addEventListener('pointercancel', onPointerCancel, true)
      document.addEventListener('click', onClickCapture, true)
      return () => {
        document.removeEventListener('pointerdown', onPointerDown, true)
        document.removeEventListener('pointermove', onPointerMove, true)
        document.removeEventListener('pointerup', onPointerUp, true)
        document.removeEventListener('pointercancel', onPointerCancel, true)
        document.removeEventListener('click', onClickCapture, true)
      }
    }

    // ------------------------------------------------------------------ wrapper

    const WRAPPED = Symbol.for('dsh-sidebar-pin-persist.wrapped')

    /**
     * Build the wrapper around the sidebar component.
     * @param {object} Original - the registered sidebar component.
     * @returns the wrapper component.
     */
    function wrap (Original) {
      function SidebarPinPersist (props) {
        const order = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
        const panels = typeof props.usePanels === 'function' ? props.usePanels((value) => value) : undefined
        const ordered = React.useMemo(
          () => (panels === undefined ? panels : orderPanels(panels, order)),
          [panels, order],
        )
        // The drag layer runs outside React, so publish the live panel list for
        // its label lookups.
        knownPanels = Array.isArray(panels) ? panels : knownPanels
        const renderFactorySlot = props.renderFactorySlot
        const patched = {
          ...props,
          useEntryPins: (selector) => selector(order.unpinned),
          setPinned,
        }
        if (ordered !== undefined) patched.usePanels = (selector) => selector(ordered)
        // Test seam: the drag layer runs outside React, so expose its pure
        // helpers on the props it already hands the host. Not read by the host.
        patched.__dragProbe = { idOfMenuRow, labelIndex, orderPanels, moreOpen }
        if (typeof renderFactorySlot === 'function') {
          patched.renderFactorySlot = (name, owner, options) => {
            const rendered = renderFactorySlot(name, owner, options)
            if (name !== 'sidebar.panel.icon' || owner === undefined || owner.id === undefined) return rendered
            return React.createElement('span', {
              'data-panel-id': owner.id,
              style: { display: 'contents' },
            }, rendered)
          }
        }
        return React.createElement(Original, patched)
      }
      SidebarPinPersist.displayName = 'SidebarPinPersist'
      return SidebarPinPersist
    }

    /** Wrap the live sidebar entry once; a later re-registration is wrapped again. */
    function patchSidebar (slots) {
      let entries
      try {
        entries = slots.entriesOfSlot('sidebar')
      } catch (_notDeclared) {
        return
      }
      if (!Array.isArray(entries)) return
      for (const entry of entries) {
        if (!entry || entry[WRAPPED] === true) continue
        if (typeof entry.component !== 'function') continue
        entry.component = wrap(entry.component)
        entry[WRAPPED] = true
      }
    }

    /**
     * Activate the plugin: persist pin state and order, and add drag reordering.
     * @param {object} ctx - client root context.
     */
    function apply (ctx) {
      const slots = ctx.slots
      if (slots === undefined || typeof slots.entriesOfSlot !== 'function') {
        console.warn(LOG, 'slot registry unavailable; pin choices stay in memory')
        return
      }

      ctx.effect(() => installDrag(), 'sidebar-pin-persist-drag')

      const patch = () => { patchSidebar(slots) }
      ctx.effect(() => {
        patch()
        if (typeof slots.subscribe !== 'function') return noop
        return slots.subscribe('sidebar', patch)
      }, 'sidebar-pin-persist')
    }

    return { inject, apply }
  },
})
