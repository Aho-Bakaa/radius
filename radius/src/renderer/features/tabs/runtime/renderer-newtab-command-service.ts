import type { BrowserShellPermissionMode } from '@shared/chat/contracts'
import { NEWTAB_START_CHAT_RESULT_CHANNEL } from '@shared/internal-pages/newtab-commands'
import type { DefaultBrowserStatus } from '@shared/default-browser/contracts'
import {
  WORKOS_AUTH_LOGIN_COMPLETED_EVENT,
  WORKOS_AUTH_LOGIN_COMPLETED_STORAGE_KEY,
} from '@shared/workos-auth/contracts'
import type { PiCodexIntelligenceLevel } from '@shared/pi/codex-runtime-settings'
import {
  createNewtabCommandHandlers,
  type NewtabCommandHandlerState,
} from '../internal-pages/newtab-command-handlers'
import {
  dispatchChatOpenSideChat,
  dispatchNewtabAttachFiles,
  dispatchNewtabAttachProject,
  dispatchNewtabReady,
  dispatchNewtabRemoveProject,
  dispatchNewtabSelectRecentProject,
  dispatchNewtabStartChat,
  dispatchWorktreeFailureAction,
} from '../internal-pages/newtab-events'
import {
  postAuthCompletedToNewtabPage,
  fanOutInternalPageMessage,
  type NewtabHostWebContents,
} from '../internal-pages/newtab-host-bridge'
import {
  archivedProjectsStore,
  recentProjectsStore,
} from '../state/recent-projects-store'
import { setTerminalTabCommandRunning } from '../../terminal/terminal-tab-command-store'
import { setTerminalTabDisplayState } from '../../terminal/terminal-tab-display-store'
import {
  recordBenchmarkDuration,
  recordBenchmarkEvent,
} from '../lib/benchmark-diagnostics'
import type { TabManager, WebContentsHandle } from './tab-manager'

const DEFAULT_BROWSER_STATUS_CACHE_MS = 30_000
const DEFAULT_BROWSER_STATUS_PENDING: DefaultBrowserStatus = {
  isDefault: false,
  canPrompt: false,
}

type RendererNewtabCommandManager = Pick<TabManager, 'list' | 'onTabRemoved'>

interface RendererNewtabCommandEventTarget {
  addEventListener: (type: string, listener: EventListener) => void
  removeEventListener: (type: string, listener: EventListener) => void
}

interface RendererNewtabCommandStorage {
  getItem: (key: string) => string | null
  removeItem: (key: string) => void
}

export interface RendererNewtabCommandBinding {
  authCompletionEnabled: boolean
  manager: RendererNewtabCommandManager
  onCloseBrowserTab: (tabId: number) => void
  onOpenUrl: (
    webContents: WebContentsHandle,
    url: string,
    options?: { fullscreen?: boolean },
  ) => void
  onOpenUrlInSplit: (url: string, anchorTabId: number) => void
  onOpenUrlInTab: (url: string) => void
  onSetDefaultChatEffort: (effort: PiCodexIntelligenceLevel) => Promise<unknown> | unknown
  onSetDefaultChatPermissions: (
    permissionMode: BrowserShellPermissionMode,
  ) => Promise<unknown> | unknown
  onTerminalFocusChanged: (tabId: number, focused: boolean) => void
  logSelectionDebug?: (event: string, detail?: Record<string, unknown>) => void
}

interface RendererNewtabCommandServiceDependencies {
  eventTarget?: () => RendererNewtabCommandEventTarget | null
  getDefaultBrowserStatus?: () => Promise<DefaultBrowserStatus>
  now?: () => number
  sessionStorage?: () => RendererNewtabCommandStorage | null
  setDefaultBrowser?: () => Promise<DefaultBrowserStatus>
}

function defaultEventTarget(): RendererNewtabCommandEventTarget | null {
  return typeof window === 'undefined' ? null : window
}

function defaultSessionStorage(): RendererNewtabCommandStorage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

function defaultGetDefaultBrowserStatus(): Promise<DefaultBrowserStatus> {
  if (typeof window === 'undefined') return Promise.resolve(DEFAULT_BROWSER_STATUS_PENDING)
  return window.browserShell?.getDefaultBrowserStatus?.() ?? Promise.resolve(DEFAULT_BROWSER_STATUS_PENDING)
}

function defaultSetDefaultBrowser(): Promise<DefaultBrowserStatus> {
  if (typeof window === 'undefined') return Promise.resolve(DEFAULT_BROWSER_STATUS_PENDING)
  return window.browserShell.setDefaultBrowser()
}

