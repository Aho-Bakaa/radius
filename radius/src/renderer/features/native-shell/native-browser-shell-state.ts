import type { BrowserTab } from '@renderer/features/tabs/runtime/browser-tab-model'
import type { AgentTabOwnership } from '@shared/tabs/agent-tabs'
import { getBrowserTabChromeTitle } from '@renderer/features/tabs/lib/browser-tab-title'
import { resolveBrowserUpdatePresentation } from '@shared/updates/presentation'
import type { TabGroup } from '@renderer/features/tabs/groups/tab-groups'
import type { TabSlotNode, TabSlotsState } from '@renderer/features/tabs/lib/tab-slots'
import {
  buildSidebarGroupSectionMap,
  type SidebarProjectRecordLike,
  type SidebarSectionId,
} from '@renderer/features/tabs/lib/sidebar-sections'
import {
  NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
  type NativeBrowserShellDownloadsPresentation,
  type NativeBrowserShellSplitPaneToolbar,
  type NativeBrowserShellSinglePaneLayout,
  type NativeBrowserShellAddressBarPresentation,
  type NativeBrowserShellBookmarkBarPresentation,
  type NativeBrowserShellState,
  type NativeBrowserShellTabSection,
  type NativeBrowserShellTabSlotNode,
} from '@shared/native-shell/contracts'

export interface NativeBrowserShellSnapshotInput {
  agentOwnership?: ReadonlyMap<number, AgentTabOwnership>
  agentControlIds?: ReadonlyMap<number, string>
  activeTabId: number | null
  accentColor: string
  legacyCollapsedSectionIds: ReadonlySet<SidebarSectionId>
  dark: boolean
  privateWindow?: boolean
  chatTextColor?: string
  nativeLayoutRevision: number
  nativeRevision: number
  profileName: string
  spaces?: NativeBrowserShellState['spaces']
  projectsById: Readonly<Record<string, SidebarProjectRecordLike | undefined>>
  resolveFavicon: (favicon: string | null | undefined) => string | undefined
  shellId: string
  sidebarCollapsed: boolean
  legacySidebarWidth: number
  sidebarMinimumWidth: number
  contentFullscreenWebContentsId: number | null
  browserContentHidden: boolean
  singlePaneLayout: NativeBrowserShellSinglePaneLayout
  splitPaneToolbars?: readonly NativeBrowserShellSplitPaneToolbar[]
  addressBarPresentation: NativeBrowserShellAddressBarPresentation
  nativeSplitControlEnabled: boolean
  downloadsPresentation: NativeBrowserShellDownloadsPresentation
  updatePresentation?: NativeBrowserShellState['updatePresentation']
  bookmarkBar?: NativeBrowserShellBookmarkBarPresentation
  splitLayout: TabSlotsState
  tabGroupSections: readonly TabGroup[]
  tabs: readonly BrowserTab[]
  workspaceRevision: number
}

export function nativeBrowserShellClearableTabIds(
  tabs: readonly BrowserTab[],
  tabGroups: readonly TabGroup[],
): number[] {
  const excluded = new Set<number>(tabs.filter((tab) => tab.pinned).map((tab) => tab.tabId))
  for (const group of tabGroups) {
    if (!group.pinned) continue
    for (const tabId of group.tabIds) excluded.add(tabId)
  }
  return tabs.flatMap((tab) => excluded.has(tab.tabId) ? [] : [tab.tabId])
}

export function nativeBrowserShellTabSections(input: Pick<
  NativeBrowserShellSnapshotInput,
  'legacyCollapsedSectionIds' | 'projectsById' | 'tabGroupSections'
>): NativeBrowserShellTabSection[] {
  const sectionByGroupId = buildSidebarGroupSectionMap({
    collapsedSectionIds: input.legacyCollapsedSectionIds,
    groups: input.tabGroupSections,
    projectsById: input.projectsById,
  })
  const sections: NativeBrowserShellTabSection[] = []
  const seen = new Set<string>()
  for (const group of input.tabGroupSections) {
    const section = sectionByGroupId.get(group.id)
    if (!section || seen.has(section.id)) continue
    seen.add(section.id)
    sections.push({
      id: section.id,
      title: section.title ?? group.name,
      groupIds: [...section.groupIds],
      rootPath: section.rootPath,
      collapsed: section.collapsed,
    })
  }
  return sections
}

export function toNativeBrowserShellTabSlotNode(
  node: TabSlotNode,
): NativeBrowserShellTabSlotNode {
  if (node.kind === 'leaf') return { kind: 'leaf', id: node.id, tabId: node.tabId }
  return {
    kind: 'split',
    id: node.id,
    axis: node.axis,
    children: node.children.map(toNativeBrowserShellTabSlotNode),
    ...(node.sizes ? { sizes: [...node.sizes] } : {}),
  }
}

function cloneBookmarkBarItem(
  item: NativeBrowserShellBookmarkBarPresentation['items'][number],
): NativeBrowserShellBookmarkBarPresentation['items'][number] {
  return {
    ...item,
    children: item.children.map(cloneBookmarkBarItem),
  }
}

/**
 * The sole renderer-side projection into AppKit's native sidebar protocol.
 * Browser structure is copied from the coherent workspace generation; this
 * function does not repair, reorder, or mutate committed tab state.
 */
