import { rendererTabContentRuntimeService } from '@renderer/features/tabs/runtime/renderer-tab-content-runtime-service'
import { getMainWindowClient, isMainOwnedWindow } from '@renderer/browser-runtime/window-session'
import type { BrowserWindowCloseBatchResult } from '@shared/browser-runtime/window-session'
import { agentTabsOwnershipStore } from '@renderer/features/tabs/agent-tabs/agent-tabs-ownership-store'
import { controlAgentTab } from '@renderer/features/tabs/agent-tabs/agent-tab-user-control'
import { rendererOmniboxFocusedSessionService } from '@renderer/features/navigation/services/renderer-omnibox-focused-session-service'
import { captureSplitPlaceholderCancellation } from '@renderer/features/tabs/runtime/renderer-split-placeholder'
import { nativeWindowListsTab } from '@renderer/features/tabs/runtime/tab-close-diagnostics'
import {
  getWindowRendererOmniboxWindowController,
  type RendererOmniboxWindowController,
} from '@renderer/features/navigation/services/renderer-omnibox-window-controller'
import type { OmniboxCapableWebContents } from '@renderer/features/navigation/services/renderer-omnibox-chromium-session-service'
import { rendererProfilesStore } from '@renderer/features/profiles/state/renderer-profiles-store'
import { projectProfileSpaces } from '@shared/profiles/space-projection'
import {
  createWindowTabHoverCardPresentationHost,
  TabHoverCardPresenter,
} from '@renderer/features/tabs/runtime/tab-hover-card-presenter'
import {
  rendererChatShellService,
  type RendererChatShellSnapshot,
} from '@renderer/features/chat/host/renderer-chat-shell-service'
import {
  rendererBookmarkToolbarService,
  type RendererBookmarkToolbarRegistry,
} from '@renderer/features/bookmarks/services/renderer-bookmark-toolbar-service'
import {
  rendererBookmarkBarService,
  type RendererBookmarkBarService,
} from '@renderer/features/bookmarks/services/renderer-bookmark-bar-service'
import {
  rendererSiteToolbarService,
  type RendererSiteToolbarTarget,
  type RendererSiteToolbarService,
} from '@renderer/features/navigation/services/renderer-site-toolbar-service'
import {
  rendererPermissionPromptToolbarService,
  type RendererPermissionPromptToolbarService,
} from '@renderer/features/permissions/renderer-permission-prompt-toolbar-service'
import {
  rendererPermissionPromptService,
  type RendererPermissionPromptService,
} from '@renderer/features/permissions/renderer-permission-prompt-service'
import {
  rendererChooserDialogService,
  type RendererChooserDialogService,
} from '@renderer/features/permissions/renderer-chooser-dialog-service'
import {
  rendererExtensionActionToolbarService,
  type RendererExtensionActionToolbarRegistry,
  type RendererExtensionActionToolbarSnapshot,
  type RendererExtensionActionToolbarTarget,
} from '@renderer/features/browser-extensions/services/renderer-extension-action-toolbar-service'
import {
  rendererTerminalToolbarService,
  type RendererTerminalToolbarRegistry,
  type RendererTerminalToolbarTarget,
} from '@renderer/features/terminal/renderer-terminal-toolbar-service'
import {
  rendererProjectGitDiffToolbarService,
  type RendererProjectGitDiffToolbarRegistry,
  type RendererProjectGitDiffToolbarTarget,
} from '@renderer/features/project-git/diff/services/renderer-project-git-diff-toolbar-service'
import {
  rendererFindInPageService,
  type RendererFindInPageTarget,
} from '@renderer/features/find-in-page/renderer-find-in-page-service'
import {
  rendererDownloadsPresentationService,
  type RendererDownloadsPresentationService,
} from '@renderer/features/downloads/renderer-downloads-presentation-service'
import {
  rendererUpdatesPresentationService,
  type RendererUpdatesPresentationService,
} from '@renderer/features/updates/renderer-updates-presentation-service'
import {
  rendererPasswordSavePromptService,
  type RendererPasswordSavePromptService,
} from '@renderer/features/passwords/renderer-password-save-prompt-service'
import {
  rendererPwaToolbarService,
  type RendererPwaToolbarRegistry,
  type RendererPwaToolbarTarget,
} from '@renderer/features/pwa/renderer-pwa-toolbar-service'
import type { TabFinderTargetState } from '@renderer/features/tabs/lib/tab-finder-target'
import { isProjectFolderTabGroup } from '@renderer/features/tabs/groups/tab-groups'
import { generateFolderName } from '@shared/tabs/folder-names'
import type { SidebarSectionId } from '@renderer/features/tabs/lib/sidebar-sections'
import { rendererProjectTabBindingService } from '@renderer/features/tabs/runtime/project-tab-binding-service'
import { RendererTabSplitMenuService } from '@renderer/features/tabs/runtime/renderer-tab-split-menu-service'
import {
  rendererProjectCommandService,
  type RendererProjectCommandPort,
} from '@renderer/features/tabs/runtime/renderer-project-command-service'
import { projectToWorkspaceTabDescriptor } from '@renderer/features/tabs/lib/workspace-tab-descriptor'
import {
  clampSidebarWidth,
  getMinimumSidebarWidth,
  readPersistedSidebarWidth,
} from '@renderer/features/tabs/lib/sidebar-width'
import {
  rendererAppearanceStore,
  resolveAppearanceSnapshotForMode,
} from '@renderer/shared/appearance/renderer-appearance-store'
import {
  ensureFaviconDataUri,
  getCachedFaviconDataUri,
  subscribeFaviconCache,
} from '@renderer/shared/lib/favicon-cache'
import type { AppearanceSnapshot } from '@shared/appearance/contracts'
import { chatTextColor } from '@shared/appearance/chat-text'
import type {
  NativeBrowserShellIntent,
  NativeBrowserShellExtensionAction,
  NativeBrowserShellState,
} from '@shared/native-shell/contracts'
import type { BrowserShellProfileRecord } from '@shared/profiles/contracts'
import { resolveProfileColor } from '@shared/profiles/palette'
import { CHROME_DOWNLOADS_URL } from '@shared/internal-pages/urls'
import { getWindowRendererContentFullscreenController } from '@renderer/features/contentview/runtime/renderer-content-fullscreen-controller'
import { rendererTabPreviewStore } from './renderer-tab-preview-store'
import {
  rendererSidebarPresentationStore,
  type RendererSidebarPresentationSnapshot,
} from './renderer-sidebar-presentation-store'
import {
  dispatchNativeBrowserShellIntent,
  type NativeBrowserShellCommandActions,
  type NativeBrowserShellIntentDispatchOutcome,
  type NativeBrowserShellIntentEffects,
} from './native-browser-shell-intents'
import {
  createWindowNativeBrowserShellContextMenuHost,
  NativeBrowserShellContextMenuService,
} from './native-browser-shell-context-menu-service'
import {
  createWindowNativeBrowserShellProfileMenuHost,
  NativeBrowserShellProfileMenuService,
} from './native-browser-shell-profile-menu-service'
import {
  NativeBrowserShellHoverCardService,
} from './native-browser-shell-hover-card-service'
import {
  createWindowNativeBrowserShellProjectHost,
  NativeBrowserShellProjectService,
} from './native-browser-shell-project-service'
import {
  createWindowNativeBrowserShellSplitMenuHost,
  NativeBrowserShellSplitMenuService,
} from './native-browser-shell-split-menu-service'
import {
  nativeBrowserShellClearableTabIds,
  selectNativeBrowserShellState,
} from './native-browser-shell-state'
import { NativeBrowserShellTabSearchService } from './native-browser-shell-tab-search-service'
import { NativeBrowserShellTabTearOutService } from './native-browser-shell-tab-tear-out-service'
import {
  getRendererNativeBrowserShellId,
  getWindowNativeBrowserShellSessionController,
  type NativeBrowserShellSessionBinding,
  type NativeBrowserShellSessionController,
} from './native-browser-shell-session'
import {
  nativeSinglePaneLayoutStore,
  type NativeSinglePaneLayoutStoreInput,
} from './native-single-pane-layout-store'
import {
  nativeSplitPaneToolbarStore,
  nativePaneToolbarTargetWebContentsId,
  nativeSplitPaneToolbarTargets,
  type NativeSplitPaneTrailingOccupancy,
  type NativeSplitPaneToolbarInput,
} from './native-split-pane-toolbar-store'
import { nativeSplitResizeSessionService } from './native-split-resize-session-service'
import {
  rendererNativePaneSurfaceService,
  type RendererNativePaneSurfaceService,
} from './renderer-native-pane-surface-service'
import {
  rendererNativeWebContentsKeybindingService,
  type RendererNativeWebContentsKeybindingService,
} from '@renderer/lib/shortcuts/renderer-native-web-contents-keybinding-service'
import type {
  NativeBrowserShellTabsSource,
  NativeBrowserShellTabsSourceSnapshot,
} from './native-browser-shell-tabs-source'

const SIDEBAR_SECTION_COLLAPSE_STORAGE_KEY = 'browser-shell:sidebar-sections:collapsed:v1'

