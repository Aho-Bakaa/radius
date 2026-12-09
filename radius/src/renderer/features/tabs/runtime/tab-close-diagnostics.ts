import type { NativeBrowserShellState } from '@shared/native-shell/contracts'
import type { TabSlotsState, TabSlotNode } from '../lib/tab-slots'
import type { WorkspaceSnapshot, WorkspaceCloseOutcome } from '../workspace/tab-workspace-model'

const MAX_ITEMS = 80
const MAX_ATTEMPTS = 20

// Explicit projections omit page titles, URLs, navigation history, restore tokens,
// and arbitrary native metadata. Renderer group IDs can encode project paths;
// nativeTabCloseFailureEvent replaces them with report-local aliases before sending.
export function summarizeCloseLayout(layout: TabSlotsState) {
  let remaining = MAX_ITEMS
  const node = (value: TabSlotNode): unknown => {
    if (--remaining < 0) return { truncated: true }
    if (value.kind === 'leaf') return { kind: value.kind, id: value.id, tabId: value.tabId }
    const children: unknown[] = []
    for (const child of value.children) {
      if (remaining <= 0) break
      children.push(node(child))
    }
    return {
      kind: value.kind, id: value.id, axis: value.axis,
      sizes: value.sizes?.slice(0, MAX_ITEMS), children,
      truncated: children.length < value.children.length,
    }
  }
  return {
    activeSlotId: layout.activeSlotId,
    focusedCellId: layout.focusedCellId,
    slotCount: layout.slots.length,
    slots: layout.slots.slice(0, MAX_ITEMS).map((slot) => ({ id: slot.id, root: node(slot.root) })),
  }
}

export function summarizeCloseWorkspace(snapshot: WorkspaceSnapshot) {
  return {
    workspaceRevision: snapshot.workspaceRevision,
    nativeRevision: snapshot.nativeRevision,
    nativeLayoutRevision: snapshot.nativeLayoutRevision,
    activeTabId: snapshot.activeTabId,
    tabCount: snapshot.orderedTabIds.length,
    orderedTabIds: snapshot.orderedTabIds.slice(0, MAX_ITEMS),
    displayTabIds: snapshot.displayTabIds.slice(0, MAX_ITEMS),
  }
}

export function summarizeCloseShell(state: NativeBrowserShellState, targetTabIds: readonly number[] = []) {
  const targets = new Set(targetTabIds)
  return {
    revision: state.revision,
    nativeRevision: state.nativeRevision,
    nativeLayoutRevision: state.nativeLayoutRevision,
    activeTabId: state.activeTabId,
    tabCount: state.tabs.length,
    tabsTruncated: state.tabs.length > MAX_ITEMS,
    targets: state.tabs.flatMap((tab, index) => targets.has(tab.tabId) ? [{
      tabId: tab.tabId, index, active: tab.active, pinned: tab.pinned, loading: tab.loading,
      pageKind: closePageKind(tab.url),
      groupIds: state.tabGroups.filter((group) => group.tabIds.includes(tab.tabId))
        .slice(0, MAX_ITEMS).map((group) => group.id),
    }] : []).slice(0, MAX_ITEMS),
    tabs: state.tabs.slice(0, MAX_ITEMS).map((tab) => ({
      tabId: tab.tabId, active: tab.active, pinned: tab.pinned,
      loading: tab.loading, audible: tab.audible, muted: tab.muted,
    })),
    groups: state.tabGroups.slice(0, MAX_ITEMS).map((group) => ({
      id: group.id, tabIds: group.tabIds.slice(0, MAX_ITEMS),
      collapsed: group.collapsed, pinned: group.pinned, managed: group.managed,
      kind: group.kind, workspaceKind: group.workspaceKind,
    })),
    layout: summarizeCloseLayout(state.splitLayout),
  }
}

