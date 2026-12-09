import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { BrowserShellChatConversationIndexEntry } from '../../src/shared/chat/history-contracts'
import { WindowTabTitleService, type WindowTabTitlePort } from '../../src/main/browser-runtime/window-tab-titles'
import { tabOwnedTitleFromMetadata } from '../../src/shared/tabs/tab-owned-title'
import { tabTitleOverrideFromMetadata } from '../../src/shared/tabs/tab-title-override-metadata'

type Tab = BrowserWindowModel['states'][number]
type Entry = BrowserShellChatConversationIndexEntry
const tick = () => new Promise<void>(resolve => setImmediate(resolve))
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function entry(id = 'c1', label = 'Saved conversation', extra: Partial<Entry> = {}): Entry {
  return { conversationId: id, sessionId: id, scopeId: 'no-project:owned:session',
    persistenceRootPath: 'no-project:owned:session', label, createdAt: 1, updatedAt: 1,
    lastUsedAt: 1, workspaceKind: 'no-project', profileId: 'owned', ...extra }
}
function chat(id = 1, conversationId = 'c1'): Tab {
  return { id, url: 'radius://chat/', title: 'Page title', materialized: false,
    metadata: { opaque: 'keep', radius: { chat: { conversationId, profileId: 'owned',
      scopeId: 'no-project:owned:session' }, tab: { opaqueTab: 'keep' } } } }
}
function conversationBus() {
  const listeners = new Set<(ids: readonly string[]) => void>()
  return { listeners, observe: (listener: (ids: readonly string[]) => void) => {
    listeners.add(listener); return () => { listeners.delete(listener) }
  }, emit: (ids: readonly string[]) => { for (const listener of [...listeners]) listener(ids) } }
}
function fixture(states: Tab[] = [chat()], lookup: WindowTabTitlePort['lookupConversation'] = async id => entry(id),
  bus = conversationBus()) {
  let model: BrowserWindowModel = { revision: 1, layoutRevision: 1, ids: states.map(tab => tab.id),
    activeTabId: states[0]?.id ?? null, states: structuredClone(states), groups: [],
    layout: { slots: [], activeSlotId: null, focusedCellId: null } }
  let allowed = true, profile = { id: 'owned', private: false }
  const observers = new Set<() => void>(), terminals = new Set<() => void>()
  const calls: string[] = [], plans: Parameters<WindowTabTitlePort['commit']>[0][] = [], errors: unknown[] = []
  const terminalLabels = new Map<string, string>()
  const terminalReads: string[] = []
  let modelReads = 0
  let rejection: string | null = null
  const changed = () => { for (const listener of [...observers]) listener() }
  const service = new WindowTabTitleService({
    read: () => { modelReads++; return structuredClone(model) },
    // BrowserWindowSession.subscribe delivers its initial snapshot inline.
    observe: listener => { observers.add(listener); listener(); return () => { observers.delete(listener) } },
    profile: () => ({ ...profile }), authorized: () => allowed,
    lookupConversation: id => { calls.push(id); return lookup(id) }, observeConversations: bus.observe,
    terminalTitle: url => { terminalReads.push(url); return terminalLabels.get(url) ?? null },
    observeTerminals: listener => { terminals.add(listener); return () => { terminals.delete(listener) } },
    commit: plan => {
      plans.push(structuredClone(plan))
      assert.equal(plan.expectedRevision, model.revision, 'commit uses the fresh native revision')
      if (rejection) return { success: false, error: rejection }
      for (const operation of plan.operations) {
        assert.equal(operation.type, 'setTabMetadata')
        const tab = model.states.find(tab => tab.id === operation.wcId)
        assert.ok(tab, 'only currently owned tabs can receive metadata')
        tab.metadata = structuredClone(operation.metadata)
      }
      model = { ...model, revision: model.revision + 1 }
      changed()
      return { success: true, error: '' }
    },
  }, error => { errors.push(error) })
  return { service, bus, calls, plans, errors, terminalLabels, terminalReads, modelReads: () => modelReads,
    model: () => structuredClone(model), title: (id = 1) => {
      const tab = model.states.find(tab => tab.id === id)
      return tab ? tabOwnedTitleFromMetadata(tab.url, tab.metadata) : null
    }, update: (next: Tab[]) => {
      model = { ...model, revision: model.revision + 1, ids: next.map(tab => tab.id),
        activeTabId: next[0]?.id ?? null, states: structuredClone(next) }; changed()
    }, authorize: (value: boolean) => { allowed = value; void service.refresh() },
    setProfile: (value: typeof profile) => { profile = value; changed() },
    terminalChanged: () => { for (const listener of [...terminals]) listener() },
    rejectCommit: (error: string | null) => { rejection = error },
    subscriptions: () => [observers.size, bus.listeners.size, terminals.size] }
}