function readCollapsedSidebarSectionIds(): ReadonlySet<SidebarSectionId> {
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(SIDEBAR_SECTION_COLLAPSE_STORAGE_KEY) ?? '[]',
    ) as unknown
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((value): value is SidebarSectionId =>
      value === 'pinned-tabs' ||
      value === 'pinned-tab-groups' ||
      value === 'normal-tabs' ||
      (typeof value === 'string' && value.startsWith('project:')),
    ))
  } catch {
    return new Set()
  }
}

export type NativeBrowserShellApplicationActions =
  NativeBrowserShellTabsSourceSnapshot & RendererProjectCommandPort & {
  getFinderTargetState: () => TabFinderTargetState
  handleClearTabs: NativeBrowserShellIntentEffects['clearTabs']
  projectsById: RendererChatShellSnapshot['projectsById']
}

export interface NativeBrowserShellApplicationBinding {
  nativeSplitControlEnabled: boolean
  onUnavailable: (reason: string) => void
  tabsSource: NativeBrowserShellTabsSource
}

interface NativeBrowserShellApplicationRuntimeBinding
  extends NativeBrowserShellApplicationBinding {
  actions: NativeBrowserShellApplicationActions
  state: NativeBrowserShellState
}

export interface NativeBrowserShellApplicationServices {
  contextMenu: Pick<NativeBrowserShellContextMenuService, 'openGroup' | 'openTab' | 'openSection'>
  hoverCard: Pick<
    NativeBrowserShellHoverCardService,
    'dispose' | 'hide' | 'hover' | 'leave' | 'start'
  >
  profileMenu: Pick<NativeBrowserShellProfileMenuService, 'open'>
  project: Pick<NativeBrowserShellProjectService, 'addProject' | 'createWorktreeInSection'>
  splitCommands: Pick<RendererTabSplitMenuService, 'apply'>
  splitMenu: Pick<NativeBrowserShellSplitMenuService, 'dispose' | 'open'>
  tabSearch: Pick<NativeBrowserShellTabSearchService, 'dispose' | 'open'>
}

export type NativeBrowserShellApplicationServicesFactory = (
  getBinding: () => NativeBrowserShellApplicationRuntimeBinding,
  holdSidebarPublishing: () => () => void,
) => NativeBrowserShellApplicationServices

export type NativeBrowserShellSessionOwner = Pick<
  NativeBrowserShellSessionController,
  'stop' | 'update' | 'flush'
>

export interface NativeBrowserShellApplicationEnvironment {
  appearance: {
    getSnapshot: () => AppearanceSnapshot
    subscribe: (listener: () => void) => () => void
  }
  paneSurfaces: Pick<RendererNativePaneSurfaceService, 'getPresentation' | 'subscribe'>
  nativeWebContentsKeybindings?: Pick<
    RendererNativeWebContentsKeybindingService,
    'release' | 'updateTargets'
  >
  bookmarks: Pick<
    RendererBookmarkToolbarRegistry,
    | 'getSnapshot'
    | 'getSnapshotForTab'
    | 'openPopover'
    | 'release'
    | 'subscribe'
    | 'updateTargets'
  >
  bookmarkBar: Pick<
    RendererBookmarkBarService,
    | 'bookmarkUrl'
    | 'execute'
    | 'getSnapshot'
    | 'release'
    | 'subscribe'
    | 'updateTargets'
  >
  permissions: Pick<
    RendererPermissionPromptToolbarService,
    'getPrompt' | 'getSnapshot' | 'openPopover' | 'releaseTarget' | 'subscribe' | 'updateTarget'
  >
  extensionActions?: Pick<
    RendererExtensionActionToolbarRegistry,
    | 'execute'
    | 'getSnapshot'
    | 'getSnapshotForTab'
    | 'openContextMenu'
    | 'releaseTarget'
    | 'subscribe'
    | 'updateTargets'
  >
  terminalToolbar?: Pick<
    RendererTerminalToolbarRegistry,
    | 'getSnapshot'
    | 'getSnapshotForTab'
    | 'releaseTarget'
    | 'subscribe'
    | 'toggle'
    | 'updateTargets'
  >
  projectGitDiffToolbar?: Pick<
    RendererProjectGitDiffToolbarRegistry,
    | 'getSnapshot'
    | 'getSnapshotForTab'
    | 'open'
    | 'releaseTarget'
    | 'subscribe'
    | 'updateTargets'
  >
  pwaToolbar?: Pick<
    RendererPwaToolbarRegistry,
    | 'getSnapshot'
    | 'getSnapshotForTab'
    | 'install'
    | 'releaseTarget'
    | 'subscribe'
    | 'updateTargets'
  >
  siteToolbar: Pick<
    RendererSiteToolbarService,
    'getSnapshot' | 'openMenu' | 'release' | 'subscribe' | 'updateTarget'
  > & Partial<Pick<RendererSiteToolbarService, 'performPageAction'>>
  contentFullscreen: {
    getSnapshot: () => number | null
    subscribe: (listener: () => void) => () => void
  }
  chatShell: {
    getFinderTargetState: () => TabFinderTargetState
    getSnapshot: () => RendererChatShellSnapshot
    subscribe: (listener: () => void) => () => void
  }
  getShellId: () => string
  getSidebarMinimumWidth: () => number
  findInPage: {
    start: () => void
    stop: () => void
    updateTarget: (target: RendererFindInPageTarget) => void
  }
  passwordSavePrompt: Pick<RendererPasswordSavePromptService, 'start' | 'stop'>
  chooserDialogs: Pick<RendererChooserDialogService, 'start' | 'stop' | 'updateTargets'>
  permissionPromptSessions: Pick<
    RendererPermissionPromptService,
    'start' | 'stop' | 'updateTargets'
  >
  downloads?: Pick<
    RendererDownloadsPresentationService,
    'getSnapshot' | 'release' | 'retain' | 'subscribe'
  > & {
    onViewAll?: (listener: () => void) => () => void
    open: (intent: Extract<NativeBrowserShellIntent, { action: 'open-downloads' }>) => Promise<boolean>
  }
  updates?: Pick<RendererUpdatesPresentationService, 'getSnapshot' | 'subscribe' | 'retain' | 'release' | 'runUpdate'>
  omnibox: Pick<RendererOmniboxWindowController, 'release' | 'update' | 'activateForNewTab' | 'activateForSplit'>
  profiles: {
    getSnapshot: () => { currentProfile: BrowserShellProfileRecord | null; profiles?: readonly BrowserShellProfileRecord[] }
    subscribe: (listener: () => void) => () => void
  }
  projectCommands: RendererProjectCommandPort
  readLegacyCollapsedSectionIds: () => ReadonlySet<SidebarSectionId>
  readLegacySidebarWidth: (minimumWidth: number) => number
  resolveFavicon: (favicon: string | null | undefined) => string | undefined
  singlePaneLayout: {
    getSnapshot: () => NativeBrowserShellState['singlePaneLayout']
    subscribe: (listener: () => void) => () => void
    update: (input: NativeSinglePaneLayoutStoreInput) => boolean
  }
  focusedSplitPaneToolbar: {
    getSnapshot: () => NativeBrowserShellState['splitPaneToolbars'][number] | null
    getPaneSnapshots?: () => NativeBrowserShellState['splitPaneToolbars']
    update: (input: NativeSplitPaneToolbarInput) => boolean
  }
  sidebarPresentation: {
    getSnapshot: () => RendererSidebarPresentationSnapshot
    setCollapsed: (collapsed: boolean) => boolean
    subscribe: (listener: () => void) => () => void
  }
  subscribeFavicon: (listener: () => void) => () => void
}

