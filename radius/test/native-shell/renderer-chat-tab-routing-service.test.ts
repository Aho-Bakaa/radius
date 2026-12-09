import assert from 'node:assert/strict'
import test from 'node:test'
import { buildCodexSubagentPageUrl } from '../../src/shared/chat/chat-url.ts'

import type { ActiveConversationIdentity } from '../../src/renderer/features/chat/context/chat-conversations-state.ts'
import type { BrowserShellChatContext } from '../../src/renderer/features/chat/host/renderer-chat-context-service.ts'
import type { NativeBrowserShellTabsSourceSnapshot } from '../../src/renderer/features/native-shell/native-browser-shell-tabs-source.ts'
import type { NewtabStartChatRequest } from '../../src/renderer/features/tabs/internal-pages/newtab-events.ts'
import {
  RendererChatTabRoutingService,
} from '../../src/renderer/features/tabs/runtime/renderer-chat-tab-routing-service.ts'

const identity = {
  browserTabId: 7,
  scopeId: 'scope-7',
  conversation: {
    id: 'chat-7',
    label: 'New Chat',
    createdAt: 1,
    lastUsedAt: 1,
    workspace: { kind: 'project', cwdPath: '/repos/radius', projectId: 'project:%2Frepos%2Fradius' },
  },
} as ActiveConversationIdentity

const context = {
  identity: {
    browserTabId: 7,
    conversationId: 'chat-7',
    sessionId: 'chat-7',
    scopeId: 'scope-7',
    persistenceRootPath: '/tmp/chat-7',
  },
  runtime: {
    provider: 'pi',
    model: 'base-model',
    intelligenceLevel: 'medium',
    speed: 'standard',
    agentExecutionMode: 'no-project-browsing',
  },
  openBrowserTabs: [],
  capabilities: {},
} as BrowserShellChatContext

