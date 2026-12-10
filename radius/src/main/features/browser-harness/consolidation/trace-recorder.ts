import type { CanonicalRadiusAgentEvent } from '@inspector/chat-core'

import { getBrowserHarnessProfileRootForProfileId } from '../workspace/workspace.ts'

import {
  writeBrowserTraceDigest,
  type BrowserTraceDigest,
  type BrowserTraceEntry,
} from './trace-store.ts'

export type BrowserTraceTurnMeta = {
  turnId: string
  conversationId: string
  profileId?: string | null
}

type PendingTrace = {
  meta: BrowserTraceTurnMeta
  startedAt: number
  entries: BrowserTraceEntry[]
  lastDomain: string | null
}

const MAX_ENTRIES_PER_TURN = 120
const MAX_JSON_STRING_CHARS = 600
const pendingTraces = new Map<string, PendingTrace>()

function compactJson(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  try {
    const json = JSON.stringify(value, (_key, nested) =>
      typeof nested === 'string' && nested.length > MAX_JSON_STRING_CHARS
        ? `${nested.slice(0, MAX_JSON_STRING_CHARS)}…`
        : nested)
    return typeof json === 'string' ? json : undefined
  } catch {
    return undefined
  }
}

function hostnameFrom(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.hostname.toLowerCase()
  } catch {
    return null
  }
}

function domainFromPayload(payload: Record<string, unknown>): string | null {
  const result = payload.result
  if (result && typeof result === 'object') {
    const tab = (result as Record<string, unknown>).tab
    if (tab && typeof tab === 'object') {
      const fromTab = hostnameFrom((tab as Record<string, unknown>).url)
      if (fromTab) return fromTab
    }
  }
  const args = payload.args
  if (args && typeof args === 'object') {
    const fromArgs = hostnameFrom((args as Record<string, unknown>).url)
    if (fromArgs) return fromArgs
  }
  return null
}

/**
 * Feed a turn's canonical events through the trace recorder. Only completed
 * browser tool calls accumulate; everything else is ignored, so callers can
 * pass every event batch unfiltered. Callers are responsible for excluding
 * private-browsing turns (the check lives in the electron layer).
 */
export function recordBrowserTraceEvents(
  meta: BrowserTraceTurnMeta,
  events: readonly CanonicalRadiusAgentEvent[],
): void {
  for (const event of events) {
    if (event.kind !== 'tool.completed') continue
    const payload = event.payload as Record<string, unknown>
    const toolName = typeof payload.toolName === 'string' ? payload.toolName : ''
    if (!toolName.startsWith('browser_')) continue

    let trace = pendingTraces.get(meta.turnId)
    if (!trace) {
      trace = { meta, startedAt: Date.now(), entries: [], lastDomain: null }
      pendingTraces.set(meta.turnId, trace)
    }
    trace.lastDomain = domainFromPayload(payload) ?? trace.lastDomain
    if (trace.entries.length >= MAX_ENTRIES_PER_TURN) continue

    const errorValue = payload.error ?? (payload.result && typeof payload.result === 'object'
      ? (payload.result as Record<string, unknown>).error
      : undefined)
    trace.entries.push({
      toolName,
      args: compactJson(payload.args),
      // Tab inventories can include remembered local account identities. The
      // site-skill consolidator only needs evidence about the site being used.
      result: toolName === 'browser_observe' || toolName === 'browser_tabs' ? undefined : compactJson(payload.result),
      ...(errorValue !== undefined && errorValue !== null
        ? { error: typeof errorValue === 'string' ? errorValue : compactJson(errorValue) }
        : {}),
    })
  }
}

export type FinalizeBrowserTraceOptions = {
  userDataPath: string
  status?: string
  goal?: string
}

/**
 * Flush the pending trace for a finished turn to the profile's trace store.
 * Returns the written digest path, or null when the turn used no browser
 * tools.
 */
export async function finalizeBrowserTraceForTurn(
  turnId: string,
  options: FinalizeBrowserTraceOptions,
): Promise<string | null> {
  const trace = pendingTraces.get(turnId)
  pendingTraces.delete(turnId)
  if (!trace || trace.entries.length === 0) return null

  const profileRoot = getBrowserHarnessProfileRootForProfileId(
    options.userDataPath,
    trace.meta.profileId,
  )
  const digest: BrowserTraceDigest = {
    turnId: trace.meta.turnId,
    conversationId: trace.meta.conversationId,
    domain: trace.lastDomain ?? 'unknown-domain',
    startedAt: trace.startedAt,
    ...(options.status ? { status: options.status } : {}),
    ...(options.goal?.trim() ? { goal: options.goal.trim().slice(0, 500) } : {}),
    entries: trace.entries,
  }
  return writeBrowserTraceDigest(profileRoot, digest)
}

export function discardBrowserTraceForTurn(turnId: string): void {
  pendingTraces.delete(turnId)
}