export function selectNativeBrowserShellState(
  input: NativeBrowserShellSnapshotInput,
): NativeBrowserShellState {
  const contentFullscreenWebContentsId = Number.isInteger(input.contentFullscreenWebContentsId)
    && Number(input.contentFullscreenWebContentsId) > 0
    ? Number(input.contentFullscreenWebContentsId)
    : null
  const splitPaneToolbars = (input.splitPaneToolbars ?? []).map((toolbar) => ({
    ...toolbar,
    addressBarPresentation: { ...toolbar.addressBarPresentation },
    extensionActions: [...toolbar.extensionActions],
    pwaInstallAppName: toolbar.pwaInstallAppName?.trim() || null,
  }))
  return {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    revision: input.workspaceRevision,
    nativeRevision: input.nativeRevision,
    nativeLayoutRevision: input.nativeLayoutRevision,
    shellId: input.shellId,
    profileName: input.profileName || 'Profile',
    spaces: input.spaces ?? [],
    accentColor: input.accentColor,
    dark: input.dark,
    privateWindow: input.privateWindow,
    chatTextColor: input.chatTextColor,
    sidebarCollapsed: input.sidebarCollapsed,
    activeTabId: input.activeTabId,
    sidebarWidth: input.legacySidebarWidth,
    sidebarMinimumWidth: input.sidebarMinimumWidth,
    contentFullscreen: contentFullscreenWebContentsId !== null,
    contentFullscreenWebContentsId,
    browserContentHidden: input.browserContentHidden,
    singlePaneLayout: {
      ...input.singlePaneLayout,
      extensionActions: [...(input.singlePaneLayout.extensionActions ?? [])],
      terminalActionEnabled: Boolean(input.singlePaneLayout.terminalActionEnabled),
      diffActionEnabled: Boolean(input.singlePaneLayout.diffActionEnabled),
      pwaInstallActionEnabled: Boolean(input.singlePaneLayout.pwaInstallActionEnabled),
      pwaInstallAppName: input.singlePaneLayout.pwaInstallAppName?.trim() || null,
    },
    splitPaneToolbars,
    addressBarPresentation: input.addressBarPresentation,
    nativeSplitControlEnabled: input.nativeSplitControlEnabled,
    projectsCollapsed: input.legacyCollapsedSectionIds.has('pinned-tab-groups'),
    downloadsPresentation: { ...input.downloadsPresentation },
    updatePresentation: { ...(input.updatePresentation ?? resolveBrowserUpdatePresentation(null)) },
    bookmarkBar: input.bookmarkBar
      ? {
          ...input.bookmarkBar,
          items: input.bookmarkBar.items.map(cloneBookmarkBarItem),
        }
      : { revision: 0, visibility: 'newtab', items: [] },
    tabs: input.tabs.map((tab) => ({
      tabId: tab.tabId,
      title: getBrowserTabChromeTitle(tab),
      agentControlId: input.agentControlIds?.get(tab.tabId),
      agentOwnership: input.agentOwnership?.get(tab.tabId),
      url: tab.url,
      active: tab.tabId === input.activeTabId,
      pinned: tab.pinned,
      loading: tab.loading,
      canGoBack: tab.canGoBack,
      canGoForward: tab.canGoForward,
      audible: tab.audible,
      muted: tab.muted,
      ...(tab.faviconStatus ? { faviconStatus: tab.faviconStatus } : {}),
      favicons: (() => {
        // Restored or navigating pages can have a saved Chromium favicon before
        // an icon URL is announced. Warmers cache those pixels under the page
        // URL too; no additional page load or network fetch is needed.
        const favicon = input.resolveFavicon(tab.favicons[0]) ?? input.resolveFavicon(tab.url)
        return favicon ? [favicon] : []
      })(),
    })),
    tabGroups: input.tabGroupSections.map((group) => ({
      id: group.id,
      name: group.name,
      ...(group.nameLoading ? { nameLoading: true } : {}),
      ...(group.nameGeneration ? { nameGeneration: group.nameGeneration } : {}),
      tabIds: [...group.tabIds],
      collapsed: group.collapsed,
      ...(group.color ? { color: group.color } : {}),
      pinned: group.pinned === true,
      ...(group.kind ? { kind: group.kind } : {}),
      managed: group.managed === true,
      ...(group.projectId ? { projectId: group.projectId } : {}),
      ...(group.workspaceKind ? { workspaceKind: group.workspaceKind } : {}),
      ...(typeof group.emptyGroupOrderIndex === 'number'
        ? { emptyGroupOrderIndex: group.emptyGroupOrderIndex }
        : {}),
      ...(typeof group.nativeOrderIndex === 'number' ? { nativeOrderIndex: group.nativeOrderIndex } : {}),
    })),
    tabSections: nativeBrowserShellTabSections(input),
    splitLayout: {
      slots: input.splitLayout.slots.map((slot) => ({
        id: slot.id,
        root: toNativeBrowserShellTabSlotNode(slot.root),
      })),
      activeSlotId: input.splitLayout.activeSlotId,
      focusedCellId: input.splitLayout.focusedCellId,
    },
  }
}
