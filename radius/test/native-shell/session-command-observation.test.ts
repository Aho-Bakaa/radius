import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { electronWindowDriver, type NativeSessionWindow } from '@inspector/browser-runtime/electron'
import { BrowserWindowSession } from '@inspector/browser-runtime/session'
import type { BrowserTabObservation, BrowserTabSelection, BrowserWindowEvent, BrowserWindowModel } from '@inspector/browser-runtime/contracts'

// Causal characterization of the existing contract, not a simulated native
// freshness API. Events are explicitly released; no timers or performance work.
// Until native provides metadata-complete observation identity, a command receipt
// or an event seen during execution cannot certify that another read is redundant.
function fixture(t: { after(callback: () => void): void }) {
  const trace: string[] = []
  const events: BrowserWindowEvent[] = []
  const errors: unknown[] = []
  let model: BrowserWindowModel = {
    revision: 1, layoutRevision: 1, ids: [1, 2], activeTabId: 1,
    states: [{ id: 1, title: 'One', highlighted: true }, { id: 2, title: 'Two', highlighted: false }],
    groups: [], layout: { slots: [1, 2].map(id => ({ id: `slot-${id}`,
      root: { kind: 'leaf' as const, id: `cell-${id}`, tabId: id } })),
    activeSlotId: 'slot-1', focusedCellId: 'cell-1' },
  }
  let afterSelection = () => {}
  let readFailure: Error | undefined
  const native = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    getBrowserTabModelSnapshot: () => {
      trace.push('read')
      if (readFailure) { const error = readFailure; readFailure = undefined; throw error }
      return structuredClone(model)
    },
    selectBrowserTab: (target: BrowserTabSelection) => {
      assert.equal(target.kind, 'tab')
      if (target.kind !== 'tab') throw Error('Fixture requires an explicit tab')
      trace.push(`select:${target.tabId}`)
      const changed = model.activeTabId !== target.tabId
      model = { ...model, layoutRevision: model.layoutRevision + Number(changed), activeTabId: target.tabId,
        states: model.states.map(state => ({ ...state, highlighted: state.id === target.tabId })),
        layout: { ...model.layout, activeSlotId: `slot-${target.tabId}`, focusedCellId: `cell-${target.tabId}` } }
      afterSelection()
      trace.push('receipt')
      return { success: true, changed, activeTabId: target.tabId,
        revision: model.revision, layoutRevision: model.layoutRevision }
    },
    // Required entry points not exercised by these selection tests.
    applyBrowserTabModelTransaction: () => { throw Error('Unexpected transaction') },
    requestCloseBrowserTab: async () => { throw Error('Unexpected close') },
  })
  const driver = electronWindowDriver(native as unknown as NativeSessionWindow, {
    newTabOptions: () => { throw Error('Unexpected create') },
    confirmBeforeUnload: async () => { throw Error('Unexpected prompt') },
    requestFocus: (tabId, focus) => { trace.push(`focus:${tabId}:${focus}`) },
  })
  const session = new BrowserWindowSession(driver, error => errors.push(error))
  t.after(() => { session.dispose(); assert.deepEqual(errors, []) })
  session.start()
  session.subscribe(event => {
    events.push(event)
    trace.push(event.type === 'snapshot' ? 'snapshot' : `change:${event.change.revision}`)
  })
  trace.length = 0
  return {
    native, driver, session, events, trace,
    select: (tabId: number) => session.execute({ type: 'select', target: { kind: 'tab', tabId }, focus: 'preserve' }),
    emit() { trace.push('event'); native.emit('browser-tab-model-changed') },
    metadata(patch: Partial<BrowserTabObservation>) {
      model = { ...model, states: model.states.map(state => state.id === 2 ? { ...state, ...patch, id: 2 } : state) }
    },
    afterSelection(callback: () => void) { afterSelection = callback },
    advanceNativeRevision() { model = { ...model, revision: model.revision + 1 } },
    failNextRead() { readFailure = Error('snapshot unavailable') },
  }
}