function createCommandState(): NewtabCommandHandlerState {
  return {
    lastInternalPageMessage: null,
    handledCommandUrls: new Set(),
    handledDefaultBrowserRequestIds: new Set(),
  }
}

/**
 * Window-lifetime owner of Radius internal-page commands.
 *
 * The service owns command deduplication, default-browser caching, ready-page
 * identity, and delayed WorkOS completion delivery. Electron-backed tab state
 * remains with TabManager/TabWorkspaceModel; callers provide only semantic
 * operations that still depend on the renderer tab runtime.
 */
export class RendererNewtabCommandService {
  private owner: object | null = null
  private binding: RendererNewtabCommandBinding | null = null
  private generation = 0
  private commandState = createCommandState()
  private readonly readyTabIds = new Set<number>()
  private defaultBrowserStatusCache: {
    expiresAtMs: number
    promise: Promise<DefaultBrowserStatus> | null
    value: DefaultBrowserStatus | null
  } = {
    expiresAtMs: 0,
    promise: null,
    value: null,
  }
  private eventTarget: RendererNewtabCommandEventTarget | null = null
  private authCompletedListener: EventListener | null = null
  private unsubscribeTabRemoved: (() => void) | null = null
  private readonly getEventTarget: () => RendererNewtabCommandEventTarget | null
  private readonly getStorage: () => RendererNewtabCommandStorage | null
  private readonly getDefaultBrowserStatus: () => Promise<DefaultBrowserStatus>
  private readonly setDefaultBrowser: () => Promise<DefaultBrowserStatus>
  private readonly now: () => number

  constructor(dependencies: RendererNewtabCommandServiceDependencies = {}) {
    this.getEventTarget = dependencies.eventTarget ?? defaultEventTarget
    this.getStorage = dependencies.sessionStorage ?? defaultSessionStorage
    this.getDefaultBrowserStatus = dependencies.getDefaultBrowserStatus
      ?? defaultGetDefaultBrowserStatus
    this.setDefaultBrowser = dependencies.setDefaultBrowser ?? defaultSetDefaultBrowser
    this.now = dependencies.now ?? (() => globalThis.performance?.now?.() ?? Date.now())
  }

  bind(owner: object, binding: RendererNewtabCommandBinding): void {
    if (this.owner === owner && this.binding?.manager === binding.manager) {
      this.binding = binding
      this.pruneReadyTabs(binding.manager)
      this.syncAuthCompletionListener(owner, this.generation)
      this.consumePendingAuthCompleted(owner, this.generation, 'runtime-update')
      return
    }

    this.clear()
    this.owner = owner
    this.binding = binding
    this.generation += 1
    this.commandState = createCommandState()
    this.defaultBrowserStatusCache = {
      expiresAtMs: 0,
      promise: null,
      value: null,
    }
    const generation = this.generation
    this.unsubscribeTabRemoved = binding.manager.onTabRemoved((webContents) => {
      if (!this.currentBinding(owner, generation)) return
      this.readyTabIds.delete(webContents.id)
      // A destroyed page cannot reliably publish its unmount cleanup.
      setTerminalTabDisplayState(webContents.id, { title: null, cliAppId: null })
    })
    this.syncAuthCompletionListener(owner, generation)
    this.consumePendingAuthCompleted(owner, generation, 'runtime-ready')
    this.cachedDefaultBrowserStatus(owner, generation)
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.clear()
    this.owner = null
    this.binding = null
    this.generation += 1
    this.commandState = createCommandState()
    this.defaultBrowserStatusCache = {
      expiresAtMs: 0,
      promise: null,
      value: null,
    }
    return true
  }

