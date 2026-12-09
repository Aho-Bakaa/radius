import { toUserFacingInternalPageUrl } from '@shared/internal-pages/urls'
import { mayHaveUrlScheme } from '@shared/radius-core-surfaces/urls'
import type { BrowserShellPersistedNavigationHistory } from '@shared/tabs/tab-session'
import {
  getBrowserTabFaviconsForUrl,
  type BrowserTabFaviconTheme,
} from '../lib/chat-page-favicon'
import type {
  BrowserTabDisplayMetadata,
  BrowserTabDisplayTitleSource,
  BrowserTabFaviconStatus,
} from '../lib/browser-tab-display-metadata'
import { tabTitleOverrideFromMetadata } from '../lib/tab-title-override-metadata'
import { tabOwnedTitleFromMetadata } from '@shared/tabs/tab-owned-title'
import {
  ensureSavedPageFaviconDataUri,
  registerFaviconSourceForWebContents,
} from '@renderer/shared/lib/favicon-cache'
import { navigationHistorySnapshotForWebContents } from './tab-navigation-history'
import type {
  BrowserTab,
  BrowserTabMediaCaptureState,
} from './browser-tab-model'
import type { WebContentsHandle, WebContentsObservedState } from './tab-manager'

export type BrowserWebContentsHandle = WebContentsHandle & {
  readonly loadProgress?: number
  readonly devToolsOpened?: boolean
  readonly browserTabId?: number
  readonly browserWindowId?: number
  readonly openerTabId?: number
  getBrowserIdentity?: () => { browserTabId: number; browserWindowId: number }
  readonly pinned?: boolean
  readonly highlighted?: boolean
  readonly groupId?: number
  readonly materialized?: boolean
  readonly muted?: boolean
  readonly frozen?: boolean
  readonly discarded?: boolean
  readonly needsAttention?: boolean
  readonly autoDiscardable?: boolean
  readonly audible?: boolean
  readonly mediaCapture?: BrowserTabMediaCaptureState
  readonly topEdgeColor?: string | null
  readonly metadata?: unknown
  setMetadata?: (metadata: unknown) => boolean
  stashForRestore?: (restoreToken: string) => boolean
  setHighlighted?: (highlighted: boolean) => boolean
  setAudioMuted?: (muted: boolean) => void
  printOpenPreview?: (options?: { saveAsPdfPath?: string; selectionOnly?: boolean }) => Promise<boolean>
  stopMediaCapture?: (options?: { userMedia?: boolean; displayMedia?: boolean }) => boolean
  setFrozen?: (frozen: boolean) => boolean
  discard?: () => boolean
  setNeedsAttention?: (needsAttention: boolean) => boolean
  setAutoDiscardable?: (autoDiscardable: boolean) => boolean
  setOpener?: (opener: WebContentsHandle | number | null) => boolean
  readonly navigationHistory?: {
    getActiveIndex?: () => number
    getAllEntries?: () => Array<{
      url?: string
      title?: string
    }>
  }
  readonly favicons?: string[]
  readonly favicon?: string
  openDevTools?: (options?: {
    mode?: 'right' | 'bottom' | 'detach' | 'undocked'
    activate?: boolean
    title?: string
  }) => void
  closeDevTools?: () => void
  setDevToolsWebContents?: (devToolsWebContentsId: number) => void
  cookies?: { clear: (details: { url: string }) => Promise<void> }
  storage?: { clearAll: () => Promise<void> }
  contentSettings?: {
    get: (type: string, url: string) => Promise<string>
    set: (type: string, pattern: string, value: string) => Promise<void>
  }
  executeJavaScript?: <T = unknown>(code: string, expectedDocumentId?: string, options?: { userGesture?: boolean }) => Promise<T>
  internalPages?: {
    onMessage?: (channel: string, handler: (payload: unknown) => void) => () => void
    postMessage?: (channel: string, payload?: unknown) => void
    send?: (channel: string, payload?: unknown) => void
    getInfo?: () => unknown
    refreshInfo?: () => Promise<unknown>
    whenReady?: () => Promise<unknown>
  }
  sendToInternalPage?: (channel: string, payload?: unknown) => void
}

