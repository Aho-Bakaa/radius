import assert from 'node:assert/strict'
import test from 'node:test'

import { NEWTAB_AUTH_COMPLETED_CHANNEL } from '../../src/shared/internal-pages/newtab-commands.ts'
import { WORKOS_AUTH_LOGIN_COMPLETED_STORAGE_KEY } from '../../src/shared/workos-auth/contracts.ts'
import {
  RendererNewtabCommandService,
  type RendererNewtabCommandBinding,
} from '../../src/renderer/features/tabs/runtime/renderer-newtab-command-service.ts'
import type {
  TabManager,
  WebContentsHandle,
} from '../../src/renderer/features/tabs/runtime/tab-manager.ts'
import { setTerminalTabDisplayState, terminalTabDisplayStore } from '../../src/renderer/features/terminal/terminal-tab-display-store.ts'
import { subscribeToChatOpenSideChat, subscribeToNewtabStartChat } from '../../src/renderer/features/tabs/internal-pages/newtab-events'

function webContents(
  id: number,
  pageMessages: Array<{ channel: string; payload: unknown }>,
): WebContentsHandle {
  return {
    id,
    isDestroyed: false,
    url: 'radius://newtab/',
    internalPages: {
      postMessage: (channel: string, payload?: unknown) => {
        pageMessages.push({ channel, payload })
      },
    },
  } as unknown as WebContentsHandle
}

function managerHarness(initialHandles: readonly WebContentsHandle[]) {
  const handles = [...initialHandles]
  let removed: ((handle: WebContentsHandle) => void) | null = null
  const manager = {
    list: () => handles,
    onTabRemoved: (listener: (handle: WebContentsHandle) => void) => {
      removed = listener
      return () => {
        removed = null
      }
    },
  } as Pick<TabManager, 'list' | 'onTabRemoved'>
  return {
    manager,
    remove(handle: WebContentsHandle) {
      const index = handles.indexOf(handle)
      if (index >= 0) handles.splice(index, 1)
      removed?.(handle)
    },
  }
}

function binding(
  manager: Pick<TabManager, 'list' | 'onTabRemoved'>,
  opened: string[],
): RendererNewtabCommandBinding {
  return {
    authCompletionEnabled: true,
    manager,
    onCloseBrowserTab: () => {},
    onOpenUrl: (_target, url) => opened.push(`same:${url}`),
    onOpenUrlInSplit: (url, anchorTabId) => opened.push(`split:${anchorTabId}:${url}`),
    onOpenUrlInTab: (url) => opened.push(`tab:${url}`),
    onSetDefaultChatEffort: () => {},
    onSetDefaultChatPermissions: () => {},
    onTerminalFocusChanged: () => {},
  }
}

async function flushPromises(): Promise<void> {
  await Promise.resolve()
  await new Promise<void>((resolve) => setImmediate(resolve))
}

test('terminal directory messages update only their sending tab and stale handlers cannot overwrite them', () => {
  const handle = { ...webContents(910001, []),
    url: 'radius://terminal/?scopeId=scope&conversationId=terminal&terminalInstanceId=one',
  } as WebContentsHandle
  const harness = managerHarness([handle])
  const service = new RendererNewtabCommandService({ eventTarget: () => null, sessionStorage: () => null })
  const owner = {}
  service.bind(owner, binding(harness.manager, []))
  const handlers = service.buildHandlers(owner, handle)
  try {
    handlers.handlePageMessage('terminal:display-changed', {
      browserTabId: 910002, title: 'vim', cliAppId: 'invalid',
      cwd: ' /tmp/project/src ', sessionProjectPath: ' /tmp/project ',
    })
    assert.deepEqual(terminalTabDisplayStore.getSnapshot().get(handle.id), {
      title: 'vim', cliAppId: null, cwd: '/tmp/project/src', sessionProjectPath: '/tmp/project',
    })
    assert.equal(terminalTabDisplayStore.getSnapshot().has(910002), false)
    handlers.handlePageMessage('terminal:display-changed', {
      title: null, cliAppId: null, cwd: '/tmp/project/docs', sessionProjectPath: '/tmp/project',
    })
    assert.equal(terminalTabDisplayStore.getSnapshot().get(handle.id)?.cwd, '/tmp/project/docs')
    handlers.handlePageMessage('terminal:display-changed', {
      title: null, cliAppId: null, cwd: { path: '/untrusted' }, sessionProjectPath: 123,
    })
    assert.equal(terminalTabDisplayStore.getSnapshot().has(handle.id), false)
    handlers.handlePageMessage('terminal:display-changed', {
      title: null, cliAppId: null, cwd: '/tmp/project/docs',
    })
    assert.equal(terminalTabDisplayStore.getSnapshot().get(handle.id)?.cwd, '/tmp/project/docs')
    harness.remove(handle)
    assert.equal(terminalTabDisplayStore.getSnapshot().has(handle.id), false,
      'Closing a tab releases its directory even without a page-side cleanup message')
    service.release(owner)
    handlers.handlePageMessage('terminal:display-changed', { title: null, cliAppId: null, cwd: '/stale' })
    assert.equal(terminalTabDisplayStore.getSnapshot().has(handle.id), false)
  } finally {
    service.release(owner)
    setTerminalTabDisplayState(handle.id, { title: null, cliAppId: null })
  }
})

