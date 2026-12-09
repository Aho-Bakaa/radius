import assert from 'node:assert/strict'
import test from 'node:test'

import {
  getOrCreateNativeBrowserShellTabsSource,
  NativeBrowserShellTabsSource,
  type NativeBrowserShellTabsSourceSnapshot,
} from '../../src/renderer/features/native-shell/native-browser-shell-tabs-source.ts'
import { buildRadiusCoreChatPageUrl } from '../../src/shared/chat/chat-url.ts'
import { buildRadiusCoreExtensionSurfaceUrl } from '../../src/shared/radius-core-surfaces/index.ts'
import { metadataWithOwnedTabTitle, tabOwnedTitleSource } from '../../src/shared/tabs/tab-owned-title.ts'

function contextValue(
  overrides: Partial<NativeBrowserShellTabsSourceSnapshot> = {},
): NativeBrowserShellTabsSourceSnapshot {
  return {
    workspaceRevision: 1,
    nativeRevision: 2,
    nativeLayoutRevision: 3,
    tabs: [],
    tabGroups: [],
    tabGroupSections: [],
    projectsById: {},
    tabSlots: [],
    splitLayout: { slots: [], activeSlotId: null, focusedCellId: null },
    activeTabId: null,
    ...overrides,
  } as unknown as NativeBrowserShellTabsSourceSnapshot
}

test('native tabs source publishes a read-only projection without becoming tab authority', () => {
  const initial = contextValue()
  const source = new NativeBrowserShellTabsSource(initial)
  let notifications = 0
  const unsubscribe = source.subscribe(() => {
    notifications += 1
  })

  assert.equal(source.getSnapshot().nativeRevision, 2)
  assert.equal(source.publish(initial), false)
  assert.equal(notifications, 0)

  const next = contextValue({ nativeRevision: 4, activeTabId: 42 })
  assert.equal(source.publish(next), true)
  assert.equal(notifications, 1)
  assert.equal(source.getSnapshot().nativeRevision, 4)
  assert.equal(source.getSnapshot().activeTabId, 42)

  unsubscribe()
  assert.equal(source.publish(contextValue({ nativeRevision: 5 })), true)
  assert.equal(notifications, 1)
})

test('unbound site controls reject instead of reporting disabled settings or successful writes', async () => {
  const source = new NativeBrowserShellTabsSource(contextValue())
  const commands = source.getSnapshot()
  await assert.rejects(commands.getAdsBlocked(), /unavailable/)
  await assert.rejects(commands.getAutoPipEnabled(), /unavailable/)
  await assert.rejects(commands.setAdsBlocked(true), /unavailable/)
  await assert.rejects(commands.setAutoPipEnabled(true), /unavailable/)
})

test('native tabs source keeps stable command identities and fences released owners', async () => {
  const source = new NativeBrowserShellTabsSource(contextValue({
    addTab: async () => 1,
  }))
  const command = source.getSnapshot().addTab
  const staleOwner = {}
  const currentOwner = {}

  source.bind(staleOwner, contextValue({ addTab: async () => 2 }))
  source.bind(currentOwner, contextValue({ addTab: async () => 3 }))
  assert.equal(source.getSnapshot().addTab, command)
  assert.equal(source.release(staleOwner), false)
  assert.equal(await command(), 3)

  assert.equal(source.release(currentOwner), true)
  assert.equal(await command(), null)
})

test('adjacent pane focus uses the current command owner and stops after release', async () => {
  const calls: string[] = []
  const source = new NativeBrowserShellTabsSource(contextValue({ focusAdjacentSplitPane: async () => {} }))
  const focus = source.getSnapshot().focusAdjacentSplitPane
  const owner = {}
  await focus('next')
  source.bind(owner, contextValue({ focusAdjacentSplitPane: async direction => { calls.push(direction) } }))
  assert.equal(source.getSnapshot().focusAdjacentSplitPane, focus)
  await focus('previous')
  await focus('next')
  source.release(owner)
  await focus('next')
  assert.deepEqual(calls, ['previous', 'next'])
})