function closePageKind(url: string): string {
  if (url.startsWith('radius://')) return url.split(/[/?#]/)[2] ?? 'radius'
  return url.match(/^([a-z-]+):/i)?.[1] ?? 'unknown'
}

export function summarizeCloseHandles(handles: readonly ElectronWebContents[] | null) {
  return handles?.slice(0, MAX_ITEMS).map((handle) => {
    try {
      return {
        webContentsId: handle.id,
        browserTabId: handle.browserTabId,
        browserWindowId: handle.browserWindowId,
        destroyed: handle.isDestroyed,
        pageKind: closePageKind(handle.url),
      }
    } catch {
      // Native handles can disappear between resolution and inspection. A
      // diagnostic read must never turn an otherwise valid close into a failure.
      return { unavailable: true }
    }
  })
}

export function readNativeCloseDiagnostics(
  readSnapshot: () => BrowserShellElectronWebContentsCurrentWindowSnapshot,
  targetTabIds: readonly number[],
) {
  const capturedAt = Date.now()
  try {
    const snapshot = readSnapshot()
    const targets = new Set(targetTabIds)
    return {
      capturedAt,
      revision: snapshot.revision,
      layoutRevision: snapshot.layoutRevision,
      membershipComplete: snapshot.membershipComplete,
      activeTabId: snapshot.activeTabId,
      tabCount: snapshot.ids.length,
      orderedTabIds: snapshot.ids.slice(0, MAX_ITEMS),
      targets: snapshot.states.filter((state) => targets.has(state.id)).slice(0, MAX_ITEMS).map((state) => ({
        id: state.id, index: snapshot.ids.indexOf(state.id),
        browserTabId: state.browserTabId, browserWindowId: state.browserWindowId,
        groupId: state.groupId, pinned: state.pinned, highlighted: state.highlighted,
        materialized: state.materialized, discarded: state.discarded, frozen: state.frozen,
        ready: state.ready, loading: state.loading, boundToViewport: state.boundToViewport,
        viewportVisible: state.viewportVisible, pageVisible: state.pageVisible,
      })),
      layout: summarizeCloseLayout(snapshot.layout),
    }
  } catch (error) {
    return { capturedAt, error: closeDiagnosticError(error) }
  }
}

/**
 * Whether the fork's current-window tab strip still lists the tab. `null` means the fork
 * could not answer: the read threw, or the id list is incomplete and cannot prove absence.
 */
export function nativeWindowListsTab(
  readSnapshot: () => BrowserShellElectronWebContentsCurrentWindowSnapshot,
  tabId: number,
): boolean | null {
  try {
    const snapshot = readSnapshot()
    if (snapshot.ids.includes(tabId)) return true
    return snapshot.membershipComplete ? false : null
  } catch {
    return null
  }
}

export function closeDiagnosticError(error: unknown) {
  const clean = (value: string) => value
    .replace(/(?:https?|file):\/\/[^\s)]+/gi, '[redacted-url]')
    .slice(0, 4_000)
  return error instanceof Error
    ? { name: error.name, message: clean(error.message), stack: clean(error.stack ?? '') }
    : { name: 'NonError', message: clean(String(error)) }
}

export function summarizeCloseOutcome(outcome: WorkspaceCloseOutcome | null) {
  if (!outcome) return null
  const result = outcome.closeResult
  return {
    acceptedRevision: result.acceptedRevision,
    acceptedLayoutRevision: result.acceptedLayoutRevision,
    activeTabId: result.activeTabId,
    closedTabIds: result.closedTabIds.slice(0, MAX_ITEMS),
    blockedTabIds: result.blockedTabIds.slice(0, MAX_ITEMS),
    results: Object.entries(result.results ?? {}).slice(0, MAX_ITEMS).map(([tabId, value]) => ({
      tabId: Number(tabId), closed: value.closed,
      reason: value.reason ? closeDiagnosticError(value.reason).message.slice(0, 256) : undefined,
    })),
    timing: result.timing,
    snapshotDeferred: result.snapshotDeferred,
    plannedSuccessorTabId: outcome.plannedSuccessorTabId,
    lastTabDisposition: outcome.lastTabDisposition,
    after: summarizeCloseWorkspace(outcome.snapshot),
  }
}

export type TabCloseAttemptDiagnostic = {
  sequence: number
  startedAt: number
  durationMs?: number
  path: string
  tabIds: readonly number[]
  closingTabIds: readonly number[]
  expectedRevision?: number
  expectedLayoutRevision?: number
  phase: string
  status: string
  before?: ReturnType<typeof summarizeCloseWorkspace>
  result?: ReturnType<typeof summarizeCloseOutcome>
  error?: ReturnType<typeof closeDiagnosticError>
  handles?: ReturnType<typeof summarizeCloseHandles>
  ownerChanged?: boolean
}

export class TabCloseDiagnostics {
  private attempts: TabCloseAttemptDiagnostic[] = []
  sequence = 0

  begin(input: Omit<TabCloseAttemptDiagnostic, 'sequence' | 'startedAt' | 'phase' | 'status'>) {
    const attempt: TabCloseAttemptDiagnostic = {
      ...input,
      tabIds: input.tabIds.slice(0, MAX_ITEMS),
      closingTabIds: input.closingTabIds.slice(0, MAX_ITEMS),
      sequence: ++this.sequence, startedAt: Date.now(), phase: 'start', status: 'pending',
    }
    this.attempts.push(attempt)
    this.attempts = this.attempts.slice(-MAX_ATTEMPTS)
    return attempt
  }

  finish(attempt: TabCloseAttemptDiagnostic, status: string): void {
    attempt.status = status
    attempt.durationMs = Date.now() - attempt.startedAt
    // A long-running close may have fallen out of the recent-start ring. Put
    // its result back so its eventual popup still includes the actual failure.
    if (!this.attempts.includes(attempt)) {
      this.attempts.push(attempt)
      this.attempts = this.attempts.slice(-MAX_ATTEMPTS)
    }
  }

  snapshot(): TabCloseAttemptDiagnostic[] {
    // Detached at acknowledgement time, before overlapping requests can finish.
    return JSON.parse(JSON.stringify(this.attempts)) as TabCloseAttemptDiagnostic[]
  }
}

export const rendererTabCloseDiagnostics = new TabCloseDiagnostics()