function createHarness(options: { enqueue?: () => unknown; navigate?: () => Promise<string | null> } = {}) {
  const order: string[] = []
  const pendingSeeds: unknown[][] = []
  const enqueued: unknown[] = []
  const runtimeTurns: unknown[] = []
  const runtimePatches: unknown[] = []
  const labels: unknown[] = []
  const publishedContexts: unknown[] = []
  const navigations: unknown[] = []
  const createdConversations: unknown[] = []
  let eventListener: ((request: NewtabStartChatRequest) => void) | null = null
  let historyListener: ((item: {
    conversationId: string
    label: string
    profileId?: string
  }) => void) | null = null
  let eventReleases = 0
  let tabs = [{ tabId: 7, url: 'radius://newtab/' }, { tabId: 8, url: 'https://example.com' }]

  const snapshot = {
    activeTabId: 7,
    tabGroups: [],
    get tabs() { return tabs },
    addTab: async (url?: string, active?: boolean) => {
      order.push('add-tab')
      navigations.push({ active, kind: 'add-tab', url })
      return 9
    },
    loadAddress: async (url: string, options?: unknown) => {
      order.push('load')
      navigations.push({ kind: 'load', options, url })
      return url
    },
    replaceAddressInPlace: async (url: string, navigationOptions?: unknown) => {
      order.push('replace')
      navigations.push({ kind: 'replace', options: navigationOptions, url })
      if (options.navigate) return options.navigate()
      return url
    },
    setActiveTab: async (tabId: number) => {
      order.push('activate')
      navigations.push({ kind: 'activate', tabId })
    },
    splitTabWithTab: async (tabId: number, direction?: string) => {
      order.push('split')
      navigations.push({ direction, kind: 'split', tabId })
    },
  } as unknown as NativeBrowserShellTabsSourceSnapshot

  const service = new RendererChatTabRoutingService(
    {
      getSnapshot: () => ({ currentProfile: { id: 'profile-1' } }),
    } as ConstructorParameters<typeof RendererChatTabRoutingService>[0],
    {
      createConversation: (request) => {
        createdConversations.push(request)
        order.push('create')
        return identity
      },
      getBrowserTabExtras: () => ({
        projectPath: '/repos/radius',
        projectLabel: 'Radius',
        browsingSessionId: 'browse-1',
        persistenceRootPath: '/tmp/chat-7',
      }),
      openConversationForSurface: (request) => {
        order.push('open')
        return request.conversationId
          ? {
              ...identity,
              conversation: { ...identity.conversation, id: request.conversationId },
            }
          : identity
      },
      selectConversationForTab: () => {
        order.push('select')
        return identity
      },
      setPendingSeedForBrowserTab: (...args: unknown[]) => {
        order.push('seed')
        pendingSeeds.push(args)
        return true
      },
      updateConversationLabel: (...args: unknown[]) => {
        labels.push(args)
        return true
      },
    } as ConstructorParameters<typeof RendererChatTabRoutingService>[1],
    {
      beginConversationTurn: (...args: unknown[]) => {
        order.push('begin-turn')
        runtimeTurns.push(args)
      },
      getRuntimeSelection: () => context.runtime,
      setRuntimeSelection: (...args: unknown[]) => {
        runtimePatches.push(args)
      },
    } as ConstructorParameters<typeof RendererChatTabRoutingService>[2],
    {
      resolveChatContext: () => context,
    },
    {
      available: () => true,
      subscribeOpenChatFromHistory: (listener) => {
        historyListener = listener
        return () => { eventReleases += 1 }
      },
      subscribeStartChat: (listener) => {
        eventListener = listener
        return () => { eventReleases += 1 }
      },
    },
    {
      enqueueMessage: (_context, message) => {
        order.push('enqueue')
        enqueued.push(message)
        return options.enqueue?.()
      },
      generateTitle: async (options) => {
        order.push('title')
        options.onTitle('Native routing')
      },
      publishContext: (...args) => {
        order.push('publish-context')
        publishedContexts.push(args)
      },
    },
  )

  return {
    enqueued,
    createdConversations,
    eventListener: () => eventListener,
    historyListener: () => historyListener,
    eventReleases: () => eventReleases,
    labels,
    navigations,
    order,
    pendingSeeds,
    publishedContexts,
    runtimePatches,
    runtimeTurns,
    service,
    setTabs: (next: typeof tabs) => { tabs = next },
    snapshot,
  }
}

test('new project chat starts in the captured tab and retains its project scope without creating another tab', async () => {
  const h = createHarness()
  h.service.bind({}, { getSnapshot: () => h.snapshot })
  assert.equal(await h.service.startChatInCurrentTab({ browserTabId: 7 }), 7)
  assert.deepEqual(h.createdConversations, [{ browserTabId: 7, profileId: 'profile-1',
    projectPath: '/repos/radius', projectLabel: 'Radius', browsingSessionId: 'browse-1',
    persistenceRootPath: '/repos/radius', workspaceKind: undefined, workspaceId: undefined,
    sourceProjectPath: undefined, label: 'New Chat' }])
  assert.deepEqual(h.order, ['create', 'select', 'replace'])
  assert.equal(h.navigations.length, 1)
})

