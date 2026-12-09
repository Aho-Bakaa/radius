import {
  normalizeBrowserShellTabSessionSnapshot,
  type BrowserShellPersistedTabLayoutNode,
  type BrowserShellTabSessionSnapshot,
} from './tab-session'

export const GETTING_STARTED_TAB_GROUP_NAME = 'Getting Started'

export const GETTING_STARTED_TAB_URLS = [
  'https://radius.computer/getting-started',
  'https://radius.computer/docs',
  'https://x.com/radius_browser',
  'https://www.linkedin.com/company/radiusbrowser',
] as const

const GETTING_STARTED_GROUP_ID = 'radius-getting-started'
const GETTING_STARTED_TAB_ID_PREFIX = 'radius-getting-started-tab'

function uniqueId(base: string, usedIds: ReadonlySet<string>): string {
  if (!usedIds.has(base)) return base
  let suffix = 2
  while (usedIds.has(`${base}-${suffix}`)) suffix += 1
  return `${base}-${suffix}`
}

function collectLayoutNodeIds(
  node: BrowserShellPersistedTabLayoutNode,
  ids: Set<string>,
): void {
  ids.add(node.id)
  if (node.kind === 'split') {
    for (const child of node.children) collectLayoutNodeIds(child, ids)
  }
}

export function withGettingStartedTabGroup(
  snapshot: BrowserShellTabSessionSnapshot | null = null,
  createdAt = Date.now(),
): BrowserShellTabSessionSnapshot {
  const existingTabs = snapshot?.tabs ?? []
  const existingGroups = snapshot?.groups ?? []
  const usedTabIds = new Set(existingTabs.map((tab) => tab.id))
  const usedGroupIds = new Set(existingGroups.map((group) => group.id))
  const groupId = uniqueId(GETTING_STARTED_GROUP_ID, usedGroupIds)
  const tabIds = GETTING_STARTED_TAB_URLS.map((_url, index) => {
    const tabId = uniqueId(`${GETTING_STARTED_TAB_ID_PREFIX}-${index + 1}`, usedTabIds)
    usedTabIds.add(tabId)
    return tabId
  })
  const groupMetadata = {
    radius: {
      group: {
        id: groupId,
        name: GETTING_STARTED_TAB_GROUP_NAME,
        pinned: false,
        createdAt,
      },
    },
  }
  const layout = snapshot?.layout
    ? (() => {
        const usedLayoutIds = new Set(snapshot.layout.slots.map((slot) => slot.id))
        for (const slot of snapshot.layout.slots) {
          collectLayoutNodeIds(slot.root, usedLayoutIds)
        }
        const newSlots = tabIds.map((tabId) => {
          const slotId = uniqueId(`slot-${tabId}`, usedLayoutIds)
          usedLayoutIds.add(slotId)
          const cellId = uniqueId(`cell-${tabId}`, usedLayoutIds)
          usedLayoutIds.add(cellId)
          return {
            id: slotId,
            root: {
              kind: 'leaf' as const,
              id: cellId,
              tabId,
            },
          }
        })
        return {
          slots: [...snapshot.layout.slots, ...newSlots],
          activeSlotId: newSlots[0]?.id ?? snapshot.layout.activeSlotId,
          focusedCellId: newSlots[0]?.root.id ?? snapshot.layout.focusedCellId,
        }
      })()
    : undefined
  const normalized = normalizeBrowserShellTabSessionSnapshot({
    version: 3,
    tabs: [
      ...existingTabs,
      ...GETTING_STARTED_TAB_URLS.map((url, index) => ({
        id: tabIds[index],
        url,
        groupId,
      })),
    ],
    groups: [
      ...existingGroups,
      {
        id: groupId,
        name: GETTING_STARTED_TAB_GROUP_NAME,
        collapsed: false,
        createdAt,
        tabIds,
        metadata: groupMetadata,
      },
    ],
    activeTabId: tabIds[0],
    ...(layout ? { layout } : {}),
    ...(snapshot?.window ? { window: snapshot.window } : {}),
  })

  if (!normalized) {
    throw new Error('Failed to build the Getting Started tab session')
  }
  return normalized
}