function createWindowNativeBrowserShellApplicationEnvironment(): NativeBrowserShellApplicationEnvironment {
  return {
    appearance: rendererAppearanceStore,
    bookmarks: rendererBookmarkToolbarService,
    bookmarkBar: rendererBookmarkBarService,
    paneSurfaces: rendererNativePaneSurfaceService,
    nativeWebContentsKeybindings: rendererNativeWebContentsKeybindingService,
    chatShell: rendererChatShellService,
    contentFullscreen: getWindowRendererContentFullscreenController(),
    updates: rendererUpdatesPresentationService,
    downloads: {
      getSnapshot: rendererDownloadsPresentationService.getSnapshot,
      onViewAll: (listener) => window.browserShell.downloads.onNativeViewAll(listener),
      open: async (intent) => {
        const response = await window.browserShell.downloads.showNativePopover(
          window.screenX + intent.anchorRect.x + intent.anchorRect.width / 2,
          window.screenY + intent.anchorRect.y + intent.anchorRect.height,
          {
            type: 'downloads-popover',
            anchorHint: 'downloads-button',
            defaultWidth: 360,
            defaultHeight: 460,
            minWidth: 320,
            minHeight: 260,
            maxWidth: 520,
            maxHeight: 640,
            focusMode: 'popover',
            closeOnBlur: true,
            closeOnEscape: true,
          },
        )
        return response.success
      },
      release: (owner) => rendererDownloadsPresentationService.release(owner),
      retain: (owner) => rendererDownloadsPresentationService.retain(owner),
      subscribe: rendererDownloadsPresentationService.subscribe,
    },
    findInPage: rendererFindInPageService,
    passwordSavePrompt: rendererPasswordSavePromptService,
    chooserDialogs: rendererChooserDialogService,
    permissionPromptSessions: rendererPermissionPromptService,
    getShellId: getRendererNativeBrowserShellId,
    getSidebarMinimumWidth: () => getMinimumSidebarWidth(
      window.browserShell.platform.macOSMajorVersion,
    ),
    omnibox: getWindowRendererOmniboxWindowController(),
    permissions: rendererPermissionPromptToolbarService,
    extensionActions: rendererExtensionActionToolbarService,
    terminalToolbar: rendererTerminalToolbarService,
    projectGitDiffToolbar: rendererProjectGitDiffToolbarService,
    pwaToolbar: rendererPwaToolbarService,
    profiles: rendererProfilesStore,
    projectCommands: rendererProjectCommandService,
    readLegacyCollapsedSectionIds: readCollapsedSidebarSectionIds,
    readLegacySidebarWidth: readPersistedSidebarWidth,
    resolveFavicon: getCachedFaviconDataUri,
    focusedSplitPaneToolbar: nativeSplitPaneToolbarStore,
    singlePaneLayout: nativeSinglePaneLayoutStore,
    siteToolbar: rendererSiteToolbarService,
    sidebarPresentation: rendererSidebarPresentationStore,
    subscribeFavicon: subscribeFaviconCache,
  }
}

function createWindowNativeBrowserShellApplicationServices(
  getBinding: () => NativeBrowserShellApplicationRuntimeBinding,
  holdSidebarPublishing: () => () => void,
): NativeBrowserShellApplicationServices {
  const splitMenuApplication = new RendererTabSplitMenuService(
    () => ({
      ...getBinding().tabsSource.getSnapshot(),
      splitTabWithNewTab: getBinding().actions.splitTabWithNewTab,
    }),
    {
      prepare: (favicon) => ensureFaviconDataUri(favicon),
      resolve: getCachedFaviconDataUri,
    },
  )
  const splitMenu = new NativeBrowserShellSplitMenuService(
    splitMenuApplication,
    createWindowNativeBrowserShellSplitMenuHost(),
    rendererTabPreviewStore,
  )
  const hoverCard = new NativeBrowserShellHoverCardService(
    () => getBinding().actions,
    new TabHoverCardPresenter(createWindowTabHoverCardPresentationHost()),
    splitMenu,
  )
  const tabSearch = new NativeBrowserShellTabSearchService({
    openActions: (subaction) => getWindowRendererOmniboxWindowController().activateActions(subaction),
    reportError: (error) => console.error('[browser-shell] tab search failed', error),
  })
  const profileMenu = new NativeBrowserShellProfileMenuService(
    createWindowNativeBrowserShellProfileMenuHost(),
  )
  const project = new NativeBrowserShellProjectService(
    () => getBinding().actions,
    createWindowNativeBrowserShellProjectHost(holdSidebarPublishing),
  )
  const contextMenu = new NativeBrowserShellContextMenuService(
    () => getBinding().actions,
    createWindowNativeBrowserShellContextMenuHost(rendererTabContentRuntimeService.moveToSpace),
    hoverCard,
    project,
  )
  return {
    contextMenu,
    hoverCard,
    profileMenu,
    project,
    splitCommands: splitMenuApplication,
    splitMenu,
    tabSearch,
  }
}

/**
 * Renderer-window application coordinator for the native shell. It subscribes
 * directly to non-React tab, profile, appearance, and favicon sources; composes
 * native snapshots; routes semantic commands; and owns the transport session.
 * React temporarily supplies source lifetime and feature/failure policy.
 */
export class NativeBrowserShellApplicationController {
  private active = false
  private binding: NativeBrowserShellApplicationBinding | null = null
  private runtimeBinding: NativeBrowserShellApplicationRuntimeBinding | null = null
  private readonly services: NativeBrowserShellApplicationServices
  private readonly omniboxSurfaceOwner = {}
  private readonly downloadsPresentationOwner = {}
  private readonly updatesPresentationOwner = {}
  private readonly sidebarMinimumWidth: number
  private sidebarWidth: number
  private readonly legacyCollapsedSectionIds: ReadonlySet<SidebarSectionId>
  private unsubscribeTabs: (() => void) | null = null
  private readonly unsubscribeShared: Array<() => void> = []

  constructor(
    servicesFactory: NativeBrowserShellApplicationServicesFactory =
      createWindowNativeBrowserShellApplicationServices,
    private readonly session: NativeBrowserShellSessionOwner =
      getWindowNativeBrowserShellSessionController(),
    private readonly environment: NativeBrowserShellApplicationEnvironment =
      createWindowNativeBrowserShellApplicationEnvironment(),
    private readonly tabTearOut: Pick<
      NativeBrowserShellTabTearOutService,
      'dispose' | 'handle'
    > = new NativeBrowserShellTabTearOutService(),
  ) {
    this.sidebarMinimumWidth = environment.getSidebarMinimumWidth()
    this.sidebarWidth = environment.readLegacySidebarWidth(this.sidebarMinimumWidth)
    this.legacyCollapsedSectionIds = environment.readLegacyCollapsedSectionIds()
    this.services = servicesFactory(() => this.currentRuntimeBinding(), this.holdPublishing)
  }

  update(binding: NativeBrowserShellApplicationBinding): void {
    const sourceChanged = this.binding?.tabsSource !== binding.tabsSource
    this.binding = binding
    if (!this.active) this.startSubscriptions()
    if (sourceChanged) this.bindTabsSource(binding.tabsSource)
    if (sourceChanged || this.lastTargetSnapshot !== binding.tabsSource.getSnapshot()) {
      this.refreshTabsAndPublish()
    } else {
      this.refreshPresentationAndPublish()
    }
  }

  stop(): void {
    if (!this.active && !this.binding) return
    this.session.stop()
    this.environment.findInPage.stop()
    this.environment.passwordSavePrompt.stop()
    this.environment.chooserDialogs.stop()
    this.environment.permissionPromptSessions.stop()
    this.environment.downloads?.release(this.downloadsPresentationOwner)
    this.services.hoverCard.dispose()
    this.tabTearOut.dispose()
    this.unsubscribeTabs?.()
    this.unsubscribeTabs = null
    for (const unsubscribe of this.unsubscribeShared.splice(0)) unsubscribe()
    this.environment.updates?.release(this.updatesPresentationOwner)
    this.environment.bookmarks.release()
    this.environment.bookmarkBar.release()
    this.environment.nativeWebContentsKeybindings?.release()
    this.environment.permissions.releaseTarget()
    this.environment.extensionActions?.releaseTarget()
    this.environment.terminalToolbar?.releaseTarget()
    this.environment.projectGitDiffToolbar?.releaseTarget()
    this.environment.pwaToolbar?.releaseTarget()
    this.environment.siteToolbar.release()
    this.runtimeBinding = null
    this.lastTargetSnapshot = null
    this.binding = null
    this.active = false
    this.environment.omnibox.release(this.omniboxSurfaceOwner, 'native-application-stop')
  }

