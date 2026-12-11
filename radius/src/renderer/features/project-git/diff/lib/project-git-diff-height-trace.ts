/**
 * Height instrumentation for the diff panel: logs expected (estimate) vs
 * rendered (measured) row heights, with a per-row visual breakdown, so
 * estimate-vs-reality mismatches are attributable from a trace instead of
 * guesswork. Events go to the console AND, through the main process, to
 * radius-project-git-height-trace.jsonl (under /tmp, or the OS temp dir on
 * Windows) so they can be inspected without touching DevTools. Always on in
 * dev; packaged builds drop the file sink.
 *
 * This is diagnostic tooling, deliberately isolated from the panel: gate or
 * strip this module (its call sites are one-liners) before shipping.
 */
import { explainDiffRowHeight } from './project-git-diff-row-height'
import type { FileEntry } from './project-git-diff-panel-types'

const PROJECT_GIT_TRACE_ENABLED = import.meta.env.VITE_INSPECTOR_PROJECT_GIT_TRACE === '1'
const EMPTY_COLLAPSED_FILE_KEYS = new Set<string>()

export interface DiffRowMeasurement {
  key: string
  measuredHeight: number
  estimatedHeight: number | null
  element: HTMLElement
}

function isHeightTraceEnabled(): boolean {
  return import.meta.env.DEV || PROJECT_GIT_TRACE_ENABLED
}

export function traceDiffPanelMounted(projectPath: string): void {
  if (!isHeightTraceEnabled()) return
  logHeightTrace('panel-mounted', { projectPath })
}

/**
 * Logs an `estimate` event for every file whose expected height changed
 * since the last call, tracked through `loggedFingerprints` (pruned to the
 * live file set).
 */
export function traceDiffRowEstimates(
  files: FileEntry[],
  collapsedFileKeys: ReadonlySet<string>,
  loggedFingerprints: Map<string, string>,
): void {
  if (!isHeightTraceEnabled()) return
  const liveKeys = new Set<string>()
  for (const entry of files) {
    liveKeys.add(entry.key)
    const explanation = explainDiffRowHeight(entry, collapsedFileKeys.has(entry.key))
    const fingerprint = `${entry.load.kind}|${explanation.source}|${explanation.height}`
    if (loggedFingerprints.get(entry.key) === fingerprint) continue
    loggedFingerprints.set(entry.key, fingerprint)
    logHeightTrace('estimate', {
      path: entry.path,
      loadKind: entry.load.kind,
      source: explanation.source,
      estimated: explanation.height,
      lineRows: explanation.lineRows,
      separators: explanation.separators,
      additions: entry.additions,
      deletions: entry.deletions,
      hunkStats: entry.patchHunkStats ?? null,
    })
  }
  for (const key of Array.from(loggedFingerprints.keys())) {
    if (!liveKeys.has(key)) loggedFingerprints.delete(key)
  }
}

/** Logs a `measured` event with the estimate delta and the row breakdown. */
export function traceDiffRowMeasurement(
  files: FileEntry[],
  measurement: DiffRowMeasurement,
  collapsedFileKeys: ReadonlySet<string> = EMPTY_COLLAPSED_FILE_KEYS,
): void {
  if (!isHeightTraceEnabled()) return
  const entry = files.find((file) => file.key === measurement.key)
  const explanation = entry ? explainDiffRowHeight(entry, collapsedFileKeys.has(entry.key)) : null
  const delta = measurement.estimatedHeight !== null
    ? round1(measurement.measuredHeight - measurement.estimatedHeight)
    : null
  logHeightTrace('measured', {
    path: entry?.path ?? measurement.key,
    loadKind: entry?.load.kind,
    source: explanation?.source,
    estimated: measurement.estimatedHeight,
    measured: round1(measurement.measuredHeight),
    delta,
    lineRows: explanation?.lineRows ?? null,
    separators: explanation?.separators ?? null,
    hunkStats: entry?.patchHunkStats ?? null,
    ...measureRowBreakdown(measurement.element),
  })
}

function logHeightTrace(event: string, details: Record<string, unknown>) {
  console.info(`[project-git:height] ${event}`, details)
  try {
    window.browserShell?.projectGit?.reportHeightTrace?.({ event, ...details })
  } catch {
    // Instrumentation must never break the panel.
  }
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

/**
 * Splits a measured row into its visual parts so the trace shows which part
 * arrives late: the file header, the placeholder/skeleton body, and Pierre's
 * diffs-container element (the diff body once rendered).
 */
function measureRowBreakdown(element: HTMLElement): Record<string, number | boolean> {
  const diffsElement = element.querySelector('diffs-container') as HTMLElement | null
  const header = (element.querySelector('[data-project-git-diff-custom-header]')
    ?? diffsElement?.shadowRoot?.querySelector('[data-project-git-diff-custom-header]')
    ?? null) as HTMLElement | null
  const placeholderBody = element.querySelector('[data-project-git-diff-placeholder-body]') as HTMLElement | null
  return {
    headerPx: round1(header?.getBoundingClientRect().height ?? 0),
    headerPresent: header !== null,
    placeholderBodyPx: round1(placeholderBody?.getBoundingClientRect().height ?? 0),
    diffsElementPx: round1(diffsElement?.getBoundingClientRect().height ?? 0),
    diffsElementPresent: diffsElement !== null,
  }
}
