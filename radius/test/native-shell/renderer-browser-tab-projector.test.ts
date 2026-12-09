import assert from 'node:assert/strict'
import test from 'node:test'
import { metadataWithOwnedTabTitle, tabOwnedTitleSource } from '../../src/shared/tabs/tab-owned-title'

test('main-owned labels beat stale renderer display data and preserve explicit overrides', () => {
  const url = 'radius://chat/?id=owned'
  const metadata = metadataWithOwnedTabTitle({}, tabOwnedTitleSource(url, {})!.key, 'Saved label')
  const observed = { id: 41, url, metadata, materialized: false, title: 'New Chat', themeColor: null }
  const projected = tabFromNativeSnapshotState(observed, null, false, { displayTitle: 'Old renderer label' })
  assert.equal(projected.displayTitle, 'Saved label')
  assert.equal(projected.displayTitleSource, 'chat')
  const terminalDock = { displayTitle: 'Running build', displayTitleSource: 'terminal-osc' as const }
  assert.equal(tabFromNativeSnapshotState(observed, null, false, terminalDock).displayTitle, 'Running build')
  const renamed = metadataWithOwnedTabTitle({ radius: { tab: { titleOverride: 'Explicit' } } }, tabOwnedTitleSource(url, {})!.key, 'Saved label')
  assert.equal(tabFromNativeSnapshotState({ ...observed, metadata: renamed }, null, false).displayTitle, 'Explicit')
  assert.equal(tabFromNativeSnapshotState({ ...observed, url: 'https://example.test' }, null, false).displayTitle, undefined)
})

test('subagent routes retain their own labels rather than inheriting the parent conversation title', () => {
  for (const [url, title] of [
    ['radius://chat/?id=parent&subagent=', 'Subagents'],
    ['radius://chat/?id=parent&subagent=child&subagentName=Research', 'Subagent — Research'],
  ]) {
    const source = tabOwnedTitleSource(url, {})
    assert.equal(source?.conversationId, null)
    assert.equal(source?.defaultTitle, title)
  }
})

import {
  observedStateWithNativeSnapshotSeed,
  tabFromNativeSnapshotState,
  tabFromWebContents,
} from '../../src/renderer/features/tabs/runtime/renderer-browser-tab-projector.ts'
import type {
  WebContentsHandle,
  WebContentsObservedState,
} from '../../src/renderer/features/tabs/runtime/tab-manager.ts'
import { fileIconDataUri } from '../../src/shared/icons/file-icon.ts'
import { getChatPageDoneFaviconDataUri } from '../../src/renderer/features/tabs/lib/chat-page-favicon.ts'
import {
  clearFaviconCacheForTest,
  getCachedFaviconDataUri,
  subscribeFaviconCache,
} from '../../src/renderer/shared/lib/favicon-cache.ts'

test('browser tab projector keeps newer handle observations over the native seed', () => {
  const merged = observedStateWithNativeSnapshotSeed(
    { title: 'observed', loading: false },
    { title: 'snapshot', loading: true, pinned: true },
  )

  assert.equal(merged?.title, 'observed')
  assert.equal(merged?.loading, false)
  assert.equal(merged?.pinned, true)
})

test('browser tab projector materializes snapshot-only tabs without native handle reads', () => {
  const tab = tabFromNativeSnapshotState({
    id: 41,
    browserTabId: 410,
    browserWindowId: 7,
    openerTabId: 11,
    url: 'https://example.test/page',
    title: 'Snapshot tab',
    highlighted: true,
    pinned: true,
    groupId: 9,
    materialized: false,
    discarded: true,
    loading: false,
    loadProgress: 1,
    canGoBack: true,
    canGoForward: false,
    devToolsOpened: false,
    favicons: [],
  } as WebContentsObservedState & { id: number }, 41, false)

  assert.equal(tab.tabId, 41)
  assert.equal(tab.browserTabId, 410)
  assert.equal(tab.browserWindowId, 7)
  assert.equal(tab.active, true)
  assert.equal(tab.pinned, true)
  assert.equal(tab.materialized, false)
  assert.equal(tab.discarded, true)
  assert.equal(tab.title, 'Snapshot tab')
})

test('browser tab projector can render a live handle entirely from observed state', () => {
  let nativeReads = 0
  const handle = {
    id: 52,
    isDestroyed: false,
    get url() {
      nativeReads += 1
      throw new Error('native URL read was not allowed')
    },
    get title() {
      nativeReads += 1
      throw new Error('native title read was not allowed')
    },
  } as unknown as WebContentsHandle
  const observed = {
    browserTabId: 520,
    browserWindowId: 8,
    openerTabId: -1,
    url: 'https://observed.example.test/',
    title: 'Observed tab',
    highlighted: true,
    pinned: false,
    groupId: -1,
    materialized: true,
    discarded: false,
    loading: false,
    loadProgress: 1,
    canGoBack: false,
    canGoForward: true,
    devToolsOpened: false,
    favicons: [],
  } as WebContentsObservedState

  const tab = tabFromWebContents(handle, 52, observed, false, undefined, {
    allowNativeFallback: false,
  })

  assert.equal(nativeReads, 0)
  assert.equal(tab.tabId, 52)
  assert.equal(tab.browserTabId, 520)
  assert.equal(tab.active, true)
  assert.equal(tab.canGoForward, true)
  assert.equal(tab.url, 'https://observed.example.test/')
})