  readonly dispatch = (
    intent: NativeBrowserShellIntent,
  ): Promise<NativeBrowserShellIntentDispatchOutcome> => {
    const binding = this.currentRuntimeBinding()
    const actions: NativeBrowserShellCommandActions = binding.actions
    if (intent.action === 'activate-tab' || intent.action === 'focus-split-cell') {
      this.services.hoverCard.hide()
    }
    return dispatchNativeBrowserShellIntent({
      actions,
      intent,
      state: binding.state,
      effects: {
        controlAgentTab,
        // Wrecking ball: the root header's plus creates a folder, not a project.
        addProject: () => this.createFolder(),
        clearTabs: binding.actions.handleClearTabs,
        createWorktreeInSection: (section) => (
          this.services.project.createWorktreeInSection(section)
        ),
        focusAddress: (tabId) => {
          rendererOmniboxFocusedSessionService.requestFocus(tabId)
        },
        openNewTabSearch: this.openNewTabSearch,
        nativeListsTab: (tabId) => nativeWindowListsTab(() => {
          if (!window.webContents) throw new Error('Native WebContents namespace is unavailable')
          return window.webContents.getCurrentWindowSnapshot()
        }, tabId),
        hoverTab: (hoverIntent) => this.services.hoverCard.hover(hoverIntent),
        leaveTab: (leaveIntent) => this.services.hoverCard.leave(leaveIntent),
        openGroupContextMenu: (menuIntent) => this.services.contextMenu.openGroup(menuIntent),
        openSectionContextMenu: (menuIntent, section) => this.services.contextMenu.openSection(menuIntent, section),
        openBookmarkEditor: (bookmarkIntent) => this.environment.bookmarks.openPopover(
          bookmarkIntent.tabId,
          bookmarkIntent.anchorRect,
          bookmarkIntent.cellId,
        ),
        openBookmarkBarItem: async (bookmarkIntent) => {
          const url = this.environment.bookmarkBar.bookmarkUrl(bookmarkIntent.bookmarkId)
          if (!url) return false
          await binding.actions.loadAddress(url, { tabId: bookmarkIntent.tabId })
          return true
        },
        executeBookmarkBarCommand: async (bookmarkIntent) => {
          if (bookmarkIntent.command === 'manage-bookmarks') {
            await binding.actions.loadAddress('chrome://bookmarks', {
              tabId: bookmarkIntent.tabId,
            })
            return true
          }
          return this.environment.bookmarkBar.execute(
            bookmarkIntent.tabId,
            bookmarkIntent.bookmarkId,
            bookmarkIntent.command,
            bookmarkIntent.value,
          )
        },
        openPermissionPrompt: (permissionIntent) => (
          this.environment.permissions.openPopover(
            permissionIntent.tabId,
            permissionIntent.promptId,
            permissionIntent.anchorRect,
            permissionIntent.cellId,
          )
        ),
        pageSiteControl: (siteIntent) => {
          const target = this.siteToolbarTargetForTab(this.currentRuntimeBinding().actions, siteIntent.tabId)
          this.environment.siteToolbar.updateTarget(target)
          return this.environment.siteToolbar.performPageAction?.(siteIntent.tabId, siteIntent.url,
            siteIntent.command, siteIntent.sessionId, siteIntent.cellId) ?? Promise.resolve(false)
        },
        openSiteMenu: (siteIntent) => {
          const target = this.siteToolbarTargetForTab(
            this.currentRuntimeBinding().actions,
            siteIntent.tabId,
          )
          this.environment.siteToolbar.updateTarget(target)
          return this.environment.siteToolbar.openMenu(
            siteIntent.tabId,
            siteIntent.anchorRect,
            siteIntent.cellId,
          )
        },
        executeExtensionAction: (extensionIntent) => (
          this.environment.extensionActions?.execute(
            extensionIntent.tabId,
            extensionIntent.extensionId,
            extensionIntent.anchorRect,
          ) ?? Promise.resolve(false)
        ),
        openExtensionActionContextMenu: (extensionIntent) => (
          this.environment.extensionActions?.openContextMenu(
            extensionIntent.tabId,
            extensionIntent.extensionId,
            extensionIntent.point,
          ) ?? Promise.resolve(false)
        ),
        toggleTerminal: (terminalIntent) => (
          this.environment.terminalToolbar?.toggle(
            terminalIntent.tabId,
            { focusIfOpen: terminalIntent.focusIfOpen },
          ) ?? false
        ),
        openProjectGitDiff: (diffIntent) => (
          this.environment.projectGitDiffToolbar?.open(diffIntent.tabId) ?? Promise.resolve(false)
        ),
        installPwa: (pwaIntent) => (
          this.environment.pwaToolbar?.install(pwaIntent.tabId) ?? Promise.resolve(false)
        ),
        openProfileMenu: (profileIntent) => this.services.profileMenu.open(profileIntent),
        selectSpace: async spaceId => { await window.browserShell.profiles.switchSpace(spaceId) },
        openDownloads: async (downloadsIntent) =>
          await this.environment.downloads?.open(downloadsIntent) === true,
        runUpdate: async () => await this.environment.updates?.runUpdate() === true,
        openSplitMenu: (menuIntent) => this.services.splitMenu.open(menuIntent),
        applySplitMenuCommand: async (menuIntent) => {
          if (['new-tab', 'add-left-split', 'add-right-split', 'add-down-split', 'add-up-split'].includes(menuIntent.command)) {
            const id = await binding.actions.splitTabWithNewTab(
              menuIntent.command === 'add-up-split' ? 'up' : menuIntent.command === 'add-down-split' ? 'down' : menuIntent.command === 'add-left-split' ? 'left' : 'right',
              { anchorTabId: menuIntent.tabId, expectedRevision: menuIntent.sourceNativeRevision,
                expectedLayoutRevision: menuIntent.sourceNativeLayoutRevision })
            return id !== null
          }
          return this.services.splitCommands.apply(
          { action: menuIntent.command, tabId: menuIntent.targetTabId },
          {
            sourceCellId: menuIntent.cellId,
            sourceNativeLayoutRevision: menuIntent.sourceNativeLayoutRevision,
            sourceNativeRevision: menuIntent.sourceNativeRevision,
            sourceTabId: menuIntent.tabId,
          },
          )
        },
        openTabContextMenu: (menuIntent) => this.services.contextMenu.openTab(menuIntent),
        openTabSearch: (searchIntent) => this.services.tabSearch.open(searchIntent),
        previewSplitResize: (resizeIntent) => (
          nativeSplitResizeSessionService.apply(resizeIntent)
        ),
        rejectSplitResize: (sessionId) => {
          nativeSplitResizeSessionService.reject(sessionId)
        },
        tabTearOut: (tearOutIntent, tearOutActions) => (
          this.tabTearOut.handle(tearOutIntent, tearOutActions)
        ),
        updateSidebarLayoutReservation: (rawWidth) => {
          this.setSidebarWidth(rawWidth)
        },
        setSidebarCollapsed: (collapsed) => {
          this.environment.sidebarPresentation.setCollapsed(collapsed)
        },
      },
    })
  }

  /** Create beside the active group using the same project-aware policy as AppKit. */
  readonly addTabToActiveGroupFromShortcut = async (): Promise<number | null> => {
    const binding = this.runtimeBinding
    const activeTabId = binding?.actions.activeTabId ?? null
    if (!binding || activeTabId === null) return null
    const group = binding.actions.tabGroups.find((candidate) => (
      candidate.tabIds.includes(activeTabId)
    ))
    return group ? this.addTabToGroupRight(group.id) : null
  }

  /** The folder holding the active tab, if any. */
  private currentFolderId(): string | null {
    const actions = this.runtimeBinding?.actions
    const activeTabId = actions?.activeTabId ?? null
    if (!actions || activeTabId === null) return null
    return actions.tabGroups.find((candidate) => candidate.tabIds.includes(activeTabId))?.id ?? null
  }

  /**
   * Wrecking ball: a folder is a plain tab group the user owns. It is not
   * bound to a directory or branch, gets a generated name, and starts with
   * one chat so it exists natively.
   */
  readonly createFolder = async (): Promise<{ status: 'completed'; value: number } | {
    status: 'rejected'
    message: string
  }> => {
    const { actions } = this.currentRuntimeBinding()
    const name = generateFolderName(actions.tabGroups.map((group) => group.name))
    const tabId = await actions.addTab()
    if (tabId === null) return { status: 'rejected', message: 'A folder could not be created.' }
    const groupId = await actions.createGroupWithTab(tabId, { name, kind: 'user' })
    return groupId
      ? { status: 'completed', value: tabId }
      : { status: 'rejected', message: 'A folder could not be created.' }
  }

  /** Cmd+T: a new chat in the current folder, or in a new folder without one. */
  readonly newChatInCurrentFolder = async (): Promise<number | null> => {
    const folderId = this.currentFolderId()
    if (folderId !== null) return this.addTabToGroupRight(folderId)
    const created = await this.createFolder()
    return created.status === 'completed' ? created.value : null
  }

  readonly openNewTabSearch = async (): Promise<boolean> => {
    // A native command acknowledges the request, not the entire edit session.
    // Waiting for Escape/Return here would time out the native command queue.
    void this.environment.omnibox.activateForNewTab(this.omniboxSurfaceOwner, (url) => {
      if (!this.active) return
      // A web tab lands in the current folder, like every other new tab.
      const folderId = this.currentFolderId()
      const added = folderId !== null
        ? this.addTabToGroupRight(folderId, url)
        : this.currentRuntimeBinding().actions.addTab(url)
      void added.catch((error) => {
        console.error('[native-browser-shell] new-tab search failed', error)
      })
    }).then((opened) => {
      if (!opened && this.active) console.error('[native-browser-shell] new-tab search could not acquire its native target')
    }).catch((error) => console.error('[native-browser-shell] new-tab search failed', error))
    return true
  }

  readonly willHide = (): void => {
    this.services.hoverCard.hide()
    this.services.splitMenu.dispose()
    this.services.tabSearch.dispose()
  }