test('newtab modern chat start commits identity and message before in-place navigation', async () => {
  const harness = createHarness()
  const owner = {}
  harness.service.bind(owner, { getSnapshot: () => harness.snapshot })

  harness.eventListener()?.({
    browserTabId: 7,
    prompt: 'Explain this tab',
    displayText: 'Explain this tab',
    htmlContent: '<p>Explain this tab</p>',
    clientMessageId: 'client-1',
    mentionContexts: [{ path: '/repos/radius/README.md' }],
    imageAttachments: [],
    quoteAttachments: [{ id: 'quote-1', text: 'quoted' }],
    tabAttachments: [{ kind: 'browser-tab', tabIds: ['7'], tabId: '7' }],
    runtime: {
      provider: 'pi',
      model: 'override-model',
      intelligenceLevel: 'high',
      speed: 'fast',
      permissionMode: 'ask',
      chatMode: 'plan',
    },
  })
  await new Promise((resolve) => setImmediate(resolve))

  assert.deepEqual(harness.order, [
    'create',
    'begin-turn',
    'seed',
    'publish-context',
    'enqueue',
    'title',
    'select',
    'replace',
  ])
  assert.equal(harness.runtimeTurns.length, 1)
  assert.equal(harness.runtimePatches.length, 0)
  assert.equal(harness.pendingSeeds[0]?.[1], null)
  assert.equal(harness.publishedContexts.length, 1)
  assert.deepEqual(harness.enqueued[0], {
    clientMessageId: 'client-1',
    text: 'Explain this tab',
    displayText: 'Explain this tab',
    htmlContent: '<p>Explain this tab</p>',
    mentionContexts: [{ path: '/repos/radius/README.md' }],
    imageAttachments: [],
    quoteAttachments: [{ id: 'quote-1', text: 'quoted' }],
    tabAttachments: [{ kind: 'browser-tab', tabIds: ['7'], tabId: '7' }],
  })
  assert.deepEqual(harness.navigations, [{
    kind: 'replace',
    options: { tabId: 7, chatId: 'chat-7' },
    url: 'radius://chat/?id=chat-7',
  }])
  assert.equal(harness.labels.length, 1)
  assert.equal(harness.service.release(owner), true)
  assert.equal(harness.eventReleases(), 2)
})

