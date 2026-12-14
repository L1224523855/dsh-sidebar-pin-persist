// dsh-sidebar-pin-persist — browser half
//
// The sidebar keeps its unpinned-panel list in a plain in-memory store
// (ui-sidebar's panel-pins.ts), so every restart resets it. This bundle makes
// that list survive a restart without editing the host: it wraps the sidebar
// slot entry's component and replaces the two props that carry pin state —
// `useEntryPins` (read) and `setPinned` (write) — with ones backed by this
// browser's localStorage.
//
// Why wrap the component instead of the entry's `inject` face: the renderer
// caches an entry's inject result on first render, while `entry.component` is
// read on every render. Wrapping the component therefore works no matter when
// this plugin activates.

window.__ModuleLoader__.load({
  id: 'dsh-sidebar-pin-persist',
  factory: (require) => {
    const React = require('react')

    const NS = 'sidebarPinPersist'
    /** localStorage key holding the unpinned panel ids. */
    const STORAGE_KEY = 'dsh.sidebar.pins.v1'
    /** Panel that always shows and can never be unpinned (ui-sidebar's fixed seat). */
    const FIXED_PANEL_ID = 'plugins'
    const LOG = '[dsh-sidebar-pin-persist]'

    const inject = ['slots']

    const noop = () => {}

    /** Read the saved unpinned ids; absent, unreadable or malformed data yields none. */
    function readSaved () {
      try {
        if (typeof localStorage === 'undefined') return []
        const raw = localStorage.getItem(STORAGE_KEY)
        if (raw === null) return []
        const parsed = JSON.parse(raw)
        if (!Array.isArray(parsed)) return []
        return parsed.filter((id) => typeof id === 'string' && id !== FIXED_PANEL_ID)
      } catch (_unreadable) {
        return []
      }
    }

    /** Write the unpinned ids; a failed write must not break the click that caused it. */
    function writeSaved (ids) {
      try {
        if (typeof localStorage === 'undefined') return
        localStorage.setItem(STORAGE_KEY, JSON.stringify(ids))
      } catch (error) {
        console.error(LOG, 'could not save the unpinned panel list:', error)
      }
    }

    // One snapshot source for the whole plugin: the renderer memoizes a hook per
    // source object, so it must keep a stable identity across renders.
    let unpinned = Object.freeze(readSaved())
    const listeners = new Set()

    function getSnapshot () { return unpinned }
    function subscribe (listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }

    /** Replace the unpinned list, notify only real changes, and persist. */
    function setUnpinned (next) {
      const previous = unpinned
      if (next.length === previous.length && next.every((id, index) => id === previous[index])) return
      unpinned = Object.freeze(next)
      writeSaved(unpinned)
      for (const listener of [...listeners]) {
        try {
          listener()
        } catch (error) {
          console.error(LOG, 'unpinned-list subscriber failed:', error)
        }
      }
    }

    /**
     * Pin or unpin one panel launcher and persist the result.
     * @param {string} id - Panel id.
     * @param {boolean} pinned - Whether the launcher shows in the sidebar.
     */
    function setPinned (id, pinned) {
      if (id === FIXED_PANEL_ID) return
      const current = unpinned
      if (pinned === !current.includes(id)) return
      setUnpinned(pinned ? current.filter((entry) => entry !== id) : [...current, id])
    }

    /** Marker property recording that one sidebar entry is already wrapped. */
    const WRAPPED = Symbol.for('dsh-sidebar-pin-persist.wrapped')

    /**
     * Build the wrapper around the sidebar component.
     * @param {object} Original - the registered sidebar component.
     * @returns the wrapper component.
     */
    function wrap (Original) {
      function SidebarPinPersist (props) {
        const ids = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
        const patched = {
          ...props,
          // The sidebar calls this as a hook; a plain selector over the snapshot
          // keeps call order unchanged and reads the restored list.
          useEntryPins: (selector) => selector(ids),
          setPinned,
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
     * Activate the plugin: keep the sidebar's pin list in localStorage.
     * @param {object} ctx - client root context.
     */
    function apply (ctx) {
      const slots = ctx.slots
      if (slots === undefined || typeof slots.entriesOfSlot !== 'function') {
        console.warn(LOG, 'slot registry unavailable; pin choices stay in memory')
        return
      }

      // The sidebar may already be registered, or register later (plugin reload,
      // HMR). Cover both: patch now, and again on every slot mutation.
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