  private readonly handleClearTabs: NativeBrowserShellIntentEffects['clearTabs'] = async (
    sourceNativeRevision,
  ) => {
    const { actions } = this.currentRuntimeBinding()
    if (isMainOwnedWindow()) {
      const result = await getMainWindowClient().execute({ type: 'capability', capability: 'tabs', command: 'clear',
        argument: { expectedRevision: sourceNativeRevision } }) as BrowserWindowCloseBatchResult
      const cancelled = result.blockedTabIds.some(id => result.results[id]?.reason === 'beforeunload-cancelled')
      const failures = result.blockedTabIds.map(id => result.results[id]?.reason ?? 'unknown-close-failure')
        .filter(reason => reason !== 'beforeunload-cancelled' && !(cancelled && reason === 'batch-aborted'))
      if (failures.length) throw Error(`Some tabs were not closed (${[...new Set(failures)].join(', ')}).`)
      return { acceptedRevision: result.acceptedRevision, acceptedLayoutRevision: result.acceptedLayoutRevision }
    }
    const clearableTabIds = nativeBrowserShellClearableTabIds(actions.tabs, actions.tabGroups)
    if (clearableTabIds.length === 0) return null
    const result = await actions.closeTabs(clearableTabIds, {
      causeLabel: 'native-shell.clear-tabs',
      expectedRevision: sourceNativeRevision,
    })
    if (!result) throw new Error('Clear tabs could not complete. Please try again.')
    const cancelled = result.blockedTabIds.some(id => result.results[id]?.reason === 'beforeunload-cancelled')
    const failures = result.blockedTabIds
      .map((id) => result.results[id]?.reason ?? 'unknown-close-failure')
      .filter((reason) => reason !== 'beforeunload-cancelled' && !(cancelled && reason === 'batch-aborted'))
    if (failures.length > 0) {
      // Keep the actual engine rejection visible for diagnostics. Do not
      // retry stale commands or treat user cancellation as an application error.
      throw new Error(`Some tabs were not closed (${[...new Set(failures)].join(', ')}).`)
    }
    return {
      acceptedRevision: result.acceptedRevision,
      acceptedLayoutRevision: result.acceptedLayoutRevision,
    }
  }

  private readonly addTabToGroupRight: NativeBrowserShellApplicationActions['addTabToGroupRight'] =
    async (groupId, url, options) => {
      const binding = this.currentRuntimeBinding()
      const tabs = binding.tabsSource.getSnapshot()
      if (url || options) return tabs.addTabToGroupRight(groupId, url, options)

      const group = tabs.tabGroups.find((candidate) => candidate.id === groupId)
      const project = group?.projectId
        ? this.environment.chatShell.getSnapshot().projectsById[group.projectId]
        : null
      if (!group || !project || !isProjectFolderTabGroup(group)) {
        return tabs.addTabToGroupRight(groupId)
      }

      const workspace = projectToWorkspaceTabDescriptor(project)
      return tabs.addTabToGroupRight(groupId, undefined, {
        tabExtras: {
          projectPath: workspace.rootPath,
          projectLabel: workspace.label,
          persistenceRootPath: workspace.rootPath,
          workspaceKind: workspace.kind,
          workspaceId: workspace.workspaceId,
          sourceProjectPath: workspace.sourceProjectPath,
        },
        onTabCreated: (tabId) => {
          rendererProjectTabBindingService.attach(tabId, workspace)
        },
      })
    }

  private startSubscriptions(): void {
    this.active = true
    this.environment.findInPage.start()
    this.environment.passwordSavePrompt.start()
    this.environment.chooserDialogs.start()
    this.environment.permissionPromptSessions.start()
    this.environment.downloads?.retain(this.downloadsPresentationOwner)
    this.environment.updates?.retain(this.updatesPresentationOwner)
    this.services.hoverCard.start()
    this.unsubscribeShared.push(
      this.environment.profiles.subscribe(this.refreshTabsAndPublish),
      this.environment.appearance.subscribe(this.publish),
      agentTabsOwnershipStore.subscribe(this.publish),
      this.environment.bookmarks.subscribe(this.refreshPresentationAndPublish),
      this.environment.bookmarkBar.subscribe(this.refreshPresentationAndPublish),
      this.environment.permissions.subscribe(this.refreshPresentationAndPublish),
      ...(this.environment.extensionActions
        ? [this.environment.extensionActions.subscribe(this.refreshPresentationAndPublish)]
        : []),
      ...(this.environment.terminalToolbar
        ? [this.environment.terminalToolbar.subscribe(this.refreshPresentationAndPublish)]
        : []),
      ...(this.environment.projectGitDiffToolbar
        ? [this.environment.projectGitDiffToolbar.subscribe(this.refreshPresentationAndPublish)]
        : []),
      ...(this.environment.pwaToolbar
        ? [this.environment.pwaToolbar.subscribe(this.refreshPresentationAndPublish)]
        : []),
      this.environment.siteToolbar.subscribe(this.refreshPresentationAndPublish),
      this.environment.paneSurfaces.subscribe(this.refreshPresentationAndPublish),
      this.environment.chatShell.subscribe(this.refreshPresentationAndPublish),
      this.environment.contentFullscreen.subscribe(this.publish),
      ...(this.environment.updates ? [this.environment.updates.subscribe(this.publish)] : []),
      ...(this.environment.downloads
        ? [
            this.environment.downloads.subscribe(this.publish),
            this.environment.downloads.onViewAll?.(this.openDownloadsPage) ?? (() => {}),
          ]
        : []),
      this.environment.singlePaneLayout.subscribe(this.publish),
      this.environment.sidebarPresentation.subscribe(this.handleSidebarPresentationChange),
      this.environment.subscribeFavicon(this.publish),
    )
  }

  private bindTabsSource(source: NativeBrowserShellTabsSource): void {
    this.unsubscribeTabs?.()
    this.unsubscribeTabs = source.subscribe(this.refreshTabsAndPublish)
  }

  private siteToolbarTargetForTab(
    tabs: NativeBrowserShellTabsSourceSnapshot,
    tabId: number | null,
  ): RendererSiteToolbarTarget | null {
    if (tabId === null) return null
    const tab = tabs.tabs.find((candidate) => candidate.tabId === tabId) ?? null
    if (!tab) return null
    return {
      tabId,
      url: tab.url,
      webContents: tabs.getWebContentsById(tabId),
      copyLink: tabs.copyCurrentUrl,
      share: tabs.copyCurrentUrl,
      clearCache: () => tabs.clearSiteCache({ tabId }),
      clearCookies: () => tabs.clearSiteCookies({ tabId }),
      getAdsBlocked: () => tabs.getAdsBlocked({ tabId }),
      setAdsBlocked: (blocked) => tabs.setAdsBlocked(blocked, { tabId }),
      getAutoPipEnabled: () => tabs.getAutoPipEnabled({ tabId }),
      setAutoPipEnabled: (enabled) => tabs.setAutoPipEnabled(enabled, { tabId }),
      getDeveloperModeEnabled: async () => {
        const contents = tabs.getWebContentsById(tabId)
        if (!contents || !tabs.toggleDevTools || !('devToolsOpened' in contents) ||
            typeof contents.devToolsOpened !== 'boolean') throw new Error('Developer tools unavailable')
        return contents.devToolsOpened
      },
      setDeveloperModeEnabled: async (enabled) => {
        const contents = tabs.getWebContentsById(tabId)
        if (!contents || !tabs.toggleDevTools || !('devToolsOpened' in contents) ||
            typeof contents.devToolsOpened !== 'boolean') throw new Error('Developer tools unavailable')
        if (contents.devToolsOpened === enabled) return
        // Opening DevTools is asynchronous even though the command is void.
        // Do not let an immediately reopened card display its previous state.
        await new Promise<void>((resolve, reject) => {
          const event = enabled ? 'devtools-opened' : 'devtools-closed'
          const done = () => { clearTimeout(timeout); contents.removeEventListener(event, done); resolve() }
          const timeout = setTimeout(() => {
            contents.removeEventListener(event, done)
            reject(new Error('Developer tools did not finish changing state'))
          }, 5000)
          contents.addEventListener(event, done, { once: true })
          try { tabs.toggleDevTools?.({ tabId }) }
          catch (error) { clearTimeout(timeout); contents.removeEventListener(event, done); reject(error) }
        })
      },
      openAdvancedSettings: () => tabs.openAdvancedSettings({ tabId }),
      openThreatProtectionSettings: () => (
        tabs.loadAddress('radius://settings/security', { tabId })
      ),
    }
  }

  private pwaToolbarTargetForTab(
    tabs: NativeBrowserShellTabsSourceSnapshot,
    tabId: number,
    privateBrowsing: boolean,
  ): RendererPwaToolbarTarget | null {
    const tab = tabs.tabs.find((candidate) => candidate.tabId === tabId) ?? null
    if (!tab) return null
    return {
      loading: tab.loading,
      privateBrowsing,
      tabId,
      url: tab.url,
      webContents: tabs.getWebContentsById(tabId),
    }
  }

  private terminalToolbarTargetForTab(
    tabs: NativeBrowserShellTabsSourceSnapshot,
    tabId: number,
  ): RendererTerminalToolbarTarget | null {
    const tab = tabs.tabs.find((candidate) => candidate.tabId === tabId) ?? null
    if (!tab) return null
    return {
      tabId,
      url: tab.url,
      webContents: tabs.getWebContentsById(tabId),
    }
  }

  private projectGitDiffToolbarTargetForTab(
    tabs: NativeBrowserShellTabsSourceSnapshot,
    tabId: number,
  ): RendererProjectGitDiffToolbarTarget | null {
    const tab = tabs.tabs.find((candidate) => candidate.tabId === tabId) ?? null
    return tab ? { tabId, url: tab.url } : null
  }

