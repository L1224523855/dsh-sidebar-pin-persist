// Acceptance test: runs the shipped client.js against a faithful fake of the
// DSH client runtime (module loader, slot registry, React) plus a fake
// localStorage, and asserts the pin list survives a simulated restart.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const SOURCE = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const KEY = 'dsh.sidebar.pins.v1'

class MemoryStorage {
  #map = new Map()
  getItem (key) { return this.#map.has(key) ? this.#map.get(key) : null }
  setItem (key, value) { this.#map.set(key, String(value)) }
  removeItem (key) { this.#map.delete(key) }
  get length () { return this.#map.size }
  key (i) { return [...this.#map.keys()][i] ?? null }
}

// Fake React: createElement renders the child immediately, so the Original
// component records exactly the props the wrapper handed it.
const React = {
  createElement: (type, props) => type(props),
  useSyncExternalStore: (subscribe, getSnapshot) => {
    const unsubscribe = subscribe(() => {})
    try { return getSnapshot() } finally { unsubscribe() }
  },
}

function createSlots () {
  const records = new Map()
  const listeners = new Map()
  return {
    entriesOfSlot (key) {
      const record = records.get(key)
      if (record === undefined) throw new Error(`slot "${key}" is not declared`)
      return [...record]
    },
    subscribe (key, fn) {
      const set = listeners.get(key) ?? new Set()
      set.add(fn)
      listeners.set(key, set)
      return () => { set.delete(fn) }
    },
    // Mirrors SlotCore.markDirty: listeners run in a microtask, not inline.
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

// Boot one fresh module instance — this is the 'restart' boundary.
function boot (storage, slots) {
  const registered = []
  globalThis.window = { __ModuleLoader__: { load: (r) => registered.push(r) } }
  globalThis.localStorage = storage
  globalThis.document = { hidden: false, addEventListener () {}, removeEventListener () {} }
  new Function('window', SOURCE)(globalThis.window)
  assert.equal(registered.length, 1, 'the bundle must register exactly one module')
  assert.equal(registered[0].id, 'dsh-sidebar-pin-persist', 'module id must be the package name')
  const mod = registered[0].factory((specifier) => {
    if (specifier === 'react') return React
    throw new Error(`unexpected require: ${specifier}`)
  })
  assert.deepEqual(mod.inject, ['slots'], 'the bundle must declare its slots dependency')
  assert.equal(typeof mod.apply, 'function', 'the bundle must export apply')
  return mod
}

const disposers = []
function makeCtx (slots) {
  return {
    slots,
    effect (fn) { const d = fn(); disposers.push(d); return d },
  }
}

// A sidebar stand-in that records the pin props the wrapper injects.
function makeSidebar () {
  const seen = {}
  function Sidebar (props) {
    seen.props = props
    seen.ids = props.useEntryPins((value) => value)
    return null
  }
  return { Sidebar, seen }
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

/** Fresh install: declare a sidebar entry, activate, render once. */
function activate (storage) {
  const slots = createSlots()
  const { Sidebar, seen } = makeSidebar()
  const entry = { component: Sidebar }
  slots.declare('sidebar', [entry])
  boot(storage, slots).apply(makeCtx(slots))
  const render = () => entry.component({ useEntryPins: (sel) => sel([]) })
  return { slots, entry, seen, render, Sidebar }
}

// ------------------------------------------------- 1. the defect and the fix
check('a fresh browser starts with every panel pinned', () => {
  const { seen, render } = activate(new MemoryStorage())
  render()
  assert.deepEqual([...seen.ids], [], 'no panel may start unpinned')
})

check('unpinning persists the panel id', () => {
  const storage = new MemoryStorage()
  const { seen, render } = activate(storage)
  render()
  seen.props.setPinned('task-board', false)
  assert.equal(storage.getItem(KEY), JSON.stringify(['task-board']))
})

check('re-pinning persists the removal', () => {
  const storage = new MemoryStorage()
  const { seen, render } = activate(storage)
  render()
  seen.props.setPinned('task-board', false)
  seen.props.setPinned('task-board', true)
  assert.equal(storage.getItem(KEY), '[]')
})

check('the fixed plugins panel can never be unpinned', () => {
  const storage = new MemoryStorage()
  const { seen, render } = activate(storage)
  render()
  seen.props.setPinned('plugins', false)
  assert.equal(storage.getItem(KEY), null, 'the fixed panel must never be written')
})

check('unpinning twice is a no-op, not a duplicate row', () => {
  const storage = new MemoryStorage()
  const { seen, render } = activate(storage)
  render()
  seen.props.setPinned('task-board', false)
  seen.props.setPinned('task-board', false)
  assert.equal(storage.getItem(KEY), JSON.stringify(['task-board']))
})

// --------------------------------------------------------- 2. the restart
check('the unpinned list survives a restart', () => {
  const storage = new MemoryStorage()
  // Session one: unpin two panels.
  const first = activate(storage)
  first.render()
  first.seen.props.setPinned('task-board', false)
  first.seen.props.setPinned('skills', false)
  // Session two: a brand-new module instance over the same browser storage.
  const second = activate(storage)
  second.render()
  assert.deepEqual([...second.seen.ids].sort(), ['skills', 'task-board'])
})

check('a restored unpin actually hides that sidebar row', () => {
  const storage = new MemoryStorage()
  const first = activate(storage)
  first.render()
  first.seen.props.setPinned('task-board', false)
  const second = activate(storage)
  second.render()
  // The sidebar's own filter: `id === FIXED || !unpinned.includes(id)`.
  const rows = ['plugins', 'task-board', 'skills', 'schedules']
  const visible = rows.filter((id) => id === 'plugins' || !second.seen.ids.includes(id))
  assert.deepEqual(visible, ['plugins', 'skills', 'schedules'])
})

check('a restart keeps the sidebar collapsed list and More menu in agreement', () => {
  const storage = new MemoryStorage()
  const first = activate(storage)
  first.render()
  first.seen.props.setPinned('skills', false)
  const second = activate(storage)
  second.render()
  // More menu rows carry `pinned: !unpinned.includes(id)`.
  const entries = ['task-board', 'skills'].map((id) => ({ id, pinned: !second.seen.ids.includes(id) }))
  assert.deepEqual(entries, [{ id: 'task-board', pinned: true }, { id: 'skills', pinned: false }])
})

// ------------------------------------------------- 3. corrupt / hostile data
for (const [label, raw] of [
  ['not json', '{oops'],
  ['a bare string', '"nope"'],
  ['an object', '{"a":1}'],
  ['non-string members', '[1,2,null]'],
  ['the fixed panel', '["plugins"]'],
]) {
  check(`malformed storage is ignored: ${label}`, () => {
    const storage = new MemoryStorage()
    storage.setItem(KEY, raw)
    const { seen, render } = activate(storage)
    render()
    assert.deepEqual([...seen.ids], [], 'no pin may be restored from malformed data')
  })
}

check('a storage that throws on read still activates', () => {
  const storage = {
    getItem () { throw new Error('blocked') },
    setItem () { throw new Error('blocked') },
    removeItem () {},
  }
  const { entry, Sidebar } = activate(storage)
  assert.notEqual(entry.component, Sidebar, 'activation must still wrap the sidebar')
})

check('a storage that throws on write does not break the click', () => {
  const storage = {
    getItem () { return null },
    setItem () { throw new Error('quota') },
    removeItem () {},
  }
  const { seen, render } = activate(storage)
  render()
  assert.doesNotThrow(() => { seen.props.setPinned('task-board', false) })
  // A store change re-renders in React; re-render to read the new snapshot.
  render()
  assert.deepEqual([...seen.ids], ['task-board'], 'the in-memory list still updates')
})

// ------------------------------------------- 4. ordering and idempotence
await checkAsync('a sidebar that registers later is still wrapped', async () => {
  const storage = new MemoryStorage()
  const slots = createSlots()
  boot(storage, slots).apply(makeCtx(slots)) // nothing declared yet
  const { Sidebar } = makeSidebar()
  const entry = { component: Sidebar }
  slots.declare('sidebar', [entry])
  await Promise.resolve()
  assert.notEqual(entry.component, Sidebar, 'a later registration must be wrapped')
})

await checkAsync('wrapping is idempotent across repeated slot mutations', async () => {
  const { slots, entry } = activate(new MemoryStorage())
  const once = entry.component
  slots.touch('sidebar')
  slots.touch('sidebar')
  await Promise.resolve()
  assert.equal(entry.component, once, 'the entry must not be wrapped twice')
})

await checkAsync('unloading the plugin stops further patching', async () => {
  const storage = new MemoryStorage()
  const slots = createSlots()
  boot(storage, slots).apply(makeCtx(slots))
  for (const dispose of disposers.splice(0)) if (typeof dispose === 'function') dispose()
  const { Sidebar } = makeSidebar()
  const fresh = { component: Sidebar }
  slots.declare('sidebar', [fresh])
  await Promise.resolve()
  assert.equal(fresh.component, Sidebar, 'a disposed plugin must not keep patching')
})

check('a missing slot registry degrades instead of throwing', () => {
  const mod = boot(new MemoryStorage(), createSlots())
  assert.doesNotThrow(() => mod.apply({ slots: undefined, effect: (fn) => fn() }))
})

const failed = results.filter((r) => !r.ok)
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}`)
  if (!r.ok) console.log(`      ${r.error}`)
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
if (failed.length > 0) process.exitCode = 1
