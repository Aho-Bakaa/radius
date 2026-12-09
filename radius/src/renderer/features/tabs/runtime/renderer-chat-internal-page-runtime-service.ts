import type { BrowserShellChatHostState } from '@renderer/features/chat/host/browser-shell-chat-host-state'
import type { NativeBrowserShellTabsSource } from '@renderer/features/native-shell/native-browser-shell-tabs-source'
import {
  internalPageProfilePayload,
} from '@renderer/features/profiles/renderer-internal-page-profile-service'
import {
  type RendererProfilesSnapshot,
} from '@renderer/features/profiles/state/renderer-profiles-store'
import {
  resolveAppearanceSnapshotForMode,
} from '@renderer/shared/appearance/renderer-appearance-store'
import type { BrowserShellPermissionMode } from '@shared/chat/contracts'
import type { AppearanceSnapshot } from '@shared/appearance/contracts'
import type { PiCodexIntelligenceLevel } from '@shared/pi/codex-runtime-settings'
import {
  type ChatCommandBridgeDeps,
} from '../hooks/chat-command-bridge'
import {
  type RendererChatInternalPageBridgeService,
} from './renderer-chat-internal-page-bridge-service'

type ChatInternalPageSource = Pick<NativeBrowserShellTabsSource, 'getSnapshot' | 'subscribe'>

type ChatInternalPageStaticDeps = Pick<
  ChatCommandBridgeDeps,
  | 'beginConversationTurn'
  | 'clearPendingSeedForBrowserTab'
  | 'getBrowserTabExtras'
  | 'markConversationMessageActivity'
  | 'openChatInCurrentTab'
  | 'openChatLink'
  | 'openChatSplit'
  | 'resolveChatContext'
  | 'selectConversationForTab'
  | 'setConversationFaviconStatus'
  | 'setConversationHoverPreviewText'
  | 'setPopoverPreviewTabId'
  | 'setRuntimeSelection'
  | 'updateConversationLabel'
  | 'updateConversationInputState'
>

interface RendererChatInternalPageStateSource<T> {
  getSnapshot: () => T
  subscribe: (listener: () => void) => () => void
}

export interface RendererChatInternalPageRuntimeBinding {
  source: ChatInternalPageSource
  focusContentViewGuestForTab: (tabId: number) => boolean
  setDefaultChatEffort: (effort: PiCodexIntelligenceLevel) => Promise<unknown>
  setDefaultChatPermissions: (permissionMode: BrowserShellPermissionMode) => Promise<unknown>
}

export interface RendererChatInternalPageRuntimeDependencies {
  appearance: RendererChatInternalPageStateSource<AppearanceSnapshot>
  available: () => boolean
  bridge: Pick<RendererChatInternalPageBridgeService, 'release' | 'update'>
  chatState: RendererChatInternalPageStateSource<BrowserShellChatHostState>
  profiles: RendererChatInternalPageStateSource<RendererProfilesSnapshot>
  staticDeps: ChatInternalPageStaticDeps
}

/**
 * Window-lifetime transport host for Chromium-backed chat pages.
 *
 * It projects the latest authoritative tab snapshot and renderer service
 * stores into each page bridge. React no longer owns bridge installation,
 * appearance-ready listeners, or chat-state refresh timing.
 */
export class RendererChatInternalPageRuntimeService {
  private owner: object | null = null
  private binding: RendererChatInternalPageRuntimeBinding | null = null
  private releases: Array<() => void> = []

  constructor(
    private readonly dependencies: RendererChatInternalPageRuntimeDependencies,
  ) {}

  bind(owner: object, binding: RendererChatInternalPageRuntimeBinding): void {
    if (!this.dependencies.available()) {
      if (this.owner) this.stop()
      return
    }
    if (this.owner !== owner || this.binding?.source !== binding.source) {
      this.stop()
      this.owner = owner
      this.binding = binding
      this.releases = [
        binding.source.subscribe(this.refresh),
        this.dependencies.appearance.subscribe(this.refresh),
        this.dependencies.chatState.subscribe(this.refresh),
        this.dependencies.profiles.subscribe(this.refresh),
      ]
    } else {
      this.binding = binding
    }
    this.refresh()
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.stop()
    return true
  }

  private readonly refresh = (): void => {
    const owner = this.owner
    const binding = this.binding
    if (!owner || !binding) return
    const snapshot = binding.source.getSnapshot()
    const activeTab = snapshot.activeTabId === null
      ? snapshot.tabs.find((tab) => tab.active) ?? null
      : snapshot.tabs.find((tab) => tab.tabId === snapshot.activeTabId) ?? null
    const activeWebContents = activeTab
      ? snapshot.getWebContentsById(activeTab.tabId)
      : null
    const currentProfile = this.dependencies.profiles.getSnapshot().currentProfile
    const chatState = this.dependencies.chatState.getSnapshot()
    const appearanceSnapshot = resolveAppearanceSnapshotForMode(
      this.dependencies.appearance.getSnapshot(),
      currentProfile?.offTheRecord === true ? 'private' : 'standard',
    )

    this.dependencies.bridge.update(owner, {
      activeTab,
      activeWebContents,
      tabs: snapshot.tabs,
      getWebContentsById: snapshot.getWebContentsById,
      deps: {
        ...this.dependencies.staticDeps,
        activeBrowserViewContext: chatState.activeBrowserViewContext,
        appearanceSnapshot,
        browserTabs: chatState.browserTabs,
        conversationFaviconStatusById: chatState.conversationFaviconStatusById,
        currentProfileId: currentProfile?.id ?? null,
        focusContentViewGuestForTab: binding.focusContentViewGuestForTab,
        getWebContentsById: snapshot.getWebContentsById,
        pendingSeedByBrowserTabId: chatState.pendingSeedByBrowserTabId,
        pendingSeedHtmlContentByBrowserTabId: chatState.pendingSeedHtmlContentByBrowserTabId,
        pendingSeedImageAttachmentsByBrowserTabId: chatState.pendingSeedImageAttachmentsByBrowserTabId,
        pendingSeedMentionContextsByBrowserTabId: chatState.pendingSeedMentionContextsByBrowserTabId,
        profilePayload: internalPageProfilePayload(currentProfile),
        setDefaultChatEffort: binding.setDefaultChatEffort,
        setDefaultChatPermissions: binding.setDefaultChatPermissions,
      },
      runtimeSelectionRevision: chatState.runtimeSelectionRevision,
    })
  }

  private stop(): void {
    const owner = this.owner
    // Fence refresh before cleanup: releasing a bridge can synchronously
    // publish store changes or complete an already-dispatched notification.
    this.owner = null
    this.binding = null
    for (const release of this.releases.splice(0)) release()
    if (owner) this.dependencies.bridge.release(owner)
  }
}