test('restored lazy chat tabs acquire main-owned titles without a renderer or materialization', async t => {
  const f = fixture(); t.after(() => f.service.dispose())
  f.service.start(); await f.service.refresh()
  assert.equal(f.title(), 'Saved conversation')
  assert.equal(f.model().states[0].materialized, false)
  assert.equal(f.model().states[0].title, 'Page title')
  assert.equal(f.plans.length, 1)
  assert.deepEqual(f.calls, ['c1'])
  await f.service.refresh()
  assert.equal(f.plans.length, 1, 'native metadata echo is idempotent')
  assert.deepEqual(f.errors, [])
})

test('duplicate conversation tabs share a cached read and targeted invalidation refreshes both', async t => {
  let label = 'Before'
  const f = fixture([chat(1), chat(2), chat(3, 'other')], async id => entry(id, id === 'c1' ? label : 'Other'))
  t.after(() => f.service.dispose())
  f.service.start(); await f.service.refresh()
  assert.deepEqual(f.calls, ['c1', 'other'])
  assert.equal(f.title(1), 'Before'); assert.equal(f.title(2), 'Before')
  label = 'After'; f.bus.emit(['c1']); await f.service.refresh()
  assert.deepEqual(f.calls, ['c1', 'other', 'c1'])
  assert.equal(f.title(1), 'After'); assert.equal(f.title(2), 'After'); assert.equal(f.title(3), 'Other')
  assert.deepEqual(f.plans.at(-1)?.operations.map(operation => operation.wcId), [1, 2])
})

test('conversation events reach all window services while foreign profiles cannot use the label', async t => {
  const bus = conversationBus(); let label = 'Before'
  const windows = [fixture([chat(1)], async id => entry(id, label), bus),
    fixture([chat(2)], async id => entry(id, label), bus),
    fixture([chat(3)], async id => entry(id, label), bus)]
  t.after(() => { for (const f of windows) f.service.dispose() })
  windows[2].setProfile({ id: 'foreign', private: false })
  for (const f of windows) f.service.start()
  await Promise.all(windows.map(f => f.service.refresh()))
  label = 'Renamed'; bus.emit(['c1'])
  await Promise.all(windows.map(f => f.service.refresh()))
  assert.deepEqual(windows.map((f, index) => f.title(index + 1)), ['Renamed', 'Renamed', 'New Chat'])
  assert.ok(windows.every(f => f.calls.filter(id => id === 'c1').length === 2))
})

test('derived titles preserve explicit overrides and metadata added during the lookup', async t => {
  const pending = deferred<Entry | null>(), f = fixture([chat()], () => pending.promise)
  t.after(() => f.service.dispose())
  f.service.start(); await tick()
  const tab = f.model().states[0]
  tab.metadata = { opaque: 'new opaque', radius: { chat: { conversationId: 'c1', profileId: 'owned',
    scopeId: 'no-project:owned:session' }, tab: { titleOverride: 'User override', opaqueTab: 'new' } } }
  f.update([tab]); pending.resolve(entry()); await tick()
  assert.equal(f.title(), 'Saved conversation')
  assert.equal(tabTitleOverrideFromMetadata(f.model().states[0].metadata), 'User override')
  assert.deepEqual(f.model().states[0].metadata, { ...tab.metadata as object,
    radius: { chat: { conversationId: 'c1', profileId: 'owned', scopeId: 'no-project:owned:session' },
      tab: { titleOverride: 'User override', opaqueTab: 'new', ownedTitle: {
        key: JSON.stringify(['radius://chat/', 'c1', 'owned', 'no-project:owned:session']), title: 'Saved conversation' } } } })
})