  private extensionToolbarTargetForTab(
    tabs: NativeBrowserShellTabsSourceSnapshot,
    tabId: number,
  ): RendererExtensionActionToolbarTarget | null {
    const tab = tabs.tabs.find((candidate) => candidate.tabId === tabId) ?? null
    const webContents = tabs.getWebContentsById(tabId) as (
      ReturnType<NativeBrowserShellApplicationActions['getWebContentsById']> & {
        readonly browserTabId?: number
      }
    )
    if (!tab || !webContents) return null
    let liveBrowserTabId: number | null = null
    try {
      // The handle property is maintained by accepted native snapshots. An
      // explicit getBrowserIdentity() would synchronously query Electron again.
      liveBrowserTabId = typeof webContents.browserTabId === 'number' &&
            Number.isSafeInteger(webContents.browserTabId) &&
            webContents.browserTabId > 0
          ? webContents.browserTabId
          : null
    } catch {
      liveBrowserTabId = null
    }
    const browserTabId = liveBrowserTabId ?? tab.browserTabId
    if (!Number.isSafeInteger(browserTabId) || browserTabId <= 0) return null
    return {
      tabId,
      browserTabId,
      openUrl: (url) => tabs.loadAddress(url, { tabId }),
    }
  }

  private nativeExtensionActions(
    snapshot: RendererExtensionActionToolbarSnapshot | undefined,
  ): NativeBrowserShellExtensionAction[] {
    // The page-actions dropdown includes unpinned actions; pinning only controls toolbar placement.
    return snapshot
      ? snapshot.visibleActions.map((action): NativeBrowserShellExtensionAction => ({
          extensionId: action.extensionId,
          extensionName: action.extensionName,
          title: action.title,
          enabled: action.enabled,
          toolbarOrder: action.toolbarOrder,
          badgeText: action.badgeText,
          badgeBackgroundColor: action.badgeBackgroundColor,
          badgeTextColor: action.badgeTextColor,
          hasPopup: action.hasPopup,
          popupOpen: snapshot.openPopupExtensionId === action.extensionId,
          iconUrl: action.iconUrl ?? '',
        }))
      : []
  }

  private refreshingTabTargets = false
  private tabTargetsRefreshRequested = false
  private presentationRefreshRequested = false
  private lastTargetSnapshot: NativeBrowserShellTabsSourceSnapshot | null = null

  private readonly refreshTabsAndPublish = (): void => {
    this.tabTargetsRefreshRequested = true
    this.refreshPresentationAndPublish()
  }

  private readonly refreshPresentationAndPublish = (): void => {
    this.presentationRefreshRequested = true
    if (this.refreshingTabTargets) return
    this.refreshingTabTargets = true
    try {
      // Toolbar notifications only invalidate presentation. A real source
      // change can still supersede a target pass synchronously; finish routing
      // to the latest targets before projecting the settled toolbar state.
      do {
        while (this.tabTargetsRefreshRequested && this.binding) {
          this.tabTargetsRefreshRequested = false
          this.lastTargetSnapshot = null
          this.refreshTabTargets()
        }
        this.presentationRefreshRequested = false
        this.refreshTabPresentation()
      } while ((this.tabTargetsRefreshRequested || this.presentationRefreshRequested) && this.binding)
    } catch (error) {
      // Retry routing on the next notification even if it only concerns
      // presentation; an interrupted pass must not publish partial targets.
      this.tabTargetsRefreshRequested = true
      throw error
    } finally {
      this.refreshingTabTargets = false
    }
    this.publish()
  }

  private refreshTabTargets(): void {
    const binding = this.binding
    if (!binding) return
    const tabs = binding.tabsSource.getSnapshot()
    const targetWebContentsId = nativePaneToolbarTargetWebContentsId({
      activeTabId: tabs.activeTabId,
      focusedCellId: tabs.splitLayout.focusedCellId,
      tabSlots: tabs.tabSlots,
    })
    const findTargetWebContentsId = targetWebContentsId ?? tabs.activeTabId
    const findTargetTab = findTargetWebContentsId === null
      ? null
      : tabs.tabs.find((tab) => tab.tabId === findTargetWebContentsId) ?? null
    const findTargetWebContents = findTargetWebContentsId === null
      ? null
      : tabs.getWebContentsById(findTargetWebContentsId)
    this.environment.findInPage.updateTarget({
      webContents: findTargetWebContents,
      contentViewElement: null,
      getViewportRect: () => ({ x: 0, y: 0, width: 0, height: 0 }),
      targetWebContentsId: findTargetWebContents?.id ?? findTargetWebContentsId,
      url: findTargetTab?.url,
    })
    const currentProfile = this.environment.profiles.getSnapshot().currentProfile
    const privateBrowsing = currentProfile?.offTheRecord === true
    const splitPaneTargets = nativeSplitPaneToolbarTargets({
      activeTabId: tabs.activeTabId,
      tabSlots: tabs.tabSlots,
    })
    const activeSlot = tabs.tabSlots.find((slot) => slot.active) ?? (
      tabs.activeTabId === null
        ? null
        : tabs.tabSlots.find((slot) => (
            slot.leaves.some((leaf) => leaf.tabId === tabs.activeTabId)
          )) ?? null
    )
    const nativeHostedTargetIds = activeSlot
      ? activeSlot.leaves.map((leaf) => leaf.tabId)
      : tabs.activeTabId === null
        ? []
        : [tabs.activeTabId]
    this.environment.nativeWebContentsKeybindings?.updateTargets(
      nativeHostedTargetIds.map((tabId) => tabs.getWebContentsById(tabId)),
    )
    const chooserTargetIds = splitPaneTargets.length > 0
      ? splitPaneTargets.map((target) => target.tabId)
      : targetWebContentsId === null
        ? []
        : [targetWebContentsId]
    this.environment.chooserDialogs.updateTargets(
      chooserTargetIds.map((tabId) => tabs.getWebContentsById(tabId)),
    )
    const bookmarkTargetIds = splitPaneTargets.length > 0
      ? splitPaneTargets.map((target) => target.tabId)
      : targetWebContentsId === null
        ? []
        : [targetWebContentsId]
    this.environment.bookmarks.updateTargets(
      bookmarkTargetIds.flatMap((tabId) => {
        const tab = tabs.tabs.find((candidate) => candidate.tabId === tabId)
        if (!tab) return []
        return [{
          tabId,
          title: tab.title,
          url: tab.url,
          webContents: tabs.getWebContentsById(tabId),
        }]
      }),
      targetWebContentsId,
    )
    this.environment.bookmarkBar.updateTargets(
      bookmarkTargetIds.map((tabId) => ({
        tabId,
        webContents: tabs.getWebContentsById(tabId),
      })),
      targetWebContentsId,
    )
    const permissionTargets = splitPaneTargets.length > 0
      ? splitPaneTargets
      : targetWebContentsId === null
        ? []
        : [{ tabId: targetWebContentsId, cellId: null }]
    this.environment.permissionPromptSessions.updateTargets(
      permissionTargets.flatMap((target) => {
        const webContents = tabs.getWebContentsById(target.tabId)
        return webContents
          ? [{
              tabId: target.tabId,
              cellId: target.cellId,
              webContents,
            }]
          : []
      }),
    )
    this.environment.permissions.updateTarget(targetWebContentsId)
    const extensionTargetIds = splitPaneTargets.length > 0
      ? splitPaneTargets.map((target) => target.tabId)
      : targetWebContentsId === null
        ? []
        : [targetWebContentsId]
    this.environment.extensionActions?.updateTargets(
      extensionTargetIds.flatMap((tabId) => {
        const target = this.extensionToolbarTargetForTab(tabs, tabId)
        return target ? [target] : []
      }),
      targetWebContentsId,
    )
    const terminalTargetIds = splitPaneTargets.length > 0
      ? splitPaneTargets.map((target) => target.tabId)
      : targetWebContentsId === null
        ? []
        : [targetWebContentsId]
    this.environment.terminalToolbar?.updateTargets(
      terminalTargetIds.flatMap((tabId) => {
        const target = this.terminalToolbarTargetForTab(tabs, tabId)
        return target ? [target] : []
      }),
      targetWebContentsId,
    )
    const projectGitDiffTargetIds = splitPaneTargets.length > 0
      ? splitPaneTargets.map((target) => target.tabId)
      : targetWebContentsId === null
        ? []
        : [targetWebContentsId]
    this.environment.projectGitDiffToolbar?.updateTargets(
      projectGitDiffTargetIds.flatMap((tabId) => {
        const target = this.projectGitDiffToolbarTargetForTab(tabs, tabId)
        return target ? [target] : []
      }),
      targetWebContentsId,
    )
    const pwaTargetIds = splitPaneTargets.length > 0
      ? splitPaneTargets.map((target) => target.tabId)
      : targetWebContentsId === null
        ? []
        : [targetWebContentsId]
    this.environment.pwaToolbar?.updateTargets(
      pwaTargetIds.flatMap((tabId) => {
        const target = this.pwaToolbarTargetForTab(tabs, tabId, privateBrowsing)
        return target ? [target] : []
      }),
      targetWebContentsId,
    )
    this.environment.siteToolbar.updateTarget(
      this.siteToolbarTargetForTab(tabs, targetWebContentsId),
    )
    this.lastTargetSnapshot = tabs
  }