test('native tabs source forwards the focused split close command through its stable port', async () => {
  const calls: string[] = []
  const source = new NativeBrowserShellTabsSource(contextValue({
    closeSplitCell: async (cellId) => {
      calls.push(`initial:${cellId}`)
      return { closed: false }
    },
  }))
  const closeSplitCell = source.getSnapshot().closeSplitCell
  const owner = {}

  source.bind(owner, contextValue({
    closeSplitCell: async (cellId) => {
      calls.push(`bound:${cellId}`)
      return { closed: true }
    },
  }))

  assert.equal(source.getSnapshot().closeSplitCell, closeSplitCell)
  assert.deepEqual(await closeSplitCell('cell-42'), { closed: true })
  assert.deepEqual(calls, ['bound:cell-42'])

  source.release(owner)
  assert.deepEqual(await closeSplitCell('cell-43'), { closed: false, reason: 'runtime-unbound' })
  assert.deepEqual(calls, ['bound:cell-42'])
})

test('native tabs source notifies when live command ownership binds or releases', async () => {
  const source = new NativeBrowserShellTabsSource(contextValue())
  const owner = {}
  let notifications = 0
  source.subscribe(() => { notifications += 1 })

  assert.equal(source.bind(owner, contextValue({ addTab: async () => 7 })), true)
  assert.equal(notifications, 1)
  assert.equal(await source.getSnapshot().addTab(), 7)

  assert.equal(source.release(owner), true)
  assert.equal(notifications, 2)
  assert.equal(await source.getSnapshot().addTab(), null)
})

test('native split resize has a stable synchronous port with native result and owner fencing', () => {
  const calls: Array<readonly [string, readonly number[]]> = []
  const source = new NativeBrowserShellTabsSource(contextValue({ setSplitSizes: () => null }))
  const resize = source.getSnapshot().setSplitSizes
  assert.equal(typeof resize, 'function')
  const firstOwner = {}
  const currentOwner = {}
  const accepted = { nativeResult: { acceptedRevision: 9, acceptedLayoutRevision: 5 } } as
    NonNullable<ReturnType<NativeBrowserShellTabsSourceSnapshot['setSplitSizes']>>
  source.bind(firstOwner, contextValue({ setSplitSizes: () => null }))
  source.bind(currentOwner, contextValue({ setSplitSizes: (id, sizes) => {
    calls.push([id, sizes])
    return id === 'split-current' ? accepted : null
  } }))
  const before = source.getSnapshot()
  const sizes = [0.4, 0.6] as const
  assert.equal(source.getSnapshot().setSplitSizes, resize)
  assert.equal(source.release(firstOwner), false)
  assert.equal(resize('split-current', sizes), accepted)
  assert.equal(calls[0]?.[1], sizes)
  assert.equal(resize('split-stale', sizes), null)
  assert.equal(source.getSnapshot(), before, 'Only the native snapshot fold may update projection')
  assert.equal(source.release(currentOwner), true)
  assert.equal(resize('split-current', sizes), null)
  assert.deepEqual(calls.map(([id]) => id), ['split-current', 'split-stale'])
})

test('native tabs source identity follows workspace authority instead of React lifetime', () => {
  const firstAuthority = {}
  const secondAuthority = {}
  const initial = contextValue()

  const first = getOrCreateNativeBrowserShellTabsSource(firstAuthority, initial)
  const repeated = getOrCreateNativeBrowserShellTabsSource(
    firstAuthority,
    contextValue({ nativeRevision: 99 }),
  )
  const second = getOrCreateNativeBrowserShellTabsSource(secondAuthority, initial)

  assert.equal(repeated, first)
  assert.notEqual(second, first)
  assert.equal(repeated.getSnapshot().nativeRevision, 2)
})