for (const change of ['URL', 'conversation', 'scope', 'binding-profile', 'window-profile', 'website'] as const) {
  test(`async title completion cannot overwrite a changed ${change}`, async t => {
    const pending = deferred<Entry | null>()
    const f = fixture([chat()], id => id === 'c1' ? pending.promise : Promise.resolve(entry(id, 'New binding')))
    t.after(() => f.service.dispose())
    f.service.start(); await tick()
    assert.deepEqual(f.calls, ['c1'])
    const tab = chat()
    if (change === 'URL') tab.url = 'radius://chat/?id=c2'
    if (change === 'website') tab.url = 'https://example.test/'
    if (change === 'conversation') tab.metadata = chat(1, 'c2').metadata
    if (change === 'scope') tab.metadata = { radius: { chat: { conversationId: 'c1', profileId: 'owned', scopeId: 'different' } } }
    if (change === 'binding-profile') tab.metadata = { radius: { chat: { conversationId: 'c1', profileId: 'foreign' } } }
    if (change === 'window-profile') f.setProfile({ id: 'foreign', private: false })
    else f.update([tab])
    pending.resolve(entry('c1', 'Obsolete label')); await tick()
    assert.equal(f.title(), change === 'website' ? null : change === 'URL' || change === 'conversation' ? 'New binding' : 'New Chat')
    assert.ok(f.plans.every(plan => !JSON.stringify(plan).includes('Obsolete label')))
  })
}

for (const end of ['close', 'dispose', 'revoke'] as const) {
  test(`pending title lookup cannot commit after ${end}`, async t => {
    const pending = deferred<Entry | null>(), f = fixture([chat()], () => pending.promise)
    t.after(() => f.service.dispose())
    f.service.start(); await tick()
    if (end === 'close') f.update([])
    if (end === 'dispose') f.service.dispose()
    if (end === 'revoke') f.authorize(false)
    pending.resolve(entry()); await tick()
    assert.deepEqual(f.plans, [])
    if (end === 'dispose') {
      assert.deepEqual(f.subscriptions(), [0, 0, 0])
      f.bus.emit(['c1']); f.terminalChanged(); await f.service.refresh()
      assert.deepEqual(f.calls, ['c1'])
    }
  })
}

test('revoke then reauthorize discards an earlier pending lookup even for the same profile', async t => {
  const pending = deferred<Entry | null>(); let reads = 0
  const f = fixture([chat()], () => ++reads === 1 ? pending.promise : Promise.resolve(entry('c1', 'Fresh')))
  t.after(() => f.service.dispose())
  f.service.start(); await tick(); f.authorize(false); f.authorize(true)
  pending.resolve(entry('c1', 'Obsolete')); await tick()
  assert.equal(f.title(), 'Fresh'); assert.equal(reads, 2)
  assert.ok(f.plans.every(plan => !JSON.stringify(plan).includes('Obsolete')))
})

test('invalidation fences an in-flight successful read and retries with the current label', async t => {
  const pending = deferred<Entry | null>(); let reads = 0
  const f = fixture([chat()], () => ++reads === 1 ? pending.promise : Promise.resolve(entry('c1', 'Fresh')))
  t.after(() => f.service.dispose())
  f.service.start(); await tick(); f.bus.emit(['c1'])
  pending.resolve(entry('c1', 'Obsolete')); await tick()
  assert.equal(reads, 2); assert.equal(f.title(), 'Fresh')
  assert.equal(f.plans.length, 1)
})

test('invalidation queued during a rejected read is not lost', async t => {
  const pending = deferred<Entry | null>(); let reads = 0
  const f = fixture([chat()], () => ++reads === 1 ? pending.promise : Promise.resolve(entry('c1', 'Fresh')))
  t.after(() => f.service.dispose())
  f.service.start(); await tick(); f.bus.emit(['c1'])
  pending.reject(new Error('Earlier read failed')); await tick()
  assert.equal(f.errors.length, 1)
  // The already-delivered invalidation must be enough; no extra refresh/event.
  assert.equal(reads, 2, 'a failed older read must not strand the queued refresh')
  assert.equal(f.title(), 'Fresh')
})