test('snapshot projection keeps favicon fallback, status, override, and theme in their own slots', () => {
  const observed = { id: 41, url: 'radius://files/?path=%2Fowned%2Fconfig.toml' }
  for (const theme of ['light', 'dark'] as const) {
    const metadata = { faviconTheme: theme }
    assert.deepEqual(tabFromNativeSnapshotState(observed, 41, false, metadata).favicons,
      [fileIconDataUri('config.toml', theme)])
    assert.deepEqual(tabFromNativeSnapshotState({ ...observed, favicon: fileIconDataUri('main.py') },
      41, false, metadata).favicons, [fileIconDataUri('main.py', theme)])
    assert.deepEqual(tabFromNativeSnapshotState({ ...observed, url: 'radius://chat/' }, 41, false,
      { ...metadata, faviconStatus: 'done', faviconBadgeColor: '#88aaff' }).favicons,
    [getChatPageDoneFaviconDataUri('#88aaff', theme)])
    assert.deepEqual(tabFromNativeSnapshotState(observed, 41, false,
      { ...metadata, faviconOverride: 'owned-override' }).favicons, ['owned-override'])
  }
  assert.deepEqual(tabFromNativeSnapshotState({ ...observed, url: 'https://example.test', favicon: 'site-icon' },
    41, false).favicons, ['site-icon'])
})

function projectLoadingTab(handle: WebContentsHandle, url: string, state: WebContentsObservedState = {}) {
  return tabFromWebContents(handle, null, {
    url, loading: true, materialized: true, favicons: [], ...state,
  }, false, undefined, { allowNativeFallback: false })
}

const flushFaviconLookup = () => new Promise<void>(resolve => setImmediate(resolve))

test('loading tabs publish saved favicon pixels before any page favicon event, without activation', async () => {
  clearFaviconCacheForTest()
  const calls: unknown[][] = []
  const pageUrl = 'https://early.example.test/page'
  let cacheChanges = 0
  const unsubscribe = subscribeFaviconCache(() => { cacheChanges += 1 })
  const handle = {
    id: 61,
    get url() { throw new Error('use the observed navigation URL') },
    getFaviconImageForPageUrl: async (...args: unknown[]) => {
      calls.push(args)
      return { pngData: new Uint8Array([1, 2, 3]), pixelWidth: 48, pixelHeight: 48 }
    },
    getFaviconImage: () => { throw new Error('there is no announced favicon yet') },
    loadURL: () => { throw new Error('warmup must not load the page') },
    activate: () => { throw new Error('warmup must not activate a background tab') },
  } as unknown as WebContentsHandle

  try {
    const tab = projectLoadingTab(handle, pageUrl)
    assert.equal(tab.active, false)
    assert.equal(tab.loading, true)
    assert.deepEqual(tab.favicons, [])
    // The lookup starts during projection, not on a later favicon event.
    assert.deepEqual(calls, [[pageUrl, 48]])
    await flushFaviconLookup()
    assert.equal(getCachedFaviconDataUri(tab.url), 'data:image/png;base64,AQID')
    assert.equal(cacheChanges, 1, 'notify native chrome as soon as the saved image arrives')
  } finally {
    unsubscribe()
  }
})

test('a missing favicon is queried once per loading URL, with retries on redirect and reload', async () => {
  clearFaviconCacheForTest()
  const calls: string[] = []
  const handle = {
    id: 62,
    getFaviconImageForPageUrl: async (url: string) => { calls.push(url); return null },
  } as unknown as WebContentsHandle
  const first = 'https://missing.example.test/'
  const redirected = 'https://missing.example.test/redirected'

  projectLoadingTab(handle, first)
  await flushFaviconLookup()
  for (let update = 0; update < 10; update += 1) {
    projectLoadingTab(handle, first, { title: `Update ${update}`, loadProgress: update / 10 })
  }
  assert.deepEqual(calls, [first])
  projectLoadingTab(handle, redirected)
  await flushFaviconLookup()
  projectLoadingTab(handle, redirected, { loading: false })
  projectLoadingTab(handle, redirected)
  await flushFaviconLookup()
  assert.deepEqual(calls, [first, redirected, redirected])
})

test('favicon warmup skips internal, idle, discarded, unmaterialized and destroyed tabs', async () => {
  clearFaviconCacheForTest()
  let calls = 0
  const handle = {
    id: 63,
    isDestroyed: false,
    getFaviconImageForPageUrl: async () => { calls += 1; return null },
  }
  const typed = handle as unknown as WebContentsHandle
  projectLoadingTab(typed, 'radius://chat/')
  projectLoadingTab(typed, 'about:blank')
  projectLoadingTab(typed, 'https://skip.example.test/', { loading: false })
  projectLoadingTab(typed, 'https://skip.example.test/', { materialized: false })
  projectLoadingTab(typed, 'https://skip.example.test/', { discarded: true })
  handle.isDestroyed = true
  projectLoadingTab(typed, 'https://skip.example.test/')
  await flushFaviconLookup()
  assert.equal(calls, 0)
})

test('a late saved favicon from an earlier navigation never replaces the redirected page cache', async () => {
  clearFaviconCacheForTest()
  const first = 'https://before.example.test/'
  const redirected = 'https://after.example.test/'
  let finishFirst!: (value: { pngData: Uint8Array }) => void
  const handle = {
    id: 64,
    getFaviconImageForPageUrl: (url: string) => url === first
      ? new Promise(resolve => { finishFirst = resolve })
      : Promise.resolve({ pngData: new Uint8Array([4, 5, 6]) }),
  } as unknown as WebContentsHandle

  projectLoadingTab(handle, first)
  const tab = projectLoadingTab(handle, redirected)
  await flushFaviconLookup()
  assert.equal(getCachedFaviconDataUri(tab.url), 'data:image/png;base64,BAUG')
  finishFirst({ pngData: new Uint8Array([1, 2, 3]) })
  await flushFaviconLookup()
  assert.equal(getCachedFaviconDataUri(first), 'data:image/png;base64,AQID')
  assert.equal(getCachedFaviconDataUri(tab.url), 'data:image/png;base64,BAUG')
})