  private refreshTabPresentation(): void {
    const binding = this.binding
    if (!binding) return
    const tabs = binding.tabsSource.getSnapshot()
    const targetWebContentsId = nativePaneToolbarTargetWebContentsId({
      activeTabId: tabs.activeTabId,
      focusedCellId: tabs.splitLayout.focusedCellId,
      tabSlots: tabs.tabSlots,
    })
    const targetTab = tabs.tabs.find((tab) => tab.tabId === targetWebContentsId) ?? null
    const currentProfile = this.environment.profiles.getSnapshot().currentProfile
    const splitPaneTargets = nativeSplitPaneToolbarTargets({
      activeTabId: tabs.activeTabId,
      tabSlots: tabs.tabSlots,
    })
    const bookmark = this.environment.bookmarks.getSnapshot()
    const permission = this.environment.permissions.getSnapshot()
    const siteToolbar = this.environment.siteToolbar.getSnapshot()
    const extensionToolbar = targetWebContentsId === null
      ? undefined
      : this.environment.extensionActions?.getSnapshotForTab(targetWebContentsId)
    const terminalToolbar = targetWebContentsId === null
      ? undefined
      : this.environment.terminalToolbar?.getSnapshotForTab(targetWebContentsId)
    const projectGitDiffToolbar = targetWebContentsId === null
      ? undefined
      : this.environment.projectGitDiffToolbar?.getSnapshotForTab(targetWebContentsId)
    const pwaToolbar = targetWebContentsId === null
      ? undefined
      : this.environment.pwaToolbar?.getSnapshotForTab(targetWebContentsId)
    const paneSurfacePresentation = this.environment.paneSurfaces.getPresentation(
      targetTab,
    )
    const panePresentation = {
      bookmarksVisible: paneSurfacePresentation.bookmarksVisible,
      bookmarkActionVisible: targetWebContentsId !== null,
      bookmarkActionEnabled:
        bookmark.tabId === targetWebContentsId && bookmark.bookmarkable,
      bookmarkActionBookmarked:
        bookmark.tabId === targetWebContentsId && bookmark.isBookmarked,
      permissionPromptHost:
        permission.tabId === targetWebContentsId ? permission.host : null,
      permissionPromptId:
        permission.tabId === targetWebContentsId ? permission.promptId : null,
      permissionPromptKind:
        permission.tabId === targetWebContentsId ? permission.kind : null,
      diffActionVisible: projectGitDiffToolbar?.visible ?? false,
      diffActionEnabled: projectGitDiffToolbar?.enabled ?? false,
      pwaInstallActionVisible: pwaToolbar?.visible ?? false,
      pwaInstallActionEnabled: pwaToolbar?.enabled ?? false,
      pwaInstallAppName: pwaToolbar?.visible ? pwaToolbar.appName : null,
      diffDockOpen: paneSurfacePresentation.diffDockOpen,
      extensionToolbarVisible: extensionToolbar
        ? extensionToolbar.visibleActions.length > 0
        : false,
      extensionActions: this.nativeExtensionActions(extensionToolbar),
      // A non-owning JS handle can retire before the native close snapshot
      // arrives. Keep the pane's backing until that snapshot removes the tab;
      // toolbar notifications during teardown must not expose the window glass.
      ready: targetTab !== null && targetTab.materialized !== false,
      siteMenuVisible: targetWebContentsId !== null,
      siteActionEnabled:
        targetWebContentsId !== null &&
        siteToolbar.tabId === targetWebContentsId,
      siteActionMenuOpen:
        siteToolbar.tabId === targetWebContentsId && siteToolbar.menuOpen,
      siteActionPrivateBrowsing: currentProfile?.offTheRecord === true,
      terminalActionVisible: terminalToolbar
        ? terminalToolbar.visible
        : false,
      terminalActionEnabled: terminalToolbar
        ? terminalToolbar.enabled
        : false,
    }
    const addressBarPresentations = new Map<
      number,
      NativeSplitPaneToolbarInput['addressBarPresentation']
    >()
    const readyTabIds = new Set<number>()
    const trailingOccupancies = new Map<number, NativeSplitPaneTrailingOccupancy>()
    for (const paneTarget of splitPaneTargets) {
      const paneTab = tabs.tabs.find((tab) => tab.tabId === paneTarget.tabId) ?? null
      const paneSurface = this.environment.paneSurfaces.getPresentation(
        paneTab,
      )
      const paneWebContents = tabs.getWebContentsById(paneTarget.tabId)
      const panePermission = this.environment.permissions.getPrompt(
        paneTarget.tabId,
        paneTarget.cellId,
      )
      const paneBookmark = this.environment.bookmarks.getSnapshotForTab(paneTarget.tabId)
      const panePwa = this.environment.pwaToolbar?.getSnapshotForTab(paneTarget.tabId)
      const paneExtensions = this.environment.extensionActions?.getSnapshotForTab(
        paneTarget.tabId,
      )
      const paneTerminal = this.environment.terminalToolbar?.getSnapshotForTab(
        paneTarget.tabId,
      )
      const paneProjectGitDiff = this.environment.projectGitDiffToolbar?.getSnapshotForTab(
        paneTarget.tabId,
      )
      const paneNativeExtensionActions = this.nativeExtensionActions(paneExtensions)
      addressBarPresentations.set(paneTarget.tabId, {
        tabId: paneTarget.tabId,
        ...paneSurface.addressBar,
      })
      trailingOccupancies.set(paneTarget.tabId, {
        bookmarksVisible: paneSurface.bookmarksVisible,
        diffDockOpen: paneSurface.diffDockOpen,
        bookmarkActionVisible: paneBookmark.tabId === paneTarget.tabId,
        bookmarkActionEnabled: paneBookmark.bookmarkable,
        bookmarkActionBookmarked: paneBookmark.isBookmarked,
        permissionPromptHost: panePermission?.host ?? null,
        permissionPromptId: panePermission?.promptId ?? null,
        permissionPromptKind: panePermission?.kind ?? null,
        siteMenuVisible: paneWebContents !== null,
        siteActionEnabled: paneWebContents !== null,
        siteActionPrivateBrowsing: currentProfile?.offTheRecord === true,
        pwaInstallActionVisible: panePwa?.visible ?? false,
        pwaInstallActionEnabled: panePwa?.enabled ?? false,
        pwaInstallAppName: panePwa?.visible ? panePwa.appName : null,
        extensionToolbarVisible: (paneExtensions?.visibleActions.length ?? 0) > 0,
        extensionActions: paneNativeExtensionActions,
        extensionActionCount: paneNativeExtensionActions.length,
        terminalActionVisible: paneTerminal?.visible ?? false,
        terminalActionEnabled: paneTerminal?.enabled ?? false,
        diffActionVisible: paneProjectGitDiff?.visible ?? false,
        diffActionEnabled: paneProjectGitDiff?.enabled ?? false,
        closeSplitVisible: true,
      })
      if (paneTab !== null && paneTab.materialized !== false) {
        readyTabIds.add(paneTarget.tabId)
      }
    }
    this.environment.focusedSplitPaneToolbar.update({
      activeTabId: tabs.activeTabId,
      addressBarPresentation: {
        tabId: targetWebContentsId,
        ...paneSurfacePresentation.addressBar,
      },
      addressBarPresentations,
      focusedCellId: tabs.splitLayout.focusedCellId,
      nativeSplitControlEnabled: binding.nativeSplitControlEnabled,
      presentation: panePresentation,
      readyTabIds,
      tabSlots: tabs.tabSlots,
      trailingOccupancies,
    })
    this.environment.singlePaneLayout.update({
      activeTabId: tabs.activeTabId,
      presentation: panePresentation,
      tabSlots: tabs.tabSlots,
    })
  }

  private publishHolds = 0
  private publishDeferred = false

  /**
   * Withholds native snapshots across a short multi-step command (create a
   * tab, then attach it to a new project group) so the sidebar never draws the
   * intermediate state. The returned release is idempotent; a timer releases
   * a hold whose owner never settles so the sidebar cannot freeze.
   */
  private readonly holdPublishing = (): (() => void) => {
    this.publishHolds += 1
    let released = false
    const release = (): void => {
      if (released) return
      released = true
      clearTimeout(timer)
      this.publishHolds -= 1
      if (this.publishHolds === 0 && this.publishDeferred) {
        this.publishDeferred = false
        this.publish()
      }
    }
    const timer = setTimeout(release, 2_000)
    return release
  }