test('native tabs source follows workspace and manager authority without a React publish', () => {
  const handleOne = { id: 1 }
  let historyReads = 0
  const handleTwo = {
    id: 2,
    navigationHistory: {
      getActiveIndex: () => { historyReads++; return 1 },
      getAllEntries: () => { historyReads++; return [
        { url: 'https://two.test/first', title: 'First' },
        { url: 'https://two.test/current', title: 'Current' },
      ] },
    },
  }
  let workspaceSnapshot = {
    workspaceRevision: 7,
    nativeRevision: 5,
    nativeLayoutRevision: 3,
    orderedTabIds: [1, 2],
    displayTabIds: [2, 1],
    statesById: new Map([
      [1, { id: 1, title: 'One', url: 'https://one.test', pinned: false }],
      [2, { id: 2, title: 'Two', url: 'https://two.test', pinned: true }],
    ]),
    activeTabId: 2,
    groups: [],
    sections: [],
    splits: {
      slots: [
        { id: 'slot-2', root: { kind: 'leaf', id: 'cell-2', tabId: 2 } },
        { id: 'slot-1', root: { kind: 'leaf', id: 'cell-1', tabId: 1 } },
      ],
      activeSlotId: 'slot-2',
      focusedCellId: 'cell-2',
    },
    cause: null,
  }
  let managerSnapshot = {
    tabs: [handleOne, handleTwo],
    observedStates: new Map([
      [handleOne, { title: 'One observed' }],
      [handleTwo, { title: 'Two observed', canGoBack: true }],
    ]),
  }
  const workspaceListeners = new Set<() => void>()
  const managerListeners = new Set<() => void>()
  const workspaceModel = {
    getSnapshot: () => workspaceSnapshot,
    subscribe: (listener: () => void) => {
      workspaceListeners.add(listener)
      return () => workspaceListeners.delete(listener)
    },
  }
  const tabManager = {
    getSnapshot: () => managerSnapshot,
    subscribe: (listener: () => void) => {
      managerListeners.add(listener)
      return () => managerListeners.delete(listener)
    },
  }
  const source = getOrCreateNativeBrowserShellTabsSource(
    workspaceModel,
    contextValue({
      ready: true,
      tabs: [{
        tabId: 2,
        navigationHistory: {
          activeIndex: 0,
          entries: [{ url: 'https://stale.test' }],
        },
      } as NativeBrowserShellTabsSourceSnapshot['tabs'][number]],
    }),
    { workspaceModel, tabManager } as Parameters<NativeBrowserShellTabsSource['bindAuthority']>[0],
  )

  assert.equal(source.getSnapshot().workspaceRevision, 7)
  assert.deepEqual(source.getSnapshot().tabs.map((tab) => tab.tabId), [2, 1])
  assert.equal(source.getSnapshot().tabs[0]?.title, 'Two observed')
  assert.equal(source.getSnapshot().tabs[0]?.active, true)
  assert.equal(source.getSnapshot().tabs[0]?.pinned, true)
  assert.equal(source.getSnapshot().tabs[0]?.canGoBack, true)
  assert.deepEqual(source.getSnapshot().tabs[0]?.navigationHistory, {
    activeIndex: 0,
    entries: [{ url: 'https://stale.test' }],
  })
  assert.equal(historyReads, 0, 'shell projection must not synchronously fetch navigation history')

  let publications = 0
  source.subscribe(() => { publications++ })
  const accepted = source.getSnapshot()
  for (const listener of workspaceListeners) listener()
  for (const listener of managerListeners) listener()
  assert.equal(publications, 0, 'equivalent authorities must not publish')
  assert.equal(source.getSnapshot(), accepted)
  const owner = {}
  source.bind(owner, source.getSnapshot())
  publications = 0
  source.bind(owner, source.getSnapshot())
  assert.equal(publications, 0, 'an equivalent source rebind must not publish')
  assert.equal(source.getSnapshot().tabs, accepted.tabs)
  assert.equal(source.getSnapshot().tabSlots, accepted.tabSlots)

  workspaceSnapshot = {
    ...workspaceSnapshot,
    workspaceRevision: 8,
    nativeRevision: 6,
    displayTabIds: [1, 2],
    activeTabId: 1,
  }
  for (const listener of workspaceListeners) listener()
  assert.equal(source.getSnapshot().nativeRevision, 6)
  assert.deepEqual(source.getSnapshot().tabs.map((tab) => tab.tabId), [1, 2])
  assert.equal(source.getSnapshot().tabs[0]?.active, true)

  const afterReorder = source.getSnapshot()
  managerSnapshot = {
    ...managerSnapshot,
    observedStates: new Map([
      [handleOne, { title: 'One updated', loading: true }],
      [handleTwo, { title: 'Two observed', canGoBack: true }],
    ]),
  }
  for (const listener of managerListeners) listener()
  assert.equal(source.getSnapshot().tabs[0]?.title, 'One updated')
  assert.equal(source.getSnapshot().tabs[0]?.loading, true)
  assert.equal(source.getSnapshot().tabs[1], afterReorder.tabs[1], 'unchanged tabs retain identity through a page update')
  const beforeHandleReplacement = source.getSnapshot()
  publications = 0
  const replacementHandle = { ...handleOne }
  managerSnapshot = {
    ...managerSnapshot,
    tabs: [replacementHandle, handleTwo],
    observedStates: new Map([...managerSnapshot.observedStates].map(([handle, state]) => (
      [handle === handleOne ? replacementHandle : handle, state]
    ))),
  }
  for (const listener of managerListeners) listener()
  assert.equal(publications, 1, 'replacing a handle must retarget even when IDs are equal')
  assert.equal(source.getSnapshot(), beforeHandleReplacement, 'equal state survives a handle replacement')
  assert.equal(historyReads, 0, 'selection and observed-state updates must remain native-read-free')
})