function browserTabIdForHandle(handle: WebContentsHandle | null | undefined): number | null {
  if (!handle) return null
  const typed = handle as BrowserWebContentsHandle
  if (
    typeof typed.browserTabId === 'number' &&
    Number.isFinite(typed.browserTabId) &&
    typed.browserTabId > 0
  ) {
    return typed.browserTabId
  }
  try {
    const identity = typed.getBrowserIdentity?.()
    return typeof identity?.browserTabId === 'number' &&
      Number.isFinite(identity.browserTabId) &&
      identity.browserTabId > 0
      ? identity.browserTabId
      : null
  } catch {
    return null
  }
}

function extensionIdFromChromeExtensionUrl(url: string | undefined): string | null {
  if (!url || !mayHaveUrlScheme(url, 'chrome-extension')) return null
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'chrome-extension:' && parsed.hostname
      ? parsed.hostname
      : null
  } catch {
    return null
  }
}

function normalizeBrowserTabMediaCaptureState(value: unknown): BrowserTabMediaCaptureState {
  const state = value && typeof value === 'object'
    ? value as Record<string, unknown>
    : {}
  return {
    capturingAudio: Boolean(state.capturingAudio),
    capturingVideo: Boolean(state.capturingVideo),
    capturingTab: Boolean(state.capturingTab),
    capturingWindow: Boolean(state.capturingWindow),
    capturingDisplay: Boolean(state.capturingDisplay),
    beingMirrored: Boolean(state.beingMirrored),
    beingCaptured: Boolean(state.beingCaptured),
  }
}

function readNativeValue<T>(
  allowRead: boolean,
  read: () => T | undefined,
): T | undefined {
  if (!allowRead) return undefined
  try {
    return read()
  } catch {
    return undefined
  }
}

function readNativeString(
  allowRead: boolean,
  read: () => unknown,
  fallback = '',
): string {
  const value = readNativeValue(allowRead, read)
  return typeof value === 'string' ? value : fallback
}

function readNativeNumber(
  allowRead: boolean,
  read: () => unknown,
  fallback: number,
): number {
  const value = readNativeValue(allowRead, read)
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function readNativeBoolean(
  allowRead: boolean,
  read: () => unknown,
  fallback: boolean,
): boolean {
  const value = readNativeValue(allowRead, read)
  return typeof value === 'boolean' ? value : fallback
}

function getWebContentsFavicons(
  webContents: WebContentsHandle,
  observedState: WebContentsObservedState | undefined,
  observedUrl: string,
  faviconStatus?: BrowserTabFaviconStatus | null,
  faviconBadgeColor?: string | null,
  faviconOverride?: string | null,
  faviconTheme?: BrowserTabFaviconTheme | null,
  allowNativeFallback = true,
): string[] {
  const typed = webContents as BrowserWebContentsHandle
  const nativeFavicons = readNativeValue(allowNativeFallback, () => typed.favicons)
  const nativeFavicon = readNativeValue(allowNativeFallback, () => typed.favicon)
  const favicons = getBrowserTabFaviconsForUrl(
    observedUrl,
    observedState?.favicons ?? nativeFavicons,
    observedState?.favicon ?? nativeFavicon,
    faviconStatus,
    faviconBadgeColor,
    faviconOverride,
    faviconTheme,
  )
  if (favicons.length > 0) return favicons

  const extensionId = extensionIdFromChromeExtensionUrl(observedUrl)
  const extensionIconUrl = extensionId
    ? window.__browserShellExtensionActionIconUrls?.get(extensionId)
    : undefined
  return extensionIconUrl ? [extensionIconUrl] : []
}

/** Merge a canonical native seed beneath newer per-handle observations. */
export function observedStateWithNativeSnapshotSeed(
  managerObservedState: WebContentsObservedState | undefined,
  nativeSeedState: WebContentsObservedState | undefined,
): WebContentsObservedState | undefined {
  if (!managerObservedState) return nativeSeedState
  if (!nativeSeedState) return managerObservedState
  const merged: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(nativeSeedState)) {
    if (value !== undefined) merged[key] = value
  }
  for (const [key, value] of Object.entries(managerObservedState)) {
    if (value !== undefined) merged[key] = value
  }
  return merged as WebContentsObservedState
}