  buildHandlers(owner: object, activeWebContents: WebContentsHandle) {
    const generation = this.generation
    return createNewtabCommandHandlers({
      activeWebContents,
      state: this.commandState,
      onOpenUrl: (url, options) => {
        this.currentBinding(owner, generation)?.onOpenUrl(activeWebContents, url, options)
      },
      onOpenUrlInTab: (url) => {
        this.currentBinding(owner, generation)?.onOpenUrlInTab(url)
      },
      onOpenUrlInSplit: (url) => {
        this.currentBinding(owner, generation)?.onOpenUrlInSplit(url, activeWebContents.id)
      },
      onOpenSideChat: (request) => {
        if (this.currentBinding(owner, generation)) dispatchChatOpenSideChat(request)
      },
      onCloseBrowserTab: ({ browserTabId }) => {
        this.currentBinding(owner, generation)?.onCloseBrowserTab(browserTabId)
      },
      onTerminalFocusChanged: ({ browserTabId, focused }) => {
        this.currentBinding(owner, generation)?.onTerminalFocusChanged(browserTabId, focused)
      },
      onTerminalCommandRunningChanged: ({ browserTabId, running }) => {
        if (!this.currentBinding(owner, generation)) return
        setTerminalTabCommandRunning(browserTabId, running)
      },
      onTerminalDisplayChanged: ({ browserTabId, ...display }) => {
        if (!this.currentBinding(owner, generation)) return
        setTerminalTabDisplayState(browserTabId, display)
      },
      onStartChat: (request) => {
        if (!this.currentBinding(owner, generation)) return
        dispatchNewtabStartChat({
          ...request,
          respond: (result) => {
            if (!this.currentBinding(owner, generation)) return
            fanOutInternalPageMessage(activeWebContents, NEWTAB_START_CHAT_RESULT_CHANNEL, result)
          },
        })
      },
      onAttachFiles: (request) => {
        if (this.currentBinding(owner, generation)) dispatchNewtabAttachFiles(request)
      },
      onAttachProject: (request) => {
        if (this.currentBinding(owner, generation)) dispatchNewtabAttachProject(request)
      },
      onRemoveProject: (request) => {
        if (this.currentBinding(owner, generation)) dispatchNewtabRemoveProject(request)
      },
      onWorktreeFailureAction: (request) => {
        if (this.currentBinding(owner, generation)) dispatchWorktreeFailureAction(request)
      },
      onArchiveRecentProject: ({ path }) => {
        if (this.currentBinding(owner, generation)) recentProjectsStore.remove(path)
      },
      onRestoreArchivedProject: ({ path }) => {
        if (this.currentBinding(owner, generation)) archivedProjectsStore.restore(path)
      },
      onDeleteArchivedProject: ({ path }) => {
        if (this.currentBinding(owner, generation)) archivedProjectsStore.deleteArchived(path)
      },
      onSelectRecentProject: (request) => {
        if (this.currentBinding(owner, generation)) dispatchNewtabSelectRecentProject(request)
      },
      onDefaultBrowserStatusRequest: () => (
        this.cachedDefaultBrowserStatus(owner, generation)
      ),
      onSetDefaultBrowser: () => this.setDefaultBrowserAndRefresh(owner, generation),
      onSetDefaultChatEffort: (effort) => (
        this.currentBinding(owner, generation)?.onSetDefaultChatEffort(effort)
      ),
      onSetDefaultChatPermissions: (permissionMode) => (
        this.currentBinding(owner, generation)?.onSetDefaultChatPermissions(permissionMode)
      ),
      onReady: ({ browserTabId }) => {
        const binding = this.currentBinding(owner, generation)
        if (!binding || !binding.manager.list().some((handle) => handle.id === browserTabId)) return
        this.readyTabIds.add(browserTabId)
        dispatchNewtabReady({ browserTabId })
        this.consumePendingAuthCompleted(owner, generation, 'newtab-ready')
      },
    })
  }

  /** Last host-owned status, for a new document's first paint. */
  getCachedDefaultBrowserPresentation(): DefaultBrowserStatus | null {
    return this.defaultBrowserStatusCache.value
  }

  private cachedDefaultBrowserStatus(
    owner: object,
    generation: number,
  ): Promise<DefaultBrowserStatus> | DefaultBrowserStatus {
    if (!this.currentBinding(owner, generation)) return DEFAULT_BROWSER_STATUS_PENDING
    const nowMs = this.now()
    const cache = this.defaultBrowserStatusCache
    if (cache.value && cache.expiresAtMs > nowMs) {
      recordBenchmarkEvent('newtabCommand.defaultBrowserStatus.cacheHit', {
        expiresInMs: Math.round(cache.expiresAtMs - nowMs),
      })
      return cache.value
    }
    if (cache.promise) {
      recordBenchmarkEvent('newtabCommand.defaultBrowserStatus.inflightHit')
      return cache.value ?? DEFAULT_BROWSER_STATUS_PENDING
    }

    const refreshStartedAtMs = this.now()
    const promise = this.getDefaultBrowserStatus()
      .then((status) => {
        if (this.currentBinding(owner, generation)) {
          this.defaultBrowserStatusCache.value = status
          this.defaultBrowserStatusCache.expiresAtMs = this.now() + DEFAULT_BROWSER_STATUS_CACHE_MS
        }
        recordBenchmarkDuration(
          'newtabCommand.defaultBrowserStatus.backgroundRefresh',
          refreshStartedAtMs,
          { canPrompt: status.canPrompt, isDefault: status.isDefault },
        )
        return status
      })
      .catch((error: unknown) => {
        recordBenchmarkDuration(
          'newtabCommand.defaultBrowserStatus.backgroundFailed',
          refreshStartedAtMs,
          { error: error instanceof Error ? error.message : String(error) },
        )
        return cache.value ?? DEFAULT_BROWSER_STATUS_PENDING
      })
      .finally(() => {
        if (this.currentBinding(owner, generation)) {
          this.defaultBrowserStatusCache.promise = null
        }
      })
    cache.promise = promise
    if (cache.value) {
      recordBenchmarkEvent('newtabCommand.defaultBrowserStatus.staleHit')
      return cache.value
    }
    recordBenchmarkEvent('newtabCommand.defaultBrowserStatus.pendingFallback')
    return DEFAULT_BROWSER_STATUS_PENDING
  }