function changes(events: BrowserWindowEvent[]) {
  return events.flatMap(event => event.type === 'change' ? [event.change] : [])
}

test('command read precedes deferred native echo; an identical echo reads but does not publish again', async t => {
  const f = fixture(t)
  await f.select(2)
  const committed = f.session.getSnapshot()
  assert.equal(committed.model.activeTabId, 2)
  assert.deepEqual(f.trace, ['select:2', 'receipt', 'focus:2:preserve', 'read', 'change:2'])
  f.emit()
  assert.deepEqual(f.trace, ['select:2', 'receipt', 'focus:2:preserve', 'read', 'change:2', 'event', 'read'])
  assert.equal(f.session.getSnapshot(), committed)
  assert.equal(changes(f.events).length, 1)
})

test('the event after a command can carry fresh page metadata with identical native revisions', async t => {
  const f = fixture(t)
  await f.select(2)
  const committed = f.session.getSnapshot()
  const metadata = { nested: { value: 'fresh' } }
  f.metadata({ title: 'Loaded', url: 'https://example.test/loaded', loading: false,
    favicons: ['https://example.test/icon.png'], audible: true, metadata })
  f.emit()
  const fresh = f.session.getSnapshot()
  assert.equal(fresh.model.revision, committed.model.revision)
  assert.equal(fresh.model.layoutRevision, committed.model.layoutRevision)
  assert.deepEqual(changes(f.events).map(change => [change.previousRevision, change.revision]), [[1, 2], [2, 3]])
  assert.deepEqual(changes(f.events)[1].upserted, [{ ...committed.model.states[1], title: 'Loaded',
    url: 'https://example.test/loaded', loading: false, favicons: ['https://example.test/icon.png'], audible: true, metadata }])
  metadata.nested.value = 'later external mutation'
  assert.deepEqual(fresh.model.states[1].metadata, { nested: { value: 'fresh' } })
  assert.equal(committed.model.states[1].title, 'Two')
})

test('a deferred native revision remains an ordered observation even when topology is already current', async t => {
  const f = fixture(t)
  await f.select(2)
  const committed = f.session.getSnapshot()
  f.advanceNativeRevision()
  f.emit()
  const observed = changes(f.events)
  assert.deepEqual(observed.map(change => [change.previousRevision, change.revision, change.nativeRevision]),
    [[1, 2, 1], [2, 3, 2]])
  assert.deepEqual(observed[1].upserted, [])
  assert.equal(observed[1].ids, undefined)
  assert.equal(observed[1].layout, undefined)
  assert.equal(f.session.getSnapshot().model.activeTabId, committed.model.activeTabId)
  assert.deepEqual(f.trace, ['select:2', 'receipt', 'focus:2:preserve', 'read', 'change:2', 'event', 'read', 'change:3'])
})

test('a synchronous event during a command does not cover metadata changed before its receipt', async t => {
  const f = fixture(t)
  f.afterSelection(() => {
    f.emit()
    f.metadata({ title: 'After observed selection' })
  })
  await f.select(2)
  assert.deepEqual(f.trace, ['select:2', 'event', 'read', 'change:2', 'receipt', 'focus:2:preserve', 'read', 'change:3'])
  assert.equal(f.session.getSnapshot().model.states[1].title, 'After observed selection')
  const observed = changes(f.events)
  assert.deepEqual(observed.map(change => [change.nativeRevision, change.layoutRevision]), [[1, 2], [1, 2]])
  assert.equal(observed[0].upserted.find(state => state.id === 2)?.title, 'Two')
  assert.equal(observed[1].upserted[0].title, 'After observed selection')
})