test('native tabs source follows semantic display metadata without a React projection', () => {
  const handle = { id: 1 }
  const chatUrl = buildRadiusCoreChatPageUrl('chat-1')
  const workspaceSnapshot = {
    workspaceRevision: 1,
    nativeRevision: 1,
    nativeLayoutRevision: 1,
    orderedTabIds: [1],
    displayTabIds: [1],
    statesById: new Map([[1, {
      id: 1,
      title: 'Chromium title',
      url: chatUrl,
      metadata: { radius: { tab: { titleOverride: 'User title' } } },
    }]]),
    activeTabId: 1,
    groups: [],
    sections: [],
    splits: {
      slots: [{ id: 'slot-1', root: { kind: 'leaf', id: 'cell-1', tabId: 1 } }],
      activeSlotId: 'slot-1',
      focusedCellId: 'cell-1',
    },
    cause: null,
  }
  const workspaceModel = {
    getSnapshot: () => workspaceSnapshot,
    subscribe: () => () => {},
  }
  const tabManager = {
    getSnapshot: () => ({
      tabs: [handle],
      observedStates: new Map([[handle, { title: 'Chromium title', url: chatUrl }]]),
    }),
    subscribe: () => () => {},
  }
  let displayMetadataSnapshot = {
    1: {
      displayTitle: 'Conversation title',
      displayTitleSource: 'chat' as const,
      faviconStatus: 'streaming' as const,
      faviconTheme: 'dark' as const,
      hoverPreviewText: 'Latest answer',
    },
  }
  const displayMetadataListeners = new Set<() => void>()
  const displayMetadata = {
    getSnapshot: () => displayMetadataSnapshot,
    subscribe: (listener: () => void) => {
      displayMetadataListeners.add(listener)
      return () => displayMetadataListeners.delete(listener)
    },
  }
  const source = new NativeBrowserShellTabsSource(contextValue())
  let notifications = 0
  source.subscribe(() => { notifications += 1 })
  source.bindAuthority({
    displayMetadata,
    tabManager,
    workspaceModel,
  } as Parameters<NativeBrowserShellTabsSource['bindAuthority']>[0])

  assert.equal(source.getSnapshot().tabs[0]?.displayTitle, 'User title')
  assert.equal(source.getSnapshot().tabs[0]?.displayTitleSource, 'user')
  assert.equal(source.getSnapshot().tabs[0]?.faviconStatus, 'streaming')
  assert.equal(source.getSnapshot().tabs[0]?.hoverPreviewText, 'Latest answer')
  assert.match(source.getSnapshot().tabs[0]?.favicons[0] ?? '', /^data:image\/svg\+xml/)

  const notificationsBeforeMetadataChange = notifications
  displayMetadataSnapshot = {
    1: {
      displayTitle: 'Updated conversation',
      displayTitleSource: 'chat' as const,
      faviconStatus: 'done' as const,
      faviconTheme: 'dark' as const,
      hoverPreviewText: 'Completed answer',
    },
  }
  for (const listener of displayMetadataListeners) listener()

  assert.ok(notifications > notificationsBeforeMetadataChange)
  assert.equal(source.getSnapshot().tabs[0]?.displayTitle, 'User title')
  assert.equal(source.getSnapshot().tabs[0]?.faviconStatus, 'done')
  assert.equal(source.getSnapshot().tabs[0]?.hoverPreviewText, 'Completed answer')
})

