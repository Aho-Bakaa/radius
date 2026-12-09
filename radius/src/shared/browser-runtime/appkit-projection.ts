import type { BrowserWindowModel } from './window-session'
import { nativeProductGroups } from '../tabs/native-product-groups'
import { tabTitleOverrideFromMetadata } from '../tabs/tab-title-override-metadata'
import { browserShellTabExtrasFromMetadata } from '../tabs/tab-extras'
import { tabGroupProjectContext } from '../tabs/tab-project-context'
import { buildSidebarGroupSectionMap } from '../tabs/sidebar-sections'
import { getBrowserTabFaviconsForUrl, getTerminalPageFaviconDataUri } from '../tabs/page-favicon'
import { chatTabTitleSource } from '../tabs/chat-tab-title-source'
import { CHAT_NOT_FOUND_CHROME_TITLE, DEFAULT_CHAT_CHROME_TITLE } from '../tabs/browser-tab-title'
import { toUserFacingInternalPageUrl } from '../internal-pages/urls'
import { parseRadiusCoreSurfaceUrl } from '../radius-core-surfaces'
import {
  NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
  NATIVE_BROWSER_SHELL_SIDEBAR_MINIMUM_WIDTH,
  NATIVE_BROWSER_SHELL_SIDEBAR_WIDTH,
  type NativeBrowserShellState,
  type NativeBrowserShellPaneToolbarLayout,
  type NativeBrowserShellTabSlotNode,
  type NativeBrowserShellTabGroup,
} from '../native-shell/contracts'

export interface WindowPresentation {
  shellId: string
  profileName: string
  accentColor: string
  dark: boolean
  privateWindow: boolean
  pagePopup?: boolean
  groupNameProgress?: ReadonlyMap<string, { loading: boolean; generation: number }>
  favicons?: ReadonlyMap<number, string>
  chatTitle?: (tab: BrowserWindowModel['states'][number]) => string | null
}

const emptyToolbar: NativeBrowserShellPaneToolbarLayout = {
  layoutRevision: 0, enabled: false, targetWebContentsId: null,
  bookmarksVisible: false, extensionToolbarVisible: false, extensionActions: [],
  terminalActionVisible: false, terminalActionEnabled: false,
  diffActionVisible: false, diffActionEnabled: false,
  pwaInstallActionVisible: false, pwaInstallActionEnabled: false, pwaInstallAppName: null,
  bookmarkActionVisible: false, bookmarkActionEnabled: false, bookmarkActionBookmarked: false,
  permissionPromptHost: null, permissionPromptId: null, permissionPromptKind: null,
  siteMenuVisible: false, siteActionEnabled: false, siteActionMenuOpen: false, siteActionPrivateBrowsing: false,
}
function leaves(node: NativeBrowserShellTabSlotNode): Array<{ id: string; tabId: number }> {
  return node.kind === 'leaf' ? [node] : node.children.flatMap(leaves)
}

/** Resolve UI aliases and empty product groups against native-owned identities. */
export function projectNativeGroups(model: BrowserWindowModel, supplemental: NativeBrowserShellState | null,
  progress?: WindowPresentation['groupNameProgress']) {
  return nativeProductGroups(model).map(group => {
    const extra = supplemental?.tabGroups.find(value => value.id === `native-${group.nativeGroupId}` || value.id === group.id)
    const presentation: NativeBrowserShellTabGroup = {
      id: group.id, managed: group.managed === true, pinned: group.pinned === true,
      name: group.name, tabIds: group.tabIds, color: group.color, collapsed: group.collapsed,
      kind: group.kind, projectId: group.projectId, workspaceKind: group.workspaceKind,
      nativeOrderIndex: group.nativeOrderIndex,
      ...(extra?.name === group.name ? { nameLoading: extra.nameLoading, nameGeneration: extra.nameGeneration } : {}),
      ...(progress?.has(group.id) ? { nameLoading: progress.get(group.id)?.loading, nameGeneration: progress.get(group.id)?.generation } : {}),
    }
    return { nativeGroupId: group.nativeGroupId as number, presentation }
  })
}

/** Workspace ancestry comes from native metadata. Adapters may supply only
 * collapsed presentation, never foreign group membership or folder paths. */
export function projectNativeSections(model: BrowserWindowModel, supplemental: NativeBrowserShellState | null) {
  const groups = nativeProductGroups(model)
  const projectsById = Object.fromEntries(groups.flatMap(group => {
    const extras = model.states.filter(tab => group.tabIds.includes(tab.id))
      .map(tab => browserShellTabExtrasFromMetadata(tab.metadata))
      .find(extras => extras?.projectPath)
    const project = tabGroupProjectContext(group, extras).groupProject
    return group.projectId && project ? [[group.projectId, { id: group.projectId, rootPath: project.projectPath,
      label: project.projectLabel ?? group.name, kind: project.workspaceKind, sourceProjectPath: project.sourceProjectPath }]] : []
  }))
  const map = buildSidebarGroupSectionMap({ groups, projectsById })
  return [...new Map([...map.values()].map(section => [section.id, {
    id: section.id, title: section.title ?? '', rootPath: section.rootPath, groupIds: [...section.groupIds],
    collapsed: supplemental?.tabSections.find(value => value.id === section.id)?.collapsed ?? false,
  }])).values()]
}