// A cache miss must not become an IPC lookup on every progress/title update.
// Weak keys release closed handles; ending a load permits a retry on reload.
const loadingFaviconPages = new WeakMap<WebContentsHandle, string>()

function warmLoadingPageFavicon(webContents: WebContentsHandle, url: string, loading: boolean): void {
  if (!loading) {
    loadingFaviconPages.delete(webContents)
    return
  }
  if (loadingFaviconPages.get(webContents) === url) return
  loadingFaviconPages.set(webContents, url)
  if (!mayHaveUrlScheme(url, 'https') && !mayHaveUrlScheme(url, 'http')) return

  // Read saved pixels from this tab's Chromium context before the page emits
  // page-favicon-updated. Do not fetch a guessed icon URL or activate/load tabs.
  // Do not alias current tab metadata: a redirect may finish before this does.
  void ensureSavedPageFaviconDataUri(url, webContents)
}

export function tabFromWebContents(
  webContents: WebContentsHandle,
  activeTabId: number | null,
  observedState: WebContentsObservedState | undefined,
  fallbackPinned: boolean,
  displayMetadata?: BrowserTabDisplayMetadata,
  options: {
    allowNativeFallback?: boolean
    suppliedNavigationHistory?: { snapshot: BrowserShellPersistedNavigationHistory | undefined }
  } = {},
): BrowserTab {
  const typed = webContents as BrowserWebContentsHandle
  const active = webContents.id === activeTabId
  const allowNativeRead = active && options.allowNativeFallback !== false
  const browserTabId = typeof observedState?.browserTabId === 'number'
    ? observedState.browserTabId
    : allowNativeRead
      ? browserTabIdForHandle(webContents) ?? webContents.id
      : webContents.id
  const browserWindowId = typeof observedState?.browserWindowId === 'number'
    ? observedState.browserWindowId
    : readNativeNumber(allowNativeRead, () => typed.browserWindowId, -1)
  const openerTabId = typeof observedState?.openerTabId === 'number'
    ? observedState.openerTabId
    : readNativeNumber(allowNativeRead, () => typed.openerTabId, -1)
  const pinned = typeof observedState?.pinned === 'boolean'
    ? observedState.pinned
    : readNativeBoolean(allowNativeRead, () => typed.pinned, fallbackPinned)
  const highlighted = typeof observedState?.highlighted === 'boolean'
    ? observedState.highlighted
    : readNativeBoolean(allowNativeRead, () => typed.highlighted, active)
  const groupId = typeof observedState?.groupId === 'number'
    ? observedState.groupId
    : readNativeNumber(allowNativeRead, () => typed.groupId, -1)
  const frozen = typeof observedState?.frozen === 'boolean'
    ? observedState.frozen
    : readNativeBoolean(allowNativeRead, () => typed.frozen, false)
  const materialized = typeof observedState?.materialized === 'boolean'
    ? observedState.materialized
    : readNativeBoolean(allowNativeRead, () => typed.materialized, true)
  const discarded = typeof observedState?.discarded === 'boolean'
    ? observedState.discarded
    : readNativeBoolean(allowNativeRead, () => typed.discarded, false)
  const needsAttention = typeof observedState?.needsAttention === 'boolean'
    ? observedState.needsAttention
    : readNativeBoolean(allowNativeRead, () => typed.needsAttention, false)
  const autoDiscardable = typeof observedState?.autoDiscardable === 'boolean'
    ? observedState.autoDiscardable
    : readNativeBoolean(allowNativeRead, () => typed.autoDiscardable, true)
  const audible = typeof observedState?.audible === 'boolean'
    ? observedState.audible
    : readNativeBoolean(allowNativeRead, () => typed.audible, false)
  const muted = typeof observedState?.muted === 'boolean'
    ? observedState.muted
    : readNativeBoolean(allowNativeRead, () => typed.muted, false)
  const mediaCapture = normalizeBrowserTabMediaCaptureState(
    observedState?.mediaCapture ?? readNativeValue(allowNativeRead, () => typed.mediaCapture),
  )
  const topEdgeColor = observedState?.topEdgeColor !== undefined
    ? observedState.topEdgeColor
    : readNativeString(allowNativeRead, () => typed.topEdgeColor, '') || null
  const metadata = observedState?.metadata ?? readNativeValue(allowNativeRead, () => typed.metadata)
  const rawUrl = observedState?.url ?? readNativeString(allowNativeRead, () => webContents.url)
  const titleOverride = tabTitleOverrideFromMetadata(metadata)
  const displayMetadataTitle = displayMetadata?.displayTitle?.trim() || null
  const ownedTitle = tabOwnedTitleFromMetadata(rawUrl, metadata)
  const terminalTitle = displayMetadata?.displayTitleSource === 'terminal-osc' ? displayMetadataTitle : null
  const displayTitle = titleOverride ?? terminalTitle ?? ownedTitle ?? displayMetadataTitle
  const displayTitleSource: BrowserTabDisplayTitleSource | null = titleOverride
    ? 'user'
    : terminalTitle ? 'terminal-osc' : ownedTitle ? 'chat' : displayMetadata?.displayTitleSource ?? null
  const rawTitle = observedState?.title ?? readNativeString(allowNativeRead, () => webContents.title)
  const loading = observedState?.loading ?? readNativeBoolean(
    allowNativeRead,
    () => webContents.loading,
    false,
  )
  const loadProgress = typeof observedState?.loadProgress === 'number'
    ? Number(observedState.loadProgress)
    : readNativeNumber(allowNativeRead, () => typed.loadProgress, loading ? 0.1 : 1)
  const favicons = getWebContentsFavicons(
    webContents,
    observedState,
    rawUrl,
    displayMetadata?.faviconStatus,
    displayMetadata?.faviconBadgeColor,
    displayMetadata?.faviconOverride,
    displayMetadata?.faviconTheme,
    allowNativeRead,
  )
  for (const favicon of favicons) registerFaviconSourceForWebContents(favicon, webContents)
  warmLoadingPageFavicon(webContents, rawUrl, Boolean(loading && materialized && !discarded))
  return {
    tabId: webContents.id,
    openerTabId,
    webContentsId: webContents.id,
    rendererWebContentsId: webContents.id,
    browserTabId,
    browserOpenerTabId: openerTabId,
    browserWindowId,
    url: toUserFacingInternalPageUrl(rawUrl),
    title: rawTitle,
    ...(displayTitle ? { displayTitle, displayTitleSource } : {}),
    ...(displayMetadata?.faviconStatus ? { faviconStatus: displayMetadata.faviconStatus } : {}),
    ...(displayMetadata?.hoverPreviewText ? { hoverPreviewText: displayMetadata.hoverPreviewText } : {}),
    ...(displayMetadata?.diffStats ? { diffStats: displayMetadata.diffStats } : {}),
    navigationHistory: !allowNativeRead
      ? undefined
      : options.suppliedNavigationHistory
        ? options.suppliedNavigationHistory.snapshot
        : navigationHistorySnapshotForWebContents(webContents),
    active,
    pinned,
    highlighted,
    groupId,
    frozen,
    discarded,
    needsAttention,
    autoDiscardable,
    audible,
    muted,
    mediaCapture,
    materialized,
    loading: Boolean(loading),
    loadProgress,
    canGoBack: Boolean(observedState?.canGoBack ?? readNativeBoolean(
      allowNativeRead,
      () => webContents.canGoBack,
      false,
    )),
    canGoForward: Boolean(observedState?.canGoForward ?? readNativeBoolean(
      allowNativeRead,
      () => webContents.canGoForward,
      false,
    )),
    devToolsOpened: Boolean(observedState?.devToolsOpened ?? readNativeBoolean(
      allowNativeRead,
      () => typed.devToolsOpened,
      false,
    )),
    favicons,
    topEdgeColor,
    metadata,
  }
}