test('a chat page opens a side chat anchored on its own tab, once, and only with a fresh UUID', () => {
  const host = globalThis as { window?: unknown }
  const previousWindow = host.window
  host.window = new EventTarget()
  const chatId = '3f2b8a6e-1c4d-4e5f-8a9b-0c1d2e3f4a5b'
  const requested: string[] = []
  const unsubscribe = subscribeToChatOpenSideChat(request => (
    requested.push(`${request.browserTabId}:${request.chatId}`)
  ))
  const chatHandle = { ...webContents(910003, []), url: 'radius://chat/?id=source' } as WebContentsHandle
  const webHandle = { ...webContents(910004, []), url: 'https://example.test/' } as WebContentsHandle
  const harness = managerHarness([chatHandle, webHandle])
  const service = new RendererNewtabCommandService({ eventTarget: () => null, sessionStorage: () => null })
  const owner = {}
  service.bind(owner, binding(harness.manager, []))
  try {
    const handlers = service.buildHandlers(owner, chatHandle)
    assert.equal(handlers.handlePageMessage('chat:open-side-chat', { chatId }), true)
    // The same click can arrive over more than one page transport.
    handlers.handlePageMessage('chat:open-side-chat', { chatId })
    for (const invalid of ['source', '', '../x', `${chatId}?id=other`, 42, null]) {
      handlers.handlePageMessage('chat:open-side-chat', { chatId: invalid })
    }
    assert.equal(
      service.buildHandlers(owner, webHandle).handlePageMessage('chat:open-side-chat', {
        chatId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      }),
      false,
      'A web page cannot ask the host for a side chat',
    )
    assert.deepEqual(requested, [`910003:${chatId}`])

    service.release(owner)
    handlers.handlePageMessage('chat:open-side-chat', { chatId: 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee' })
    assert.equal(requested.length, 1, 'A released owner cannot open a side chat')
  } finally {
    service.release(owner)
    unsubscribe()
    if (previousWindow === undefined) delete host.window
    else host.window = previousWindow
  }
})

test('newtab command service owns routing, browser-status cache, and auth readiness outside React', async () => {
  const previousWindow = (globalThis as typeof globalThis & { window?: unknown }).window
  const eventTarget = new EventTarget()
  const storage = new Map<string, string>()
  const fakeWindow = Object.assign(eventTarget, {
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      removeItem: (key: string) => storage.delete(key),
    },
  })
  ;(globalThis as typeof globalThis & { window?: unknown }).window = fakeWindow

  const pageMessages: Array<{ channel: string; payload: unknown }> = []
  const handle = webContents(11, pageMessages)
  const harness = managerHarness([handle])
  const opened: string[] = []
  let defaultBrowserReads = 0
  let nowMs = 100
  const service = new RendererNewtabCommandService({
    eventTarget: () => eventTarget,
    getDefaultBrowserStatus: async () => {
      defaultBrowserReads += 1
      return { isDefault: true, canPrompt: false }
    },
    now: () => nowMs,
    sessionStorage: () => fakeWindow.sessionStorage,
  })
  const owner = {}

  try {
    service.bind(owner, binding(harness.manager, opened))
    const handlers = service.buildHandlers(owner, handle)

    assert.equal(handlers.handlePageMessage('newtab:open-url', { url: 'https://example.test/' }), true)
    assert.equal(
      handlers.handlePageMessage('newtab:open-url-in-split', { url: 'https://split.test/' }),
      true,
    )
    assert.deepEqual(opened, [
      'same:https://example.test/',
      'split:11:https://split.test/',
    ])

    handlers.handlePageMessage('newtab:default-browser-status-request', {})
    await flushPromises()
    nowMs += 1
    handlers.handlePageMessage('newtab:default-browser-status-request', {})
    await flushPromises()
    assert.equal(defaultBrowserReads, 1)
    assert.ok(pageMessages.some(({ payload }) => (
      (payload as { isDefault?: boolean })?.isDefault === true
    )))

    storage.set(WORKOS_AUTH_LOGIN_COMPLETED_STORAGE_KEY, '1')
    handlers.handlePageMessage('newtab:ready', {})
    assert.equal(storage.has(WORKOS_AUTH_LOGIN_COMPLETED_STORAGE_KEY), false)
    assert.ok(pageMessages.some(({ channel, payload }) => (
      channel === NEWTAB_AUTH_COMPLETED_CHANNEL
      && (payload as { authenticated?: boolean })?.authenticated === true
    )))

    harness.remove(handle)
    storage.set(WORKOS_AUTH_LOGIN_COMPLETED_STORAGE_KEY, '1')
    eventTarget.dispatchEvent(new CustomEvent('browser-shell:workos-auth-login-completed'))
    assert.equal(storage.has(WORKOS_AUTH_LOGIN_COMPLETED_STORAGE_KEY), true)
    assert.equal(service.release(owner), true)
  } finally {
    if (previousWindow === undefined) {
      delete (globalThis as typeof globalThis & { window?: unknown }).window
    } else {
      ;(globalThis as typeof globalThis & { window?: unknown }).window = previousWindow
    }
  }
})

test('newtab command service fences handlers from a released owner', () => {
  const pageMessages: Array<{ channel: string; payload: unknown }> = []
  const handle = webContents(21, pageMessages)
  const harness = managerHarness([handle])
  const opened: string[] = []
  const service = new RendererNewtabCommandService({
    eventTarget: () => null,
    sessionStorage: () => null,
  })
  const firstOwner = {}
  const secondOwner = {}

  service.bind(firstOwner, binding(harness.manager, opened))
  const staleHandlers = service.buildHandlers(firstOwner, handle)
  service.bind(secondOwner, binding(harness.manager, opened))
  staleHandlers.handlePageMessage('newtab:open-url', { url: 'https://stale.test/' })
  assert.deepEqual(opened, [])

  service.buildHandlers(secondOwner, handle)
    .handlePageMessage('newtab:open-url', { url: 'https://current.test/' })
  assert.deepEqual(opened, ['same:https://current.test/'])
})

test('modern first submits reach the transaction across tabs and on retry, regardless of equal text', () => {
  const previousWindow = (globalThis as typeof globalThis & { window?: unknown }).window
  ;(globalThis as typeof globalThis & { window?: unknown }).window = new EventTarget()
  const received: Array<{ tabId: number; id?: string }> = []
  const unsubscribe = subscribeToNewtabStartChat(request => received.push({ tabId: request.browserTabId, id: request.clientMessageId }))
  const first = webContents(1, [])
  const second = webContents(2, [])
  const harness = managerHarness([first, second])
  const service = new RendererNewtabCommandService({ eventTarget: () => null, sessionStorage: () => null })
  const owner = {}
  try {
    service.bind(owner, binding(harness.manager, []))
    service.buildHandlers(owner, first).handlePageMessage('newtab:start-chat', { prompt: 'same', clientMessageId: 'a' })
    const handler = service.buildHandlers(owner, second)
    handler.handlePageMessage('newtab:start-chat', { prompt: 'same', clientMessageId: 'b' })
    Object.assign(second, { url: 'radius://chat/?id=accepted-chat' })
    assert.equal(handler.handlePageMessage('newtab:start-chat', { prompt: 'same', clientMessageId: 'b' }), true)
    assert.deepEqual(received, [{ tabId: 1, id: 'a' }, { tabId: 2, id: 'b' }, { tabId: 2, id: 'b' }])
  } finally {
    service.release(owner)
    unsubscribe()
    if (previousWindow === undefined) delete (globalThis as typeof globalThis & { window?: unknown }).window
    else (globalThis as typeof globalThis & { window?: unknown }).window = previousWindow
  }
})