for (const surface of ['chat', 'terminal'] as const) {
  for (const override of [null, 'My explicit name']) {
    test(`${surface} title retains its authority binding across URL aliases (override=${override})`, () => {
      const url = buildRadiusCoreExtensionSurfaceUrl(surface, { query: { id: 'chat-1' } })!
      assert.match(url, /^chrome-extension:/)
      const baseMetadata = { radius: { tab: { titleOverride: override } } }
      const owned = tabOwnedTitleSource(url, baseMetadata)
      const metadata = owned
        ? metadataWithOwnedTabTitle(baseMetadata, owned.key, 'Saved authoritative title')
        : baseMetadata
      const liveTitle = surface === 'chat' ? 'Stale renderer title' : 'Active terminal title'
      const state = { id: 1, title: 'Stale page title', url, metadata }
      const handle = { id: 1 }
      const source = new NativeBrowserShellTabsSource(contextValue())
      source.bindAuthority({
        workspaceModel: {
          getSnapshot: () => ({
            workspaceRevision: 1, nativeRevision: 1, nativeLayoutRevision: 1,
            orderedTabIds: [1], displayTabIds: [1], statesById: new Map([[1, state]]),
            activeTabId: 1, groups: [], sections: [], cause: null,
            splits: {
              slots: [{ id: 'slot-1', root: { kind: 'leaf', id: 'cell-1', tabId: 1 } }],
              activeSlotId: 'slot-1', focusedCellId: 'cell-1',
            },
          }),
          subscribe: () => () => {},
        },
        tabManager: {
          getSnapshot: () => ({ tabs: [handle], observedStates: new Map([[handle, state]]) }),
          subscribe: () => () => {},
        },
        displayMetadata: {
          getSnapshot: () => ({ 1: { displayTitle: liveTitle, displayTitleSource: surface } }),
          subscribe: () => () => {},
        },
      } as unknown as Parameters<NativeBrowserShellTabsSource['bindAuthority']>[0])
      const tab = source.getSnapshot().tabs[0]!
      assert.match(tab.url, new RegExp(`^radius://${surface}/`))
      assert.equal(tab.displayTitle, override ?? (surface === 'chat' ? 'Saved authoritative title' : liveTitle))
      assert.equal(tab.displayTitleSource, override ? 'user' : surface)
    })
  }
}

test('native tabs source preserves every changing presentation field and metadata', () => {
  const initialTab = {
    tabId: 7, browserTabId: 107, materialized: false,
    metadata: { project: { id: 'before' } }, topEdgeColor: '#000000',
  } as NativeBrowserShellTabsSourceSnapshot['tabs'][number]
  const source = new NativeBrowserShellTabsSource(contextValue({ tabs: [initialTab] }))
  let publications = 0
  source.subscribe(() => { publications++ })
  for (const patch of [
    { materialized: true }, { topEdgeColor: '#ffffff' },
    { metadata: { project: { id: 'after' } } },
    { favicons: ['https://example.test/favicon.ico'] },
    { mediaCapture: { capturingAudio: true } },
    { displayTitle: 'Changed title' }, { loadProgress: 0.5 },
  ]) {
    const before = publications
    const value = source.getSnapshot()
    const updated = { ...value.tabs[0], ...patch } as typeof initialTab
    source.publish({ ...value, tabs: [updated] })
    assert.equal(publications, before + 1)
    assert.deepEqual(source.getSnapshot().tabs[0], updated)
    const accepted = source.getSnapshot()
    source.publish({ ...accepted, tabs: [structuredClone(updated)] })
    assert.equal(publications, before + 1, 'equivalent cloned data must not publish')
    assert.equal(source.getSnapshot(), accepted)
  }
})