test('first-submit acknowledgement waits for enqueue and replays one result across retries', async () => {
  let release!: () => void
  const h = createHarness({ enqueue: () => new Promise<void>(resolve => { release = resolve }) })
  h.service.bind({}, { getSnapshot: () => h.snapshot })
  const options = { browserTabId: 7, forceNewConversation: true,
    initialMessage: { clientMessageId: 'first', text: 'hello', displayText: 'hello' } }
  const first = h.service.submitInitialMessage(options)
  const concurrent = h.service.submitInitialMessage(options)
  let accepted = false
  void first.then(() => { accepted = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(accepted, false)
  assert.equal(h.createdConversations.length, 1)
  assert.equal(h.order.includes('select'), false, 'the page must not resolve its route before queue acceptance')
  release()
  const result = await first
  assert.deepEqual(result, { clientMessageId: 'first', ok: true, browserTabId: 7, chatId: 'chat-7' })
  assert.deepEqual(await concurrent, result)
  assert.deepEqual(await h.service.submitInitialMessage(options), result)
  assert.equal(h.createdConversations.length, 1)
  assert.equal(h.enqueued.length, 1)
})

test('an enqueue failure retries the same conversation and distinct tab requests remain distinct', async () => {
  let fail = true
  const h = createHarness({ enqueue: () => { if (fail) throw new Error('queue unavailable') } })
  h.service.bind({}, { getSnapshot: () => h.snapshot })
  const options = { browserTabId: 7, forceNewConversation: true,
    initialMessage: { clientMessageId: 'same-id', text: 'same text', displayText: 'same text',
      imageAttachments: [{ id: 'image', originalName: 'image.png', dataUrl: 'data:image/png;base64,aW1hZ2U=' }] } }
  assert.equal((await h.service.submitInitialMessage(options)).ok, false)
  assert.equal(h.createdConversations.length, 1)
  fail = false
  const replay = structuredClone(options)
  assert.equal((await h.service.submitInitialMessage(replay)).ok, true)
  assert.equal(h.enqueued[1], replay.initialMessage, 'the outbox supplies retry data; the host need not retain failed payloads')
  assert.equal(h.createdConversations.length, 1, 'failure must not orphan a new conversation per retry')
  assert.equal((await h.service.submitInitialMessage({ ...options, browserTabId: 8 })).ok, true)
  assert.equal(h.createdConversations.length, 2, 'request identity includes the originating tab')
})

test('a navigation failure after acceptance cannot enqueue the first message twice', async () => {
  const h = createHarness({ navigate: async () => { throw new Error('navigation failed') } })
  h.service.bind({}, { getSnapshot: () => h.snapshot })
  const options = { browserTabId: 7, forceNewConversation: true, transitionInPlace: true,
    initialMessage: { clientMessageId: 'accepted', text: 'hello', displayText: 'hello' } }
  const result = await h.service.submitInitialMessage(options)
  assert.equal(result.ok, true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(await h.service.submitInitialMessage(options), result)
  assert.equal(h.createdConversations.length, 1)
  assert.equal(h.enqueued.length, 1)
})

test('legacy chat start preserves the pending seed and explicit navigation mode', async () => {
  const harness = createHarness()
  harness.service.bind({}, { getSnapshot: () => harness.snapshot })

  const tabId = await harness.service.openChatInCurrentTab({
    seedPrompt: '  legacy seed  ',
    seedMentionContexts: [{ path: '/tmp/input.txt' }],
    seedHtmlContent: '<p>legacy seed</p>',
    seedImageAttachments: [],
    navigationMode: 'replace',
    runtime: {
      provider: 'pi',
      model: 'legacy-model',
      intelligenceLevel: 'low',
      speed: 'standard',
    },
  })

  assert.equal(tabId, 7)
  assert.equal(harness.runtimeTurns.length, 0)
  assert.equal(harness.runtimePatches.length, 1)
  assert.deepEqual(harness.pendingSeeds[0], [
    7,
    'legacy seed',
    [{ path: '/tmp/input.txt' }],
    '<p>legacy seed</p>',
    [],
  ])
  assert.deepEqual(harness.navigations, [{
    kind: 'load',
    options: { tabId: 7, navigationMode: 'replace' },
    url: 'radius://chat/?id=chat-7',
  }])
})

test('released or stale tab bindings cannot create a chat transaction', async () => {
  const harness = createHarness()
  const owner = {}
  harness.service.bind(owner, { getSnapshot: () => harness.snapshot })

  assert.equal(await harness.service.openChatInCurrentTab({ browserTabId: 99 }), null)
  assert.deepEqual(harness.order, [])
  assert.equal(harness.service.release({}), false)
  assert.equal(harness.service.release(owner), true)
  harness.eventListener()?.({ browserTabId: 7, prompt: 'stale event' })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(harness.order, [])
})

test('history requests focus an existing chat tab or create one through the native source', async () => {
  const harness = createHarness()
  harness.setTabs([
    { tabId: 7, url: 'https://example.com' },
    { tabId: 8, url: 'radius://chat/?id=history-chat' },
  ])
  harness.service.bind({}, { getSnapshot: () => harness.snapshot })

  harness.historyListener()?.({
    conversationId: 'history-chat',
    label: 'History chat',
    profileId: 'profile-history',
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(harness.navigations, [{ kind: 'activate', tabId: 8 }])

  harness.order.length = 0
  harness.navigations.length = 0
  harness.setTabs([{ tabId: 7, url: 'https://example.com' }])
  const tabId = await harness.service.openOrFocusChatTab({
    chatId: 'new-history-chat',
    historyItem: {
      conversationId: 'new-history-chat',
      label: 'New history chat',
      profileId: 'profile-history',
    } as Parameters<NonNullable<ReturnType<typeof harness.historyListener>>>[0],
  })
  assert.equal(tabId, 9)
  assert.deepEqual(harness.navigations, [{
    active: true,
    kind: 'add-tab',
    url: 'radius://chat/?id=new-history-chat',
  }])
})

test('new-tab and split chat routes mutate tabs only through the authoritative source', async () => {
  const harness = createHarness()
  harness.service.bind({}, { getSnapshot: () => harness.snapshot })

  assert.equal(await harness.service.openChatInNewTab({
    chatId: 'chat-7',
    seedPrompt: ' seed in new tab ',
  }), 9)
  assert.deepEqual(harness.navigations, [{
    active: true,
    kind: 'add-tab',
    url: 'radius://chat/?id=chat-7',
  }])
  assert.deepEqual(harness.pendingSeeds.at(-1), [9, 'seed in new tab'])

  harness.order.length = 0
  harness.navigations.length = 0
  harness.setTabs([
    { tabId: 7, url: 'https://example.com' },
    { tabId: 8, url: 'radius://chat/?id=chat-7' },
  ])
  assert.equal(await harness.service.openChatSplit({
    chatId: 'chat-7',
    direction: 'left',
  }), 8)
  assert.deepEqual(harness.navigations, [{ direction: 'left', kind: 'split', tabId: 8 }])

  harness.order.length = 0
  harness.navigations.length = 0
  harness.setTabs([{ tabId: 7, url: 'https://example.com' }])
  assert.equal(await harness.service.openChatSplit({
    chatId: 'chat-7',
  }), 9)
  assert.deepEqual(harness.navigations, [
    { active: false, kind: 'add-tab', url: 'radius://chat/?id=chat-7' },
    { direction: 'right', kind: 'split', tabId: 9 },
  ])
})

test('opening the parent conversation never reuses an active child transcript tab', async () => {
  const harness = createHarness()
  harness.service.bind({}, { getSnapshot: () => harness.snapshot })
  harness.setTabs([
    { tabId: 7, url: buildCodexSubagentPageUrl('chat-7', 'child', 'Child') },
    { tabId: 8, url: 'radius://chat/?id=chat-7' },
  ])
  assert.equal(await harness.service.openChatSplit({ chatId: 'chat-7' }), 8)
  assert.deepEqual(harness.navigations, [{ direction: 'right', kind: 'split', tabId: 8 }])
})

test('a queued transaction cannot recreate a released surface and accepted work cannot resurrect a closed tab', async () => {
  const h = createHarness()
  const owner = {}
  h.service.bind(owner, { getSnapshot: () => h.snapshot })
  const request = { browserTabId: 7, initialMessage: { clientMessageId: 'closed', text: 'hello', displayText: 'hello' } }
  const pending = h.service.submitInitialMessage(request)
  h.service.release(owner)
  assert.equal((await pending).ok, false)
  assert.equal(h.createdConversations.length, 0)

  let accept: (() => void) | undefined
  const closing = createHarness({ enqueue: () => new Promise<void>(resolve => { accept = resolve }) })
  closing.service.bind({}, { getSnapshot: () => closing.snapshot })
  const submitted = closing.service.submitInitialMessage(request)
  await new Promise(resolve => setImmediate(resolve))
  closing.setTabs([])
  accept?.()
  assert.equal((await submitted).ok, true, 'queue acceptance remains true even if its presentation closed')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(closing.order.includes('select'), false)
  assert.equal(closing.navigations.length, 0)
})

test('a side chat request splits beside the tab that asked, not the active tab', async () => {
  const opened: unknown[] = []
  let listener: ((request: { browserTabId: number; chatId: string }) => void) | null = null
  let releases = 0
  const splitTabWithUrl = async () => 9
  const snapshot = {
    activeTabId: 7,
    tabGroups: [],
    tabs: [{ tabId: 7, url: 'radius://newtab/' }, { tabId: 8, url: 'radius://chat/?id=source' }],
    splitTabWithUrl,
  }
  const service = new RendererChatTabRoutingService(
    undefined, undefined, undefined, undefined,
    {
      available: () => true,
      subscribeOpenChatFromHistory: () => () => { releases += 1 },
      subscribeStartChat: () => () => { releases += 1 },
      subscribeOpenSideChat: (next) => {
        listener = next
        return () => { releases += 1 }
      },
    },
    undefined, undefined,
    async (target, chatId) => {
      opened.push({ target, chatId })
      return 9
    },
  )
  const owner = {}
  service.bind(owner, { getSnapshot: () => snapshot } as unknown as Parameters<typeof service.bind>[1])
  assert.ok(listener)
  ;(listener as (request: { browserTabId: number; chatId: string }) => void)({ browserTabId: 8, chatId: 'side-chat' })
  await Promise.resolve()
  assert.deepEqual(opened, [{
    target: { activeTabId: 8, tabs: snapshot.tabs, tabGroups: snapshot.tabGroups, splitTabWithUrl },
    chatId: 'side-chat',
  }])
  assert.equal(service.release(owner), true)
  assert.equal(releases, 3)
})