export function tabFromNativeSnapshotState(
  observedState: WebContentsObservedState & { id: number },
  activeTabId: number | null,
  fallbackPinned: boolean,
  displayMetadata?: BrowserTabDisplayMetadata,
): BrowserTab {
  const tabId = observedState.id
  const active = tabId === activeTabId
  const browserTabId = typeof observedState.browserTabId === 'number'
    ? observedState.browserTabId
    : tabId
  const openerTabId = typeof observedState.openerTabId === 'number'
    ? observedState.openerTabId
    : -1
  const browserWindowId = typeof observedState.browserWindowId === 'number'
    ? observedState.browserWindowId
    : -1
  const pinned = typeof observedState.pinned === 'boolean'
    ? observedState.pinned
    : fallbackPinned
  const highlighted = typeof observedState.highlighted === 'boolean'
    ? observedState.highlighted
    : active
  const groupId = typeof observedState.groupId === 'number' ? observedState.groupId : -1
  const frozen = observedState.frozen ?? false
  const materialized = observedState.materialized !== false
  const discarded = observedState.discarded ?? !materialized
  const needsAttention = observedState.needsAttention ?? false
  const autoDiscardable = observedState.autoDiscardable ?? true
  const audible = observedState.audible ?? false
  const muted = observedState.muted ?? false
  const mediaCapture = normalizeBrowserTabMediaCaptureState(observedState.mediaCapture)
  const metadata = observedState.metadata
  const rawUrl = observedState.url ?? ''
  const titleOverride = tabTitleOverrideFromMetadata(metadata)
  const displayMetadataTitle = displayMetadata?.displayTitle?.trim() || null
  const ownedTitle = tabOwnedTitleFromMetadata(rawUrl, metadata)
  const terminalTitle = displayMetadata?.displayTitleSource === 'terminal-osc' ? displayMetadataTitle : null
  const displayTitle = titleOverride ?? terminalTitle ?? ownedTitle ?? displayMetadataTitle
  const displayTitleSource: BrowserTabDisplayTitleSource | null = titleOverride
    ? 'user'
    : terminalTitle ? 'terminal-osc' : ownedTitle ? 'chat' : displayMetadata?.displayTitleSource ?? null
  const rawTitle = observedState.title ?? ''
  const loading = observedState.loading ?? false
  const loadProgress = typeof observedState.loadProgress === 'number'
    ? Number(observedState.loadProgress)
    : loading
      ? 0.1
      : 1
  const favicons = getBrowserTabFaviconsForUrl(
    rawUrl,
    observedState.favicons,
    observedState.favicon,
    displayMetadata?.faviconStatus,
    displayMetadata?.faviconBadgeColor,
    displayMetadata?.faviconOverride,
    displayMetadata?.faviconTheme,
  )
  const extensionId = favicons.length === 0 ? extensionIdFromChromeExtensionUrl(rawUrl) : undefined
  const extensionIconUrl = extensionId
    ? window.__browserShellExtensionActionIconUrls?.get(extensionId)
    : undefined

  return {
    tabId,
    openerTabId,
    webContentsId: tabId,
    rendererWebContentsId: null,
    browserTabId,
    browserOpenerTabId: openerTabId,
    browserWindowId,
    url: toUserFacingInternalPageUrl(rawUrl),
    title: rawTitle,
    ...(displayTitle ? { displayTitle, displayTitleSource } : {}),
    ...(displayMetadata?.faviconStatus ? { faviconStatus: displayMetadata.faviconStatus } : {}),
    ...(displayMetadata?.hoverPreviewText ? { hoverPreviewText: displayMetadata.hoverPreviewText } : {}),
    ...(displayMetadata?.diffStats ? { diffStats: displayMetadata.diffStats } : {}),
    navigationHistory: undefined,
    active,
    pinned,
    highlighted,
    groupId,
    frozen,
    discarded,
    needsAttention,
    autoDiscardable,
    audible,
    muted,
    mediaCapture,
    materialized,
    loading: Boolean(loading),
    loadProgress,
    canGoBack: Boolean(observedState.canGoBack),
    canGoForward: Boolean(observedState.canGoForward),
    devToolsOpened: Boolean(observedState.devToolsOpened),
    favicons: favicons.length > 0 ? favicons : extensionIconUrl ? [extensionIconUrl] : [],
    topEdgeColor: observedState.topEdgeColor,
    metadata,
  }
}