  private async setDefaultBrowserAndRefresh(
    owner: object,
    generation: number,
  ): Promise<DefaultBrowserStatus> {
    if (!this.currentBinding(owner, generation)) return DEFAULT_BROWSER_STATUS_PENDING
    const status = await this.setDefaultBrowser()
    if (this.currentBinding(owner, generation)) {
      this.defaultBrowserStatusCache.value = status
      this.defaultBrowserStatusCache.expiresAtMs = this.now() + DEFAULT_BROWSER_STATUS_CACHE_MS
      this.defaultBrowserStatusCache.promise = null
    }
    return status
  }

  private consumePendingAuthCompleted(
    owner: object,
    generation: number,
    reason: string,
  ): boolean {
    const binding = this.currentBinding(owner, generation)
    if (!binding?.authCompletionEnabled) return false
    const storage = this.getStorage()
    let pending = false
    try {
      pending = storage?.getItem(WORKOS_AUTH_LOGIN_COMPLETED_STORAGE_KEY) === '1'
    } catch {
      pending = false
    }
    if (!pending) return false

    this.pruneReadyTabs(binding.manager)
    const handles = binding.manager.list().filter((handle) => this.readyTabIds.has(handle.id))
    if (handles.length === 0) return false
    for (const handle of handles) {
      postAuthCompletedToNewtabPage(handle as NewtabHostWebContents)
    }
    try {
      storage?.removeItem(WORKOS_AUTH_LOGIN_COMPLETED_STORAGE_KEY)
    } catch {
      // Safe to ignore; the in-memory event has already been delivered.
    }
    binding.logSelectionDebug?.('workos-auth.login-completed-nux-delivered', {
      reason,
      tabIds: handles.map((handle) => handle.id),
    })
    return true
  }

  private syncAuthCompletionListener(owner: object, generation: number): void {
    const binding = this.currentBinding(owner, generation)
    if (!binding?.authCompletionEnabled) {
      this.removeAuthCompletionListener()
      return
    }
    if (this.authCompletedListener) return
    const eventTarget = this.getEventTarget()
    if (!eventTarget) return
    const listener: EventListener = () => {
      this.consumePendingAuthCompleted(owner, generation, 'auth-event')
    }
    eventTarget.addEventListener(WORKOS_AUTH_LOGIN_COMPLETED_EVENT, listener)
    this.eventTarget = eventTarget
    this.authCompletedListener = listener
  }

  private pruneReadyTabs(manager: RendererNewtabCommandManager): void {
    const liveIds = new Set(manager.list().map((handle) => handle.id))
    for (const tabId of this.readyTabIds) {
      if (!liveIds.has(tabId)) this.readyTabIds.delete(tabId)
    }
  }

  private currentBinding(
    owner: object,
    generation: number,
  ): RendererNewtabCommandBinding | null {
    return this.owner === owner && this.generation === generation ? this.binding : null
  }

  private removeAuthCompletionListener(): void {
    if (this.eventTarget && this.authCompletedListener) {
      this.eventTarget.removeEventListener(
        WORKOS_AUTH_LOGIN_COMPLETED_EVENT,
        this.authCompletedListener,
      )
    }
    this.eventTarget = null
    this.authCompletedListener = null
  }

  private clear(): void {
    this.removeAuthCompletionListener()
    this.unsubscribeTabRemoved?.()
    this.unsubscribeTabRemoved = null
    this.readyTabIds.clear()
  }
}

export const rendererNewtabCommandService = new RendererNewtabCommandService()
