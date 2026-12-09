import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { BrowserShellChatConversationIndexEntry } from '../../src/shared/chat/history-contracts'
import { WindowTabTitleService, type WindowTabTitlePort } from '../../src/main/browser-runtime/window-tab-titles'
import { chatTabTitleSource } from '../../src/shared/tabs/chat-tab-title-source'

type Tab = BrowserWindowModel['states'][number]
type Entry = BrowserShellChatConversationIndexEntry

function record(id = 'c1', label = 'Saved chat', extra: Partial<Entry> = {}): Entry {
  return { conversationId: id, sessionId: id, scopeId: 'no-project:owned:session',
    persistenceRootPath: 'no-project:owned:session', label, createdAt: 1, updatedAt: 1,
    lastUsedAt: 1, workspaceKind: 'no-project', profileId: 'owned', ...extra }
}

function chat(id = 1, conversationId = 'c1'): Tab {
  return { id, url: 'radius://chat/', title: 'New Chat', materialized: false,
    metadata: { radius: { chat: { conversationId, profileId: 'owned', scopeId: 'no-project:owned:session' } } } }
}

function fixture(states: Tab[] = [chat()], lookup: WindowTabTitlePort['lookupConversation'] = async id => record(id)) {
  let model: BrowserWindowModel = { revision: 1, layoutRevision: 1, ids: states.map(tab => tab.id),
    activeTabId: states[0]?.id ?? null, states: structuredClone(states), groups: [],
    layout: { slots: [], activeSlotId: null, focusedCellId: null } }
  let allowed = true
  let profile = { id: 'owned', private: false }
  let profileAvailable = true
  let notifyNative = () => {}
  let notifyLabels = (_ids: readonly string[]) => {}
  let updates = 0
  const calls: string[] = []
  const errors: unknown[] = []
  const service = new WindowTabTitleService({
    read: () => model,
    observe: listener => { notifyNative = listener; listener(); return () => { notifyNative = () => {} } },
    profile: () => {
      if (!profileAvailable) throw new Error('Browser window was destroyed')
      return profile
    },
    authorized: () => allowed,
    lookupConversation: id => { calls.push(id); return lookup(id) },
    observeConversations: listener => { notifyLabels = listener; return () => { notifyLabels = () => {} } },
    changed: () => { updates++ },
  }, error => { errors.push(error) })
  service.start()
  return { service, calls, errors, updates: () => updates, model: () => structuredClone(model),
    title: (id = 1) => {
      const tab = model.states.find(tab => tab.id === id)
      return tab ? service.title(tab) : null
    },
    update: (next: Tab[]) => {
      model = { ...model, revision: model.revision + 1, states: structuredClone(next) }
      notifyNative()
    },
    setProfile: (next: typeof profile) => { profile = next },
    destroyProfile: () => { profileAvailable = false },
    setAuthorized: (next: boolean) => { allowed = next; return service.refresh() },
    rename: (ids: string[]) => { notifyLabels(ids); return service.refresh() },
  }
}

test('restored lazy chats resolve a shared label without mutating their native model', async t => {
  let label = 'Saved chat'
  const f = fixture([chat(1), chat(2)], async id => record(id, label))
  t.after(() => f.service.dispose())
  const before = f.model()
  await f.service.refresh()
  assert.equal(f.title(1), 'Saved chat')
  assert.equal(f.title(2), 'Saved chat')
  assert.deepEqual(f.calls, ['c1'])
  assert.deepEqual(f.model(), before)
  assert.equal(f.updates(), 1)

  await f.rename(['unrelated'])
  assert.deepEqual(f.calls, ['c1'])
  assert.equal(f.updates(), 1)
  label = 'Renamed chat'
  await f.rename(['c1'])
  assert.equal(f.title(1), 'Renamed chat')
  assert.equal(f.title(2), 'Renamed chat')
  assert.deepEqual(f.model(), before)
  assert.equal(f.updates(), 2)
})