  private readonly publish = (): void => {
    if (this.publishHolds > 0) {
      this.publishDeferred = true
      return
    }
    // Layout/toolbar observers may publish inside target reconciliation. The
    // outer pass publishes their settled state, never an intermediate frame.
    if (this.refreshingTabTargets) return
    const binding = this.binding
    if (!binding) return
    const tabs = binding.tabsSource.getSnapshot()
    const chatShell = this.environment.chatShell.getSnapshot()
    const currentProfile = this.environment.profiles.getSnapshot().currentProfile
    const appearance = resolveAppearanceSnapshotForMode(
      this.environment.appearance.getSnapshot(),
      currentProfile?.offTheRecord === true ? 'private' : 'standard',
    )
    const singlePaneLayout = this.environment.singlePaneLayout.getSnapshot()
    const focusedSplitPaneToolbar = this.environment.focusedSplitPaneToolbar.getSnapshot()
    const splitPaneToolbars = this.environment.focusedSplitPaneToolbar.getPaneSnapshots?.()
      ?? (focusedSplitPaneToolbar ? [focusedSplitPaneToolbar] : [])
    const focusedSplitPaneToolbarForState = splitPaneToolbars.find((toolbar) => (
      toolbar.cellId === tabs.splitLayout.focusedCellId &&
      toolbar.tabId === tabs.activeTabId
    )) ?? null
    const toolbarTargetWebContentsId = singlePaneLayout.enabled
      ? singlePaneLayout.targetWebContentsId
      : focusedSplitPaneToolbarForState?.tabId ?? tabs.activeTabId
    const toolbarTarget = toolbarTargetWebContentsId === null
      ? null
      : tabs.tabs.find((tab) => tab.tabId === toolbarTargetWebContentsId) ?? null
    const paneSurfacePresentation = this.environment.paneSurfaces.getPresentation(toolbarTarget)
    const state = selectNativeBrowserShellState({
      agentControlIds: new Map(tabs.tabs.flatMap((tab) => {
        const id = agentTabsOwnershipStore.controlId(tab.tabId)
        return id ? [[tab.tabId, id] as const] : []
      })),
      workspaceRevision: tabs.workspaceRevision,
      nativeRevision: tabs.nativeRevision,
      nativeLayoutRevision: tabs.nativeLayoutRevision,
      shellId: this.environment.getShellId(),
      profileName: currentProfile?.name || 'Profile',
      spaces: projectProfileSpaces(this.environment.profiles.getSnapshot().profiles ?? [], currentProfile?.id ?? null),
      accentColor: resolveProfileColor(currentProfile).hex,
      dark: appearance.resolvedTheme === 'dark',
      privateWindow: currentProfile?.offTheRecord === true,
      chatTextColor: chatTextColor(appearance.resolvedTheme === 'dark', currentProfile?.offTheRecord === true),
      sidebarCollapsed: this.environment.sidebarPresentation.getSnapshot().collapsed,
      activeTabId: tabs.activeTabId,
      legacySidebarWidth: this.sidebarWidth,
      sidebarMinimumWidth: this.sidebarMinimumWidth,
      contentFullscreenWebContentsId: this.environment.contentFullscreen.getSnapshot(),
      browserContentHidden: false,
      singlePaneLayout,
      splitPaneToolbars,
      addressBarPresentation: {
        tabId: toolbarTargetWebContentsId,
        ...paneSurfacePresentation.addressBar,
      },
      nativeSplitControlEnabled: binding.nativeSplitControlEnabled,
      downloadsPresentation: (() => {
        const downloads = this.environment.downloads?.getSnapshot()
        return {
          visible: downloads?.shouldShowDownloadsButton ?? false,
          showProgress: downloads?.showDownloadProgress ?? false,
          progress: downloads?.downloadProgress ?? 0,
          progressCompletionMs: downloads?.downloadProgressCompletionMs ?? 0,
          shimmering: downloads?.isDownloadIconShimmering ?? false,
        }
      })(),
      updatePresentation: this.environment.updates?.getSnapshot(),
      bookmarkBar: this.environment.bookmarkBar.getSnapshot(),
      tabs: tabs.tabs,
      tabGroupSections: tabs.tabGroupSections,
      projectsById: chatShell.projectsById,
      splitLayout: tabs.splitLayout,
      legacyCollapsedSectionIds: this.legacyCollapsedSectionIds,
      resolveFavicon: this.environment.resolveFavicon,
    })
    const omniboxTargetId = state.singlePaneLayout.enabled
      ? state.singlePaneLayout.targetWebContentsId
      : focusedSplitPaneToolbarForState?.tabId ?? null
    const omniboxTarget = omniboxTargetId === null
      ? null
      : tabs.tabs.find((tab) => tab.tabId === omniboxTargetId) ?? null
    const omniboxWebContents = omniboxTargetId === null
      ? null
      : tabs.getWebContentsById(omniboxTargetId) as OmniboxCapableWebContents | null
    const emptyWindow = tabs.tabs.length === 0 && state.activeTabId === null
      && !state.singlePaneLayout.enabled && state.singlePaneLayout.targetWebContentsId === null
      && state.splitLayout.slots.length === 0 && state.splitPaneToolbars.length === 0
      && !state.contentFullscreen && !state.browserContentHidden
    const omniboxEnabled = Boolean(omniboxTarget && omniboxWebContents)
    this.environment.omnibox.update(this.omniboxSurfaceOwner, {
      createTabInGroup: this.addTabToGroupRight,
      acceptsFocusRequests: omniboxEnabled,
      activeTabId: omniboxEnabled ? omniboxTargetId : null,
      blurAddressInput: () => {},
      currentUrl: omniboxTarget?.url ?? '',
      displaySubtitle: paneSurfacePresentation.addressBar.displaySubtitle,
      displayTitle: paneSurfacePresentation.addressBar.displayTitle,
      enabled: omniboxEnabled || emptyWindow,
      emptyWindow,
      focusFallback: () => false,
      nativeTargetCellId: focusedSplitPaneToolbarForState?.cellId ?? null,
      sourceNativeLayoutRevision: state.nativeLayoutRevision,
      webContents: omniboxWebContents,
    })
    const actions: NativeBrowserShellApplicationActions = {
      ...tabs,
      ...this.environment.projectCommands,
      addTabToGroupRight: this.addTabToGroupRight,
      getFinderTargetState: this.environment.chatShell.getFinderTargetState,
      handleClearTabs: this.handleClearTabs,
      projectsById: chatShell.projectsById,
    }
    this.runtimeBinding = {
      ...binding,
      actions,
      state,
    }
    const sessionBinding: NativeBrowserShellSessionBinding = {
      onIntent: this.dispatch,
      onUnavailable: binding.onUnavailable,
      onWillHide: this.willHide,
      state,
    }
    this.session.update(sessionBinding)
  }

  private setSidebarWidth(rawWidth: number): void {
    const width = clampSidebarWidth(rawWidth, this.sidebarMinimumWidth)
    if (width === this.sidebarWidth) return
    this.sidebarWidth = width
    this.publish()
  }

  private readonly handleSidebarPresentationChange = (): void => {
    this.publish()
  }

  private readonly openDownloadsPage = (): void => {
    const actions = this.runtimeBinding?.actions
    if (!actions) return
    void actions.addTab(CHROME_DOWNLOADS_URL)
  }

  private currentRuntimeBinding(): NativeBrowserShellApplicationRuntimeBinding {
    if (!this.runtimeBinding) throw new Error('The native browser shell application is not bound.')
    return {
      ...this.runtimeBinding,
      actions: { ...this.runtimeBinding.actions, splitTabWithNewTab: this.splitWithSearch },
    }
  }

  // Native-sidebar product policy only: the existing atomic split operation
  // still owns creation, selection, membership, and the accepted snapshot.
  private readonly splitWithSearch: NativeBrowserShellApplicationRuntimeBinding['actions']['splitTabWithNewTab'] = async (
    direction = 'right', options = {},
  ) => {
    const binding = this.runtimeBinding
    if (!binding || !this.active) return null
    const snapshot = binding.tabsSource.getSnapshot()
    if ((options.expectedRevision !== undefined && options.expectedRevision !== snapshot.nativeRevision) ||
      (options.expectedLayoutRevision !== undefined && options.expectedLayoutRevision !== snapshot.nativeLayoutRevision)) return null
    const anchorTabId = options.anchorTabId ?? snapshot.activeTabId
    if (anchorTabId === null) return null
    const id = await binding.actions.splitTabWithUrl('about:blank', direction, { anchorTabId })
    if (id !== null && this.active && this.runtimeBinding?.tabsSource === binding.tabsSource) {
      const cancel = captureSplitPlaceholderCancellation(binding.tabsSource, id, anchorTabId)
      // Publish the accepted target before acquiring the picker lease. The
      // command acknowledges creation, not the entire picker interaction.
      this.refreshTabsAndPublish()
      void this.environment.omnibox.activateForSplit(this.omniboxSurfaceOwner, id, cancel)
        .catch((error) => console.error('[native-browser-shell] split picker failed', error))
    }
    return id
  }
}

let windowNativeBrowserShellApplicationController: NativeBrowserShellApplicationController | null = null

export function getWindowNativeBrowserShellApplicationController(): NativeBrowserShellApplicationController {
  if (!windowNativeBrowserShellApplicationController) {
    windowNativeBrowserShellApplicationController = new NativeBrowserShellApplicationController()
  }
  return windowNativeBrowserShellApplicationController
}