/** Presentation only. Even a stale/racing UI cannot replace native topology. */
export function projectAppKitWindow(model: BrowserWindowModel, presentation: WindowPresentation,
  revision: number, supplemental: NativeBrowserShellState | null = null): NativeBrowserShellState {
  const states = new Map(model.states.map(tab => [tab.id, tab]))
  const address = (tabId: number | null) => {
    const tab = tabId === null ? undefined : states.get(tabId)
    const extra = supplemental?.addressBarPresentation.tabId === tabId ? supplemental.addressBarPresentation : null
    return {
      displayTitle: null, displaySubtitle: null, displayPathLabel: null, displayPathLabelTrailingSlash: false,
      zoomPercent: null, zoomSequence: null, zoomCommand: null, zoomOccurredAtMs: null,
      ...extra, tabId, url: tab?.url ?? '', loading: Boolean(tab?.loading), loadProgress: tab?.loadProgress ?? 0,
    }
  }
  const slot = model.layout.slots.find(slot => slot.id === model.layout.activeSlotId)
  const visible = slot ? leaves(slot.root) : []
  const single = visible.length === 1 ? visible[0].tabId : null
  const { groupNameProgress, favicons, chatTitle, ...chromePresentation } = presentation
  const nativeGroups = projectNativeGroups(model, supplemental, groupNameProgress)
  return {
    sidebarCollapsed: false, sidebarWidth: NATIVE_BROWSER_SHELL_SIDEBAR_WIDTH,
    sidebarMinimumWidth: NATIVE_BROWSER_SHELL_SIDEBAR_MINIMUM_WIDTH,
    contentFullscreen: false, contentFullscreenWebContentsId: null, browserContentHidden: false,
    projectsCollapsed: false,
    downloadsPresentation: { visible: false, showProgress: false, progress: 0, progressCompletionMs: 0, shimmering: false },
    updatePresentation: { visible: false, busy: false, label: 'Update', tooltip: '' },
    bookmarkBar: { revision: 0, visibility: 'never', items: [] },
    ...supplemental, ...chromePresentation,
    pagePopup: presentation.pagePopup === true,
    nativeSplitControlEnabled: presentation.pagePopup !== true && (supplemental?.nativeSplitControlEnabled ?? true),
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION, revision,
    nativeRevision: model.revision, nativeLayoutRevision: model.layoutRevision,
    activeTabId: model.activeTabId, splitLayout: model.layout,
    addressBarPresentation: address(model.activeTabId),
    singlePaneLayout: {
      ...emptyToolbar, ...(supplemental?.singlePaneLayout.targetWebContentsId === single ? supplemental.singlePaneLayout : {}),
      ...(presentation.pagePopup ? { bookmarksVisible: false } : {}),
      layoutRevision: revision, enabled: single !== null, targetWebContentsId: single,
    },
    splitPaneToolbars: visible.length < 2 ? [] : visible.map(leaf => ({
      ...emptyToolbar, presentationRevision: revision, viewportHostingEligible: true,
      extensionActions: [],
      closeSplitVisible: true, closeSplitEnabled: true, trailingExtensionActionCount: 0,
      trailingTerminalActionVisible: false, trailingDiffActionVisible: false, trailingCloseSplitVisible: true,
      ...supplemental?.splitPaneToolbars.find(toolbar => toolbar.tabId === leaf.tabId && toolbar.cellId === leaf.id),
      splitActionVisible: presentation.pagePopup !== true, splitActionEnabled: presentation.pagePopup !== true,
      layoutRevision: revision, cellId: leaf.id, tabId: leaf.tabId, addressBarPresentation: address(leaf.tabId),
    })),
    tabs: model.ids.map(tabId => {
      const tab = states.get(tabId)
      const extra = supplemental?.tabs.find(tab => tab.tabId === tabId)
      const surface = parseRadiusCoreSurfaceUrl(tab?.url)?.surfaceName
      const rendererTitle = extra && (surface === 'chat' || surface === 'terminal')
        && extra.url === toUserFacingInternalPageUrl(tab?.url) ? extra.title.trim() || null : null
      const terminalTitle = surface === 'terminal' || extra?.terminalTitleActive ? rendererTitle : null
      const savedTitle = tab && surface === 'chat' ? chatTitle?.(tab) : null
      const liveChatTitle = surface === 'chat' && rendererTitle !== DEFAULT_CHAT_CHROME_TITLE
        && rendererTitle !== CHAT_NOT_FOUND_CHROME_TITLE ? rendererTitle : null
      const title = tabTitleOverrideFromMetadata(tab?.metadata) ?? terminalTitle ?? liveChatTitle ?? savedTitle
        ?? rendererTitle ?? (chatTabTitleSource(tab?.url, tab?.metadata)?.defaultTitle || tab?.title || tab?.url || 'New Tab')
      const theme = presentation.dark ? 'dark' : 'light'
      const image = favicons?.get(tabId)
      const candidates = image ? [image] : extra?.url === tab?.url ? extra?.favicons : tab?.favicons
      const icons = tab?.url?.startsWith('radius://terminal/')
        ? [getTerminalPageFaviconDataUri(theme)]
        : getBrowserTabFaviconsForUrl(tab?.url, candidates, undefined, extra?.faviconStatus, undefined, undefined, theme)
      return {
        ...extra,
        tabId, title, url: tab?.url ?? '',
        active: model.activeTabId === tabId, pinned: Boolean(tab?.pinned), loading: Boolean(tab?.loading),
        canGoBack: Boolean(tab?.canGoBack), canGoForward: Boolean(tab?.canGoForward),
        audible: Boolean(tab?.audible), muted: Boolean(tab?.muted),
        favicons: icons.filter(icon => icon.startsWith('data:image/')),
      }
    }),
    tabGroups: [...nativeGroups.map(group => group.presentation),
      ...(supplemental?.tabGroups.filter(group => group.tabIds.length === 0 && group.managed
        && !group.id.startsWith('native-') && !nativeGroups.some(native => native.presentation.id === group.id)) ?? [])],
    tabSections: projectNativeSections(model, supplemental),
  }
}