test('a profile or privacy change hides the previous label before a new lookup', async t => {
  const f = fixture()
  t.after(() => f.service.dispose())
  await f.service.refresh()
  assert.equal(f.title(), 'Saved chat')
  f.setProfile({ id: 'foreign', private: false })
  assert.equal(f.title(), null)
  await f.service.refresh()
  assert.equal(f.title(), null)
  assert.deepEqual(f.calls, ['c1'])

  f.setProfile({ id: 'owned', private: false })
  await f.service.refresh()
  assert.equal(f.title(), 'Saved chat')
  f.setProfile({ id: 'owned', private: true })
  assert.equal(f.title(), null)
  await f.service.refresh()
  assert.deepEqual(f.calls, ['c1', 'c1'])
})

test('private chats and terminal popouts do not look up saved conversations', async t => {
  const f = fixture([chat(), { id: 2, url: 'radius://terminal/?scopeId=scope&conversationId=c1' }])
  t.after(() => f.service.dispose())
  f.setProfile({ id: 'owned', private: true })
  await f.service.refresh()
  assert.deepEqual(f.calls, [])
  assert.equal(f.title(1), null)
  assert.equal(f.title(2), null)
})

for (const end of ['navigate', 'revoke', 'dispose'] as const) {
  test(`an in-flight lookup does not publish when the tab or window changes: ${end}`, async t => {
    let finish!: (entry: Entry) => void
    const started = Promise.withResolvers<void>()
    const f = fixture([chat()], () => {
      started.resolve()
      return new Promise(resolve => { finish = resolve })
    })
    t.after(() => f.service.dispose())
    await started.promise
    if (end === 'navigate') f.update([{ id: 1, url: 'https://example.test/' }])
    if (end === 'revoke') await f.setAuthorized(false)
    if (end === 'dispose') f.service.dispose()
    finish(record())
    await f.service.refresh()
    assert.equal(f.title(), null)
  })
}

test('an authorized window ignores foreign, wrong-scope and unbound legacy entries', async t => {
  const tabs = [chat(1, 'foreign'), chat(2, 'scope'), { id: 3, url: 'radius://chat/?id=legacy' }]
  const f = fixture(tabs, async id => {
    if (id === 'foreign') return record(id, 'Foreign', { profileId: 'elsewhere' })
    if (id === 'scope') return record(id, 'Different scope', { scopeId: 'no-project:owned:different' })
    return record(id, 'Legacy project chat', { profileId: undefined, scopeId: '/legacy/project' })
  })
  t.after(() => f.service.dispose())
  await f.service.refresh()
  assert.deepEqual(tabs.map(tab => f.title(tab.id)), [null, null, null])
  assert.equal(f.updates(), 0)
})

test('a legacy label resolves when the binding proves ownership', async t => {
  const f = fixture([chat()], async id => record(id, 'Legacy chat', { profileId: undefined }))
  t.after(() => f.service.dispose())
  await f.service.refresh()
  assert.equal(f.title(), 'Legacy chat')
})

test('subagent routes keep their own labels and skip parent conversation lookup', async t => {
  const url = 'radius://chat/?id=parent&subagent=child&subagentName=Research'
  assert.equal(chatTabTitleSource(url, {})?.defaultTitle, 'Subagent — Research')
  const f = fixture([{ id: 1, url }])
  t.after(() => f.service.dispose())
  await f.service.refresh()
  assert.deepEqual(f.calls, [])
  assert.equal(f.title(), null)
})

test('revoking and disposing a closed window never reads its destroyed profile', async () => {
  const f = fixture()
  await f.service.refresh()
  assert.equal(f.title(), 'Saved chat')
  f.destroyProfile()
  await f.setAuthorized(false)
  assert.equal(f.title(), null)
  f.service.dispose()
  await f.service.refresh()
  assert.deepEqual(f.errors, [])
})
