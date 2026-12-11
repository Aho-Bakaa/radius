import {
  type AgentRunEntry,
  type CanonicalRadiusAgentEvent,
  type ChatTurnRenderManifest,
  type RadiusReducedPlanProgress,
} from '@inspector/chat-core'
import * as chatTurnRenderManifestModule from '../../../../../packages/chat-core/src/agent/chat-turn-render-manifest.ts'
import * as radiusEventReducerModule from '../../../../../packages/chat-core/src/agent/radius-event-reducer.ts'
import {
  CHAT_TURN_VIEWPORT_PROJECTION_MAX_ITEMS,
  CHAT_TURN_VIEWPORT_PROJECTION_MAX_RUNS,
  CHAT_TURN_VIEWPORT_PROJECTION_MAX_STRING_CHARS,
} from '@shared/chat/contracts'
import {
  capAgentRunsForSnapshot,
  SNAPSHOT_AGENTRUN_MAX_STRING_CHARS,
  type SnapshotAgentRunsUsage,
} from '@shared/internal-pages/chat-snapshot-agentruns-cap'

export interface ChatTurnViewportProjection {
  agentRuns: AgentRunEntry[]
  planProgress: RadiusReducedPlanProgress[]
  /** String-free geometry for the placeholder shown before rich React publication. */
  renderManifest: ChatTurnRenderManifest
  /** Approximate renderer-retained weight used by the projection cache. */
  retainedBytesEstimate: number
}

// Version 2 could erase structural strings when its content budget ran out.
// Rebuild those disposable projections from the original event journal.
// Version 4 also retains structured async questions and their resolution.
// Rebuild steering projections with visible ordinary status rows and bubble-only
// question answers. Retain explicit sources in compact geometry so legacy
// answer-bubble fallback cannot override an ordinary steer. The divider remains
// part of the completed Worked section.
// Version 13 could spend the entire content budget on tools before the final
// answer. Rebuild both rich projections and their compact restoration sources.
// Version 15 keeps in-turn compaction pinned inside one work disclosure.
// Rebuild cached two-header restoration geometry from the canonical journal.
// Version 16 strips unanswered permission requests from completed turns.
export const CHAT_TURN_VIEWPORT_PROJECTION_SCHEMA_VERSION = 16

export function parseChatTurnViewportProjection(value: string): ChatTurnViewportProjection | null {
  try {
    const projection = JSON.parse(value) as Partial<ChatTurnViewportProjection>
    if (!Array.isArray(projection.agentRuns)
      || !Array.isArray(projection.planProgress)
      || projection.renderManifest?.version !== 2
      || typeof projection.retainedBytesEstimate !== 'number'
      || !Number.isFinite(projection.retainedBytesEstimate)) return null
    return projection as ChatTurnViewportProjection
  } catch {
    return null
  }
}

function resolveModuleNamespace<T extends object>(module: T): T {
  const moduleExports = Reflect.get(module, 'module.exports')
  if (moduleExports && typeof moduleExports === 'object') return moduleExports as T
  const defaultExport = Reflect.get(module, 'default')
  if (defaultExport && typeof defaultExport === 'object') return defaultExport as T
  return module
}

const { RadiusAgentEventReducer } = resolveModuleNamespace(radiusEventReducerModule)
const { buildChatTurnRenderManifest } = resolveModuleNamespace(chatTurnRenderManifestModule)

function normalizeTurnIndex(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : null
}

/** Incremental main-side reducer for a single historical viewport turn. */
export class ChatTurnViewportProjector {
  private readonly reducer = new RadiusAgentEventReducer()
  private readonly runTurnId = new Map<string, string>()
  private readonly agentRunParentTurnIndex = new Map<string, number>()

  constructor(private readonly turnIndex: number) {}

  apply(event: CanonicalRadiusAgentEvent): void {
    this.applyBatch([event])
  }

  applyBatch(events: readonly CanonicalRadiusAgentEvent[]): void {
    if (events.length === 0) return
    this.reducer.apply([...events], { isStreaming: false })
    for (const event of events) {
      if (!this.runTurnId.has(event.runId)) this.runTurnId.set(event.runId, event.turnId)
      if (event.kind !== 'turn.started' || event.payload.origin !== 'agent') continue
      const parentTurnIndex = normalizeTurnIndex(event.payload.parentTurnIndex)
      if (parentTurnIndex !== null) this.agentRunParentTurnIndex.set(event.runId, parentTurnIndex)
    }
  }

  finish(): ChatTurnViewportProjection {
    const state = this.reducer.getState()
    const projectedRuns = state.agentRuns.map((run) => ({
      ...run,
      turnIndex: this.turnIndex,
      turnId: this.runTurnId.get(run.runId) ?? run.turnId,
      ...(this.agentRunParentTurnIndex.has(run.runId)
        ? {
            origin: 'agent' as const,
            parentTurnIndex: this.agentRunParentTurnIndex.get(run.runId),
          }
        : {}),
      items: run.items.slice(),
    }))

    const usage: SnapshotAgentRunsUsage = { runCount: 0, itemCount: 0, stringChars: 0 }
    const agentRuns = capAgentRunsForSnapshot(
        projectedRuns,
        SNAPSHOT_AGENTRUN_MAX_STRING_CHARS,
        {
          maxRuns: CHAT_TURN_VIEWPORT_PROJECTION_MAX_RUNS,
          maxItems: CHAT_TURN_VIEWPORT_PROJECTION_MAX_ITEMS,
          maxTotalStringChars: CHAT_TURN_VIEWPORT_PROJECTION_MAX_STRING_CHARS,
        },
        usage,
      )
    return {
      agentRuns,
      planProgress: state.planProgress,
      renderManifest: buildChatTurnRenderManifest(agentRuns),
      // Strings dominate these projections in V8 (UTF-16 worst case). The
      // fixed node allowances keep tool-heavy, low-text turns from being
      // treated as free without serializing the object graph a second time.
      retainedBytesEstimate:
        usage.stringChars * 2 + usage.itemCount * 512 + usage.runCount * 1_024,
    }
  }
}

/**
 * Array convenience wrapper used by focused reducer tests and small callers.
 * Production viewport hydration feeds the projector one SQLite row at a time.
 */
export function projectChatTurnForViewport(
  turnIndex: number,
  events: readonly CanonicalRadiusAgentEvent[],
): ChatTurnViewportProjection {
  const projector = new ChatTurnViewportProjector(turnIndex)
  projector.applyBatch(events)
  return projector.finish()
}