for (const value of [null, '', '   ']) {
  test(`missing or empty conversation label uses the default: ${JSON.stringify(value)}`, async t => {
    const f = fixture([chat()], async () => value === null ? null : entry('c1', value))
    t.after(() => f.service.dispose()); f.service.start(); await f.service.refresh()
    assert.equal(f.title(), 'New Chat'); assert.equal(f.model().states[0].materialized, false)
  })
}

test('unbound new chat and private conversations never read persistent chat storage', async t => {
  const blank = fixture([{ id: 1, url: 'radius://chat/' }]), privateWindow = fixture()
  t.after(() => { blank.service.dispose(); privateWindow.service.dispose() })
  privateWindow.setProfile({ id: 'owned', private: true })
  for (const f of [blank, privateWindow]) { f.service.start(); await f.service.refresh(); assert.equal(f.title(), 'New Chat'); assert.deepEqual(f.calls, []) }
})

test('profile and scope validation rejects foreign entries but retains existing legacy lookup policy', async t => {
  const cases = [
    { value: entry('c1', 'Foreign', { profileId: 'foreign' }), expected: 'New Chat' },
    { value: entry('c1', 'Wrong scope', { scopeId: 'no-project:owned:other' }), expected: 'New Chat' },
    { value: entry('c1', 'Legacy', { profileId: undefined }), expected: 'Legacy' },
  ]
  for (const { value, expected } of cases) {
    const f = fixture([chat()], async () => value); t.after(() => f.service.dispose())
    f.service.start(); await f.service.refresh(); assert.equal(f.title(), expected)
  }
})

test('terminal events update and clear derived labels without conversation reads; websites are untouched', async t => {
  const url = 'radius://terminal/?scopeId=scope&conversationId=c1&terminalInstanceId=t1'
  const website: Tab = { id: 2, url: 'https://example.test/', title: 'Website', metadata: { opaque: true } }
  const f = fixture([{ id: 1, url }, website]); t.after(() => f.service.dispose())
  f.service.start(); await f.service.refresh(); assert.equal(f.title(), 'Terminal')
  f.terminalLabels.set(url, 'Running shell'); f.terminalChanged(); await f.service.refresh()
  assert.equal(f.title(), 'Running shell')
  f.terminalLabels.delete(url); f.terminalChanged(); await f.service.refresh()
  assert.equal(f.title(), 'Terminal'); assert.deepEqual(f.calls, [])
  assert.deepEqual(f.model().states[1], website)
  assert.ok(f.plans.every(plan => plan.operations.every(operation => operation.wcId === 1)))
})

test('native transaction rejection is reported without optimistic metadata or an automatic retry', async t => {
  const f = fixture(); t.after(() => f.service.dispose())
  f.rejectCommit('Native revision rejected'); const before = f.model()
  f.service.start(); await f.service.refresh()
  assert.deepEqual(f.model(), before); assert.equal(f.title(), null); assert.equal(f.plans.length, 1)
  assert.equal((f.errors[0] as Error).message, 'Native revision rejected')
  f.rejectCommit(null); f.bus.emit(['c1']); await f.service.refresh()
  assert.equal(f.title(), 'Saved conversation'); assert.equal(f.plans.length, 2)
})

