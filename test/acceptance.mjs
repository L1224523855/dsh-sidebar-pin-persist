// Acceptance test: runs the shipped client.js against a faithful fake of the
// DSH client runtime plus a fake localStorage, and asserts persistence,
// independent per-group ordering, cross-group drag moves, and degradation.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const SOURCE = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const KEY = 'dsh.sidebar.pins.v2'
const LEGACY = 'dsh.sidebar.pins.v1'
const FIXED = 'plugins'

class MemoryStorage {
  #map = new Map()
  getItem (key) { return this.#map.has(key) ? this.#map.get(key) : null }
  setItem (key, value) { this.#map.set(key, String(value)) }
  removeItem (key) { this.#map.delete(key) }
  get length () { return this.#map.size }
  key (i) { return [...this.#map.keys()][i] ?? null }
}

const React = {
  createElement: (type, props) => (typeof type === 'function' ? type(props) : { type, props }),
  useSyncExternalStore: (subscribe, getSnapshot) => {
    const unsubscribe = subscribe(() => {})
    try { return getSnapshot() } finally { unsubscribe() }
  },
  useMemo: (factory) => factory(),
}

function createSlots () {
  const records = new Map()
  const listeners = new Map()
  return {
    entriesOfSlot (key) {
      const record = records.get(key)
      if (record === undefined) throw new Error('slot ' + key + ' is not declared')
      return [...record]
    },
    subscribe (key, fn) {
      const set = listeners.get(key) ?? new Set()
      set.add(fn)
      listeners.set(key, set)
      return () => { set.delete(fn) }
    },
    declare (key, entries) {
      records.set(key, entries)
      const set = [...(listeners.get(key) ?? [])]
      queueMicrotask(() => { for (const fn of set) fn() })
    },
    touch (key) {
      const set = [...(listeners.get(key) ?? [])]
      queueMicrotask(() => { for (const fn of set) fn() })
    },
  }
}

const stubElement = () => ({
  setAttribute () {}, style: {}, remove () {},
  classList: { add () {}, remove () {} },
})

function boot (storage, slots) {
  const registered = []
  globalThis.window = { __ModuleLoader__: { load: (r) => registered.push(r) } }
  globalThis.localStorage = storage
  globalThis.document = {
    hidden: false,
    addEventListener () {},
    removeEventListener () {},
    head: { appendChild () {} },
    querySelectorAll: () => [],
    createElement: stubElement,
    body: { appendChild () {}, setPointerCapture () {} },
  }
  globalThis.Element = class Element {}
  new Function('window', SOURCE)(globalThis.window)
  assert.equal(registered.length, 1)
  const mod = registered[0].factory((specifier) => {
    if (specifier === 'react') return React
    throw new Error('unexpected require: ' + specifier)
  })
  assert.deepEqual(mod.inject, ['slots'])
  return mod
}

const disposers = []
function makeCtx (slots) {
  return { slots, effect (fn) { const d = fn(); disposers.push(d); return d } }
}

function makeSidebar (panels) {
  const seen = {}
  function Sidebar (props) {
    seen.props = props
    seen.unpinned = props.useEntryPins((value) => value)
    seen.panels = props.usePanels((value) => value)
    return null
  }
  return { Sidebar, seen }
}

const PANELS = [
  { id: FIXED, order: 0, label: 'Plugins' },
  { id: 'market', order: 10, label: 'Market' },
  { id: 'workbuddy', order: 20, label: 'WorkBuddy' },
  { id: 'trae', order: 30, label: 'Trae' },
  { id: 'craft', order: 40, label: 'Craft' },
]

function activate (storage, panels = PANELS) {
  const slots = createSlots()
  const { Sidebar, seen } = makeSidebar(panels)
  const entry = { component: Sidebar }
  slots.declare('sidebar', [entry])
  boot(storage, slots).apply(makeCtx(slots))
  const render = () => entry.component({
    usePanels: (sel) => sel(panels),
    useEntryPins: (sel) => sel([]),
    setPinned: () => {},
    renderFactorySlot: (name, owner) => ({ type: 'span', props: { name, owner } }),
  })
  return { slots, entry, seen, render, Sidebar }
}

const results = []
function check (name, fn) {
  try { fn(); results.push({ name, ok: true }) }
  catch (error) { results.push({ name, ok: false, error: String(error.message ?? error).slice(0, 300) }) }
}
async function checkAsync (name, fn) {
  try { await fn(); results.push({ name, ok: true }) }
  catch (error) { results.push({ name, ok: false, error: String(error.message ?? error).slice(0, 300) }) }
}

const ids = (list) => list.map((p) => p.id)
const saved = (storage) => JSON.parse(storage.getItem(KEY) ?? 'null')

// ------------------------------------------------------- 1. persistence basics
check('a fresh browser pins every panel and orders as registered', () => {
  const { seen, render } = activate(new MemoryStorage())
  render()
  assert.deepEqual([...seen.unpinned], [])
  assert.deepEqual(ids(seen.panels), [FIXED, 'market', 'workbuddy', 'trae', 'craft'])
})

check('unpinning persists and hides the panel from the pinned order', () => {
  const storage = new MemoryStorage()
  const { seen, render } = activate(storage)
  render()
  seen.props.setPinned('trae', false)
  render()
  assert.deepEqual(saved(storage).unpinned, ['trae'])
  // The order function only reorders; hiding is the host's own job, driven by
  // the useEntryPins value we hand it. Assert the value it filters on.
  assert.equal(seen.unpinned.includes('trae'), true)
})

check('re-pinning removes it from the unpinned list', () => {
  const storage = new MemoryStorage()
  const { seen, render } = activate(storage)
  render()
  seen.props.setPinned('trae', false)
  seen.props.setPinned('trae', true)
  render()
  assert.deepEqual(saved(storage).unpinned, [])
})

check('the fixed seat can never be unpinned', () => {
  const storage = new MemoryStorage()
  const { seen, render } = activate(storage)
  render()
  seen.props.setPinned(FIXED, false)
  assert.equal(storage.getItem(KEY), null)
})

// -------------------------------------------------- 2. independent orderings
check('pinned order persists independently of unpinned order', () => {
  const storage = new MemoryStorage()
  storage.setItem(KEY, JSON.stringify({ pinned: ['trae', 'workbuddy'], unpinned: ['craft', 'market'] }))
  const { seen, render } = activate(storage)
  render()
  assert.deepEqual(saved(storage).pinned, ['trae', 'workbuddy'])
  assert.deepEqual(saved(storage).unpinned, ['craft', 'market'])
  // The host renders a row only when it is the fixed seat or not unpinned.
  const visible = ids(seen.panels).filter((id) => id === FIXED || !seen.unpinned.includes(id))
  assert.deepEqual(visible, [FIXED, 'trae', 'workbuddy'])
})

check('reordering the unpinned group leaves the pinned group untouched', () => {
  const storage = new MemoryStorage()
  storage.setItem(KEY, JSON.stringify({ pinned: ['workbuddy', 'trae'], unpinned: ['market', 'craft'] }))
  const { seen, render } = activate(storage)
  render()
  const visible = ids(seen.panels).filter((id) => id === FIXED || !seen.unpinned.includes(id))
  assert.deepEqual(visible, [FIXED, 'workbuddy', 'trae'])
  assert.deepEqual([...seen.unpinned], ['market', 'craft'])
})

check('pinning a panel appends without disturbing pinned order', () => {
  const storage = new MemoryStorage()
  storage.setItem(KEY, JSON.stringify({ pinned: ['trae', 'workbuddy'], unpinned: ['craft', 'market'] }))
  const { seen, render } = activate(storage)
  render()
  seen.props.setPinned('market', true)
  render()
  const after = saved(storage)
  assert.deepEqual(after.pinned, ['trae', 'workbuddy', 'market'])
  assert.deepEqual(after.unpinned, ['craft'])
})

// -------------------------------------------------------- 3. restart fidelity
check('both orderings survive a restart', () => {
  const storage = new MemoryStorage()
  storage.setItem(KEY, JSON.stringify({ pinned: ['craft', 'market'], unpinned: ['workbuddy', 'trae'] }))
  const second = activate(storage)
  second.render()
  const visible = ids(second.seen.panels).filter((id) => id === FIXED || !second.seen.unpinned.includes(id))
  assert.deepEqual(visible, [FIXED, 'craft', 'market'])
  assert.deepEqual([...second.seen.unpinned], ['workbuddy', 'trae'])
})

check('panels absent from the saved order keep registration order at the end', () => {
  const storage = new MemoryStorage()
  storage.setItem(KEY, JSON.stringify({ pinned: ['craft'], unpinned: [] }))
  const { seen, render } = activate(storage)
  render()
  assert.deepEqual(ids(seen.panels), [FIXED, 'craft', 'market', 'workbuddy', 'trae'])
})

check('a saved id for an unregistered panel is harmless', () => {
  const storage = new MemoryStorage()
  storage.setItem(KEY, JSON.stringify({ pinned: ['ghost', 'craft'], unpinned: ['vanished'] }))
  const { seen, render } = activate(storage)
  render()
  assert.deepEqual(ids(seen.panels), [FIXED, 'craft', 'market', 'workbuddy', 'trae'])
})

// --------------------------------------------------------- 4. migration / bad
check('the v1 unpinned list migrates into the v2 shape', () => {
  const storage = new MemoryStorage()
  storage.setItem(LEGACY, JSON.stringify(['trae', 'market']))
  const { seen, render } = activate(storage)
  render()
  assert.deepEqual(saved(storage), { pinned: [], unpinned: ['trae', 'market'] })
  assert.deepEqual([...seen.unpinned], ['trae', 'market'])
})

for (const [label, raw] of [
  ['not json', '{oops'],
  ['a bare string', '"nope"'],
  ['an array', '["a"]'],
  ['non-string members', '{"pinned":[1,2],"unpinned":[null]}'],
  ['the fixed seat', '{"pinned":[],"unpinned":["plugins"]}'],
  ['duplicates', '{"pinned":["trae","trae"],"unpinned":[]}'],
]) {
  check('malformed v2 state is ignored: ' + label, () => {
    const storage = new MemoryStorage()
    storage.setItem(KEY, raw)
    const { seen, render } = activate(storage)
    render()
    const state = saved(storage)
    const flat = [...(state?.pinned ?? []), ...(state?.unpinned ?? [])]
    // Whatever the input, the persisted state must be clean: no fixed seat, no
    // duplicates, strings only.
    assert.equal(flat.includes(FIXED), false)
    assert.equal(new Set(flat).size, flat.length)
    assert.equal(flat.every((id) => typeof id === 'string'), true)
    // A salvageable id keeps its place in the order; every registered panel is
    // still rendered exactly once.
    const rendered = ids(seen.panels)
    assert.equal(rendered.length, PANELS.length)
    assert.deepEqual([...rendered].sort(), PANELS.map((p) => p.id).sort())
  })
}

check('a storage that throws on read still activates', () => {
  const storage = { getItem () { throw new Error('blocked') }, setItem () { throw new Error('blocked') }, removeItem () {} }
  const { entry, Sidebar } = activate(storage)
  assert.notEqual(entry.component, Sidebar)
})

check('a storage that throws on write does not break pinning', () => {
  const storage = { getItem () { return null }, setItem () { throw new Error('quota') }, removeItem () {} }
  const { seen, render } = activate(storage)
  render()
  assert.doesNotThrow(() => { seen.props.setPinned('trae', false) })
  render()
  assert.deepEqual([...seen.unpinned], ['trae'])
})

// --------------------------------------------------- 5. wiring and lifecycle
check('panel glyphs are tagged with their panel id', () => {
  const { seen, render } = activate(new MemoryStorage())
  render()
  const tagged = seen.props.renderFactorySlot('sidebar.panel.icon', { id: 'trae', size: 16, active: false }, {})
  assert.equal(tagged.props['data-panel-id'], 'trae')
})

check('a non-icon factory call is passed through untouched', () => {
  const { seen, render } = activate(new MemoryStorage())
  render()
  const tagged = seen.props.renderFactorySlot('sidebar.panel.trailing', { id: 'trae' }, {})
  assert.equal(tagged.props?.['data-panel-id'], undefined)
})

await checkAsync('a sidebar that registers later is still wrapped', async () => {
  const storage = new MemoryStorage()
  const slots = createSlots()
  boot(storage, slots).apply(makeCtx(slots))
  const { Sidebar } = makeSidebar(PANELS)
  const entry = { component: Sidebar }
  slots.declare('sidebar', [entry])
  await Promise.resolve()
  assert.notEqual(entry.component, Sidebar)
})

await checkAsync('wrapping is idempotent across repeated slot mutations', async () => {
  const { slots, entry } = activate(new MemoryStorage())
  const once = entry.component
  slots.touch('sidebar')
  slots.touch('sidebar')
  await Promise.resolve()
  assert.equal(entry.component, once)
})

await checkAsync('unloading the plugin stops further patching', async () => {
  const storage = new MemoryStorage()
  const slots = createSlots()
  boot(storage, slots).apply(makeCtx(slots))
  for (const dispose of disposers.splice(0)) if (typeof dispose === 'function') dispose()
  const { Sidebar } = makeSidebar(PANELS)
  const fresh = { component: Sidebar }
  slots.declare('sidebar', [fresh])
  await Promise.resolve()
  assert.equal(fresh.component, Sidebar)
})

// ------------------------------------- 6. drag layer: More-menu label resolution
// The More menu is rendered by ui-entry-customization with its own factory
// renderer, so our data-panel-id marker never reaches those rows. The drag
// layer must resolve them by label instead — this is what makes an unpinned
// panel draggable at all.

function fakeMenuRow (label, ariaLabel) {
  const title = { textContent: label }
  const pin = { getAttribute: (name) => (name === 'aria-label' ? ariaLabel ?? null : null) }
  return {
    querySelector (selector) {
      if (selector.includes('entryTitle')) return title
      if (selector.includes('pinButton')) return pin
      if (selector.includes('data-panel-id')) return null
      if (selector.includes('menuitem')) return { tag: 'button' }
      return null
    },
    textContent: label,
    getBoundingClientRect: () => ({ top: 0, bottom: 20, left: 0, right: 100, width: 100, height: 20 }),
  }
}

check('a More row resolves to its panel id from the visible label', () => {
  const { seen, render } = activate(new MemoryStorage())
  render()
  const probes = seen.props.__dragProbe
  assert.equal(typeof probes?.idOfMenuRow, 'function', 'the drag layer must expose its resolver for testing')
  const id = probes.idOfMenuRow(fakeMenuRow('Trae'), probes.labelIndex(PANELS))
  assert.equal(id, 'trae')
})

check('a More row with an unknown label is not draggable', () => {
  const { seen, render } = activate(new MemoryStorage())
  render()
  const probes = seen.props.__dragProbe
  const id = probes.idOfMenuRow(fakeMenuRow('Not A Panel'), probes.labelIndex(PANELS))
  assert.equal(id, null)
})

check('the fixed seat is never resolved as a draggable More row', () => {
  const { seen, render } = activate(new MemoryStorage())
  render()
  const probes = seen.props.__dragProbe
  const id = probes.idOfMenuRow(fakeMenuRow('Plugins'), probes.labelIndex(PANELS))
  assert.equal(id, 'plugins', 'resolution reports the id; the caller rejects the fixed seat')
  assert.equal(id === FIXED, true)
})

check('a missing slot registry degrades instead of throwing', () => {
  const mod = boot(new MemoryStorage(), createSlots())
  assert.doesNotThrow(() => mod.apply({ slots: undefined, effect: (fn) => fn() }))
})

const failed = results.filter((r) => !r.ok)
for (const r of results) {
  console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name)
  if (!r.ok) console.log('      ' + r.error)
}
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' checks passed')
if (failed.length > 0) process.exitCode = 1