test('an observation during an asynchronous command cannot replace its completion read', async t => {
  const f = fixture(t)
  let release = () => {}
  const pending = new Promise<void>(resolve => { release = resolve })
  const execute = f.driver.execute
  f.driver.execute = async command => {
    const result = await execute(command)
    await pending
    return result
  }
  const completion = f.select(2)
  f.emit()
  f.metadata({ title: 'Changed while command awaited' })
  release()
  await completion
  assert.deepEqual(f.trace, ['select:2', 'receipt', 'focus:2:preserve', 'event', 'read', 'change:2', 'read', 'change:3'])
  assert.equal(f.session.getSnapshot().model.states[1].title, 'Changed while command awaited')
  assert.deepEqual(changes(f.events).map(change => change.previousRevision), [1, 2])
})

test('two completed commands publish both selections before a coalesced observer echo', async t => {
  const f = fixture(t)
  await f.select(2)
  await f.select(1)
  assert.deepEqual(changes(f.events).map(change => [change.revision, change.activeTabId]), [[2, 2], [3, 1]])
  const latest = f.session.getSnapshot()
  f.emit()
  assert.equal(f.session.getSnapshot(), latest)
  assert.deepEqual(f.trace, ['select:2', 'receipt', 'focus:2:preserve', 'read', 'change:2',
    'select:1', 'receipt', 'focus:1:preserve', 'read', 'change:3', 'event', 'read'])
})

test('same-revision reentrant metadata is delivered after the command observation to every subscriber', async t => {
  const f = fixture(t)
  const first: number[] = [], second: number[] = []
  f.session.subscribe(event => {
    if (event.type !== 'change') return
    first.push(event.change.revision)
    if (event.change.revision === 2) {
      f.metadata({ title: 'From observer' })
      f.emit()
    }
  })
  f.session.subscribe(event => { if (event.type === 'change') second.push(event.change.revision) })
  await f.select(2)
  assert.deepEqual(first, [2, 3])
  assert.deepEqual(second, [2, 3])
  assert.deepEqual(f.trace, ['select:2', 'receipt', 'focus:2:preserve', 'read', 'change:2', 'event', 'read', 'change:3'])
  assert.equal(f.session.getSnapshot().model.states[1].title, 'From observer')
})

test('a no-op selection receipt does not certify unchanged page metadata', async t => {
  const f = fixture(t)
  await f.select(2)
  const previous = f.session.getSnapshot()
  f.trace.length = 0
  f.afterSelection(() => { f.metadata({ title: 'No structural change', loading: true }) })
  const receipt = await f.select(2)
  assert.deepEqual(receipt, { success: true, changed: false, activeTabId: 2, revision: 1, layoutRevision: 2, focusRequested: false })
  assert.deepEqual(f.trace, ['select:2', 'receipt', 'focus:2:preserve', 'read', 'change:3'])
  assert.equal(f.session.getSnapshot().model.revision, previous.model.revision)
  assert.equal(f.session.getSnapshot().model.layoutRevision, previous.model.layoutRevision)
  assert.equal(f.session.getSnapshot().model.states[1].title, 'No structural change')
})

test('a failed post-command read remains recoverable by the same-revision native event', async t => {
  const f = fixture(t)
  const initial = f.session.getSnapshot()
  f.failNextRead()
  await assert.rejects(f.select(2), /snapshot unavailable/)
  assert.equal(f.session.getSnapshot(), initial)
  f.emit()
  assert.equal(f.session.getSnapshot().model.activeTabId, 2)
  assert.deepEqual(f.trace, ['select:2', 'receipt', 'focus:2:preserve', 'read', 'event', 'read', 'change:2'])
  assert.equal(changes(f.events).length, 1)
})

test('closing during a pending command releases observers without a post-completion native read', async t => {
  const f = fixture(t)
  let release = () => {}
  const pending = new Promise<void>(resolve => { release = resolve })
  const execute = f.driver.execute
  f.driver.execute = async command => { const result = await execute(command); await pending; return result }
  const completion = f.select(2)
  f.native.emit('closed')
  release()
  await completion
  assert.equal(f.native.listenerCount('browser-tab-model-changed'), 0)
  assert.equal(f.native.listenerCount('closed'), 0)
  assert.deepEqual(f.trace, ['select:2', 'receipt', 'focus:2:preserve'])
  assert.throws(f.session.getSnapshot, /not running/)
})