test('terminal title reads including null are cached across native observations and invalidated by events', async t => {
  const url = 'radius://terminal/?scopeId=scope&conversationId=c1&terminalInstanceId=t1'
  const f = fixture([{ id: 1, url }, { id: 2, url }]); t.after(() => f.service.dispose())
  f.service.start(); await f.service.refresh()
  assert.deepEqual(f.terminalReads, [url], 'duplicate surfaces share even a null title read')
  assert.equal(f.title(1), 'Terminal'); assert.equal(f.title(2), 'Terminal')
  f.update(f.model().states); await f.service.refresh()
  assert.deepEqual(f.terminalReads, [url], 'native metadata echoes do not normalize the URL again')
  f.terminalLabels.set(url, 'OSC title'); f.terminalChanged(); await f.service.refresh()
  assert.deepEqual(f.terminalReads, [url, url])
  assert.equal(f.title(1), 'OSC title'); assert.equal(f.title(2), 'OSC title')
  f.update(f.model().states); await f.service.refresh()
  assert.equal(f.terminalReads.length, 2)
  f.terminalLabels.delete(url); f.terminalChanged(); await f.service.refresh()
  assert.equal(f.terminalReads.length, 3); assert.equal(f.title(), 'Terminal')
  f.update([]); await f.service.refresh()
  f.update([{ id: 1, url }]); await f.service.refresh()
  assert.equal(f.terminalReads.length, 4, 'removing the last matching tab evicts its cache entry')
})

test('unrelated conversation events do not refresh the native model or evict live cached labels', async t => {
  const f = fixture(); t.after(() => f.service.dispose())
  f.service.start(); await f.service.refresh()
  const reads = f.modelReads(), commits = f.plans.length
  f.bus.emit(['other-conversation']); f.bus.emit([]); await tick()
  assert.equal(f.modelReads(), reads, 'ignore unrelated invalidation before starting a refresh')
  assert.equal(f.plans.length, commits); assert.deepEqual(f.calls, ['c1'])
  f.update(f.model().states); await f.service.refresh()
  assert.deepEqual(f.calls, ['c1'], 'a subsequent native observation retains the cached conversation')
  f.bus.emit(['other-conversation', 'c1']); await f.service.refresh()
  assert.deepEqual(f.calls, ['c1', 'c1'], 'a mixed event still invalidates its relevant identity')
})

test('one failed conversation lookup preserves its old title while other chat and terminal labels publish', async t => {
  let fail = false
  const url = 'radius://terminal/?scopeId=scope&conversationId=c1&terminalInstanceId=t1'
  const f = fixture([chat(1), chat(2, 'c2'), { id: 3, url }], async id => {
    if (fail && id === 'c1') throw new Error('One unavailable conversation')
    return entry(id, `${fail ? 'New' : 'Saved'} ${id}`)
  })
  t.after(() => f.service.dispose())
  f.service.start(); await f.service.refresh()
  const preserved = f.model().states[0].metadata, before = f.plans.length
  fail = true; f.terminalLabels.set(url, 'New terminal')
  f.bus.emit(['c1', 'c2']); f.terminalChanged(); await f.service.refresh()
  assert.equal(f.title(1), 'Saved c1'); assert.deepEqual(f.model().states[0].metadata, preserved)
  assert.equal(f.title(2), 'New c2'); assert.equal(f.title(3), 'New terminal')
  assert.ok(f.errors.length >= 1)
  assert.ok(f.errors.every(error => (error as Error).message === 'One unavailable conversation'))
  assert.deepEqual(f.plans.slice(before).flatMap(plan => plan.operations.map(operation => operation.wcId)), [2, 3])
})

test('a terminal event during an in-flight conversation lookup fences the old terminal label', async t => {
  const pending = deferred<Entry | null>()
  const url = 'radius://terminal/?scopeId=scope&conversationId=c1&terminalInstanceId=t1'
  const f = fixture([chat(1), { id: 2, url }], () => pending.promise)
  t.after(() => f.service.dispose())
  f.terminalLabels.set(url, 'Obsolete terminal'); f.service.start(); await tick()
  assert.deepEqual(f.calls, ['c1']); assert.deepEqual(f.terminalReads, [url]); assert.deepEqual(f.plans, [])
  f.terminalLabels.set(url, 'Current terminal'); f.terminalChanged()
  pending.resolve(entry()); await tick()
  assert.equal(f.title(1), 'Saved conversation'); assert.equal(f.title(2), 'Current terminal')
  assert.deepEqual(f.calls, ['c1'], 'terminal invalidation does not evict the conversation read')
  assert.deepEqual(f.terminalReads, [url, url]); assert.equal(f.plans.length, 1)
  assert.ok(!JSON.stringify(f.plans).includes('Obsolete terminal'))
  assert.deepEqual(f.errors, [])
})
