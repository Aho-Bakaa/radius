import type { BrowserWindowModel } from './window-session'
import { nativeProductGroups } from '../tabs/native-product-groups'
import { tabTitleOverrideFromMetadata } from '../tabs/tab-title-override-metadata'
import { browserShellTabExtrasFromMetadata, type BrowserShellTabExtras } from '../tabs/tab-extras'
import type { TabGroup } from '../tabs/tab-group-observation'
import { tabGroupProjectContext } from '../tabs/tab-project-context'
import { buildSidebarGroupSectionMap } from '../tabs/sidebar-sections'
import {
  CHAT_PAGE_CONVERSATION_DARK_FAVICON_DATA_URI,
  CHAT_PAGE_CONVERSATION_FAVICON_DATA_URI,
  getBrowserTabFaviconsForUrl,
  getChatPageConversationFaviconDataUri,
  getTerminalPageFaviconDataUri,
} from '../tabs/page-favicon'
import { toUserFacingInternalPageUrl } from '../internal-pages/urls'
import { parseRadiusCoreSurfaceUrl } from '../radius-core-surfaces'
import {
  NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
  NATIVE_BROWSER_SHELL_SIDEBAR_MINIMUM_WIDTH,
  NATIVE_BROWSER_SHELL_SIDEBAR_WIDTH,
  type NativeBrowserShellState,
  type NativeBrowserShellPaneToolbarLayout,
  type NativeBrowserShellSplitPaneToolbar,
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

function firstMatchMap<T, K>(items: readonly T[] | undefined, getKey: (item: T) => K): Map<K, T> {
  const map = new Map<K, T>()
  if (!items) return map
  for (const item of items) {
    const key = getKey(item)
    if (!map.has(key)) map.set(key, item)
  }
  return map
}

function firstIndexedGroupMap(
  tabGroups: readonly NativeBrowserShellTabGroup[] | undefined,
): Map<string, { group: NativeBrowserShellTabGroup; index: number }> {
  const byId = new Map<string, { group: NativeBrowserShellTabGroup; index: number }>()
  if (!tabGroups) return byId
  for (let index = 0; index < tabGroups.length; index++) {
    const group = tabGroups[index]
    if (!byId.has(group.id)) byId.set(group.id, { group, index })
  }
  return byId
}

function firstToolbarMatchMap(
  toolbars: readonly NativeBrowserShellSplitPaneToolbar[] | undefined,
): Map<number, Map<string, NativeBrowserShellSplitPaneToolbar>> {
  const byTabId = new Map<number, Map<string, NativeBrowserShellSplitPaneToolbar>>()
  if (!toolbars) return byTabId
  for (const toolbar of toolbars) {
    let byCellId = byTabId.get(toolbar.tabId)
    if (!byCellId) {
      byCellId = new Map<string, NativeBrowserShellSplitPaneToolbar>()
      byTabId.set(toolbar.tabId, byCellId)
    }
    if (!byCellId.has(toolbar.cellId)) byCellId.set(toolbar.cellId, toolbar)
  }
  return byTabId
}

function projectNativeGroupsFrom(
  groups: readonly TabGroup[],
  supplemental: NativeBrowserShellState | null,
  progress?: WindowPresentation['groupNameProgress'],
) {
  const supplementalGroupsById = firstIndexedGroupMap(supplemental?.tabGroups)
  return groups.map(group => {
    const nativeMatch = supplementalGroupsById.get(`native-${group.nativeGroupId}`)
    const idMatch = supplementalGroupsById.get(group.id)
    const extra = nativeMatch && idMatch
      ? (nativeMatch.index <= idMatch.index ? nativeMatch.group : idMatch.group)
      : (nativeMatch?.group ?? idMatch?.group)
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

function projectNativeSectionsFrom(
  groups: readonly TabGroup[],
  model: BrowserWindowModel,
  supplemental: NativeBrowserShellState | null,
) {
  const groupsByTabId = new Map<number, TabGroup[]>()
  for (const group of groups) {
    for (const tabId of group.tabIds) {
      const list = groupsByTabId.get(tabId)
      if (list) list.push(group)
      else groupsByTabId.set(tabId, [group])
    }
  }
  const firstProjectExtrasByGroup = new Map<TabGroup, BrowserShellTabExtras>()
  for (const tab of model.states) {
    const matchingGroups = groupsByTabId.get(tab.id)
    if (!matchingGroups) continue
    const extras = browserShellTabExtrasFromMetadata(tab.metadata)
    if (!extras?.projectPath) continue
    for (const group of matchingGroups) {
      if (!firstProjectExtrasByGroup.has(group)) firstProjectExtrasByGroup.set(group, extras)
    }
  }
  const projectsById = Object.fromEntries(groups.flatMap(group => {
    const project = tabGroupProjectContext(group, firstProjectExtrasByGroup.get(group)).groupProject
    return group.projectId && project ? [[group.projectId, { id: group.projectId, rootPath: project.projectPath,
      label: project.projectLabel ?? group.name, kind: project.workspaceKind, sourceProjectPath: project.sourceProjectPath }]] : []
  }))
  const supplementalSectionsById = firstMatchMap(supplemental?.tabSections, section => section.id)
  const map = buildSidebarGroupSectionMap({ groups, projectsById })
  return [...new Map([...map.values()].map(section => [section.id, {
    id: section.id, title: section.title ?? '', rootPath: section.rootPath, groupIds: [...section.groupIds],
    collapsed: supplementalSectionsById.get(section.id)?.collapsed ?? false,
  }])).values()]
}

/** Resolve UI aliases and empty product groups against native-owned identities. */
export function projectNativeGroups(model: BrowserWindowModel, supplemental: NativeBrowserShellState | null,
  progress?: WindowPresentation['groupNameProgress']) {
  return projectNativeGroupsFrom(nativeProductGroups(model), supplemental, progress)
}

/** Workspace ancestry comes from native metadata. Adapters may supply only
 * collapsed presentation, never foreign group membership or folder paths. */
export function projectNativeSections(model: BrowserWindowModel, supplemental: NativeBrowserShellState | null) {
  return projectNativeSectionsFrom(nativeProductGroups(model), model, supplemental)
}

/** Presentation only. Even a stale/racing UI cannot replace native topology. */
export function projectAppKitWindow(model: BrowserWindowModel, presentation: WindowPresentation,
  revision: number, supplemental: NativeBrowserShellState | null = null): NativeBrowserShellState {
  const states = new Map(model.states.map(tab => [tab.id, tab]))
  const supplementalTabsById = firstMatchMap(supplemental?.tabs, tab => tab.tabId)
  const supplementalToolbarsByTab = firstToolbarMatchMap(supplemental?.splitPaneToolbars)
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
  const { groupNameProgress, favicons, ...chromePresentation } = presentation
  const groups = nativeProductGroups(model)
  const nativeGroups = projectNativeGroupsFrom(groups, supplemental, groupNameProgress)
  const nativeGroupIds = new Set(nativeGroups.map(group => group.presentation.id))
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
      ...supplementalToolbarsByTab.get(leaf.tabId)?.get(leaf.id),
      splitActionVisible: presentation.pagePopup !== true, splitActionEnabled: presentation.pagePopup !== true,
      layoutRevision: revision, cellId: leaf.id, tabId: leaf.tabId, addressBarPresentation: address(leaf.tabId),
    })),
    tabs: model.ids.map(tabId => {
      const tab = states.get(tabId)
      const extra = supplementalTabsById.get(tabId)
      // TODO: Resolve titles from saved conversation labels and terminal session state in main
      // so restored Spaces can display them before their renderer attaches.
      const surfaceExtra = extra && extra.url === toUserFacingInternalPageUrl(tab?.url) ? extra : undefined
      const surface = surfaceExtra ? parseRadiusCoreSurfaceUrl(tab?.url)?.surfaceName : null
      const surfaceTitle = (surface === 'chat' || surface === 'terminal') ? surfaceExtra?.title.trim() : null
      const title = tabTitleOverrideFromMetadata(tab?.metadata) ?? (surfaceTitle || tab?.title || tab?.url || 'New Tab')
      const theme = presentation.dark ? 'dark' : 'light'
      // The renderer knows whether an idle chat has messages. Keep its bubble
      // in the native window's theme when the unread status clears.
      const chatFaviconOverride = surface === 'chat' && !surfaceExtra?.faviconStatus &&
        surfaceExtra?.favicons.some(icon => icon === CHAT_PAGE_CONVERSATION_FAVICON_DATA_URI ||
          icon === CHAT_PAGE_CONVERSATION_DARK_FAVICON_DATA_URI)
        ? getChatPageConversationFaviconDataUri(theme)
        : undefined
      const image = favicons?.get(tabId)
      const candidates = image ? [image] : extra?.url === tab?.url ? extra?.favicons : tab?.favicons
      const icons = tab?.url?.startsWith('radius://terminal/')
        ? [getTerminalPageFaviconDataUri(theme)]
        : getBrowserTabFaviconsForUrl(tab?.url, candidates, undefined, extra?.faviconStatus, undefined, chatFaviconOverride, theme)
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
        && !group.id.startsWith('native-') && !nativeGroupIds.has(group.id)) ?? [])],
    tabSections: projectNativeSectionsFrom(groups, model, supplemental),
  }
}
