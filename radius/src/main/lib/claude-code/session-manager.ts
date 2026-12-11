import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { diagnosticErrorCategory, diagnosticExitCode, emitTurnDiagnostic } from '../observability/agent-turn-diagnostics'
import { claudeMessageDiagnostic } from './turn-diagnostics'
import { basename, join } from 'node:path'
import { harnessWorkspaceForChat } from '@main/lib/chat/harness-workspace.ts'

import type {
  ChatAttachment,
  ChatMessagePart,
  MentionContextDescriptor,
} from '@inspector/contracts'
import type {
  BrowserShellChatBackgroundTask,
  BrowserShellChatBackgroundTasksSnapshot,
  BrowserShellChatEndPayload,
  BrowserShellChatStartRequest,
  BrowserShellPermissionMode,
} from '@shared/chat/contracts'
import type {
  RadiusAgentHostBrowserHarnessContext,
  RadiusAgentHostBrowserHarnessControlLease,
  RadiusAgentHostImage,
} from '@shared/agent-runtime/agent-host-contracts'
import type { Options, PermissionMode, SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import {
  CLAUDE_CODE_CONFIGURED_RUNTIME_MODEL_ID,
  claudeCodeSdkModelFromRuntimeModel,
} from '@shared/claude-code/claude-code-runtime'
import { normalizeChatAttachmentForProvider } from '@main/lib/chat/image-normalization.ts'
import { safeBuildTabContextBlock, withFullTabContext } from '@main/lib/content-fetch/tab-context-prompt.ts'
import {
  attachmentScratchRoot,
  buildAttachedFilesPromptBlock,
  prepareFileAttachmentsForAgent,
} from '@main/lib/chat/file-attachment-processing.ts'
import {
  claudeProjectFolder,
  isCloudVmTarget,
  matchRemoteHost,
  materializeCloudSessionForResume,
  notifyCloudHostConversationChanged,
  syncCloudWorkspaceAfterTurn,
  syncCloudWorkspaceBeforeTurn,
} from '@main/lib/remote-macs/host.ts'
import {
  classifyChatAttachmentKind,
  isImageAttachmentKind,
} from '@shared/chat/attachment-kinds'
import {
  buildSelectedSkillPrompt,
  selectedSkillDirectories,
} from '@main/lib/skills/selected-skill-context.ts'
import { cancelPermissionsForRequest, resolvePendingPermissionsForRequest } from '@main/lib/agent-runtime/permission-router'
import {
  cancelClaudeCodePlanResponsesForRequest,
  createClaudeCodeCanUseTool,
} from './permissions.ts'
import type {
  RuntimeAgentCanonicalEventInput,
  RuntimeAgentTurnSink,
} from '@main/lib/agent-runtime/extensions/types.ts'
import { ClaudeCodeCanonicalEventNormalizer } from './claude-code-canonical-events.ts'
import { recordNormalizer } from '@main/lib/agent-runtime/extensions/turn-recording.ts'
import { ClaudeSubagentTracker } from './subagent-tracker.ts'
import { ClaudeTaskRuns } from './task-runs.ts'
import { SubagentStore, sendStoredSubagentMessage, type SubagentMessageRequest } from '../chat/subagent-store.ts'
import { ClaudeSubagentMessageTurn, claudeChildHistory } from './subagent-messaging.ts'
import { parseClaudeSubagentId } from './subagent-tracker.ts'
import { createClaudeCodeRuntimeConfiguration } from './runtime-extension.ts'
import { getClaudeCodeSessionStore, type ClaudeCodePromptRecord } from './session-map.ts'
import { forkClaudeSessionBeforePrompt } from './refusal-retry.ts'
import { getUserClaudeCodeHome } from './user-config.ts'
import {
  ClaudeCodeSdkClient,
  type ClaudeCodeSdkClientOptions,
  type ClaudeCodeUserInputImage,
  type ClaudeCodeUserMessagePriority,
} from './sdk-client.ts'
import {
  CLAUDE_CODE_BROWSER_MCP_SERVER,
  createClaudeCodeBrowserMcpServer,
  createClaudeCodeBrowserToolDefinitions,
} from './dynamic-tools.ts'
import { ensureClaudeCodeExecutable, pinnedClaudeCodeRuntime } from './binary.ts'
import type { RemoteHost } from '@main/lib/remote-macs/host.ts'
import { remoteClaudePreferences, type RemoteClaudePreferences } from '@main/lib/remote-macs/preferences.ts'
import { claudeCodeRemoteSpawnConfigFromEnv, type ClaudeCodeRemoteSpawnConfig } from './remote-spawn.ts'
import {
  ClaudeCodeRemoteSessions,
  describeLocation,
  sameLocation,
  type MoveDestination,
  type RemoteSessionState,
  type SessionLocation,
} from './remote-sessions.ts'
import { CLAUDE_CODE_WORKSPACE_MCP_SERVER, LOCAL_MACHINE_NAME, createClaudeCodeWorkspaceMcpServer } from './workspace-tools.ts'
import { moveScheduledMessage, OTHER_MACS_OFF_MESSAGE } from '@main/lib/remote-macs/workspace-tool.ts'
import { remoteProjectOf } from '@main/lib/remote-macs/remote-project.ts'
import { resolveClaudeCodeNativeConfigForRequest } from './native-config.ts'
import {
  debugHarnessRuntime,
  redactHarnessLogText,
  warnHarnessRuntime,
} from '@main/lib/agent-runtime/harness-debug-log.ts'
import {
  blockedWorkspaceActivity,
  isPathWithinWorkspace,
} from '@main/features/worktrees/workspace-activity-guard'

interface StartTurnOptions {
  requestId: string
  chatId: string
  cwd: string
  request: BrowserShellChatStartRequest
  runId?: string
  environment?: Record<string, string>
  secretValues?: Record<string, string>
  sink: RuntimeAgentTurnSink
  browserHarnessControlLease?: RadiusAgentHostBrowserHarnessControlLease
  radiusProductSkillPluginPaths?: string[]
  /** A status line for the transcript when the turn attaches (the harness's own turns). */
  notice?: string
  /** The turn that continues a session after its move: it does not wait for that move. */
  afterMove?: boolean
  /** Called once the turn has a session to run in, or has failed to get one. */
  onSessionReady?: () => void
}

/** One Radius chat turn attached to (or queued on) a persistent SDK session. */
interface AttachedTurn {
  requestId: string
  runId: string
  /** SDK model id stamped on sink emissions for this turn. */
  modelId: string
  sink: RuntimeAgentTurnSink
  autoApprove: boolean
  permissionMode: BrowserShellPermissionMode
  origin: 'human' | 'agent'
  aborted: boolean
  finished: boolean
  /**
   * The SDK turn finished but background tasks are still running: the Radius turn
   * stays attached ("Waiting for N background tasks…") so live task rows keep
   * updating and the follow-up streams in place instead of mutating a
   * completed transcript.
   */
  holding: boolean
  /** Turn input held until attach for turns queued behind a running one. */
  pendingInput?: ClaudeCodeTurnInput
  resolve: () => void
}

interface TaskRegistryEntry {
  taskId: string
  status: 'running' | 'completed' | 'failed' | 'stopped'
  description: string
  startedAt: number
  lastActivity?: string
  /** SDK-owned housekeeping task: track only to suppress later terminal frames. */
  ambient: boolean
  /** Launch-time SDK visibility. Terminal frames may set skip_transcript independently. */
  skipTranscript: boolean
  /** SDK task kind (`task_type`/`subagent_type`), for kind-aware hold policy. */
  kind?: string
  /**
   * Whether this task keeps the Radius turn open after the SDK result (agent
   * kinds: subagents, workflows, remote agents). Plain background commands
   * (`local_bash`) never hold — a dev server or `while true` watcher never
   * exits, and "will this shell end?" is undecidable, so any hold on it is
   * unbounded. Their completions re-enter via agent-initiated turns instead.
   */
  holdsTurn: boolean
}

interface ClaudeCodeSession {
  scopedChild?: ClaudeSubagentMessageTurn
  runtimeVersion?: string
  conversationId: string
  cwd: string
  /** Options that cannot change on a live SDK process; mismatch ⇒ restart. */
  fingerprint: string
  client: ClaudeCodeSdkClientLike
  normalizer: ClaudeCodeCanonicalEventNormalizer
  subagents: ClaudeSubagentTracker
  taskRuns: ClaudeTaskRuns
  pump: Promise<void>
  currentTurn: AttachedTurn | null
  pendingTurns: AttachedTurn[]
  /** Last-applied runtime knobs, diffed before live setModel/applyFlagSettings. */
  applied: {
    modelId: string
    sdkModel?: string
    permissionMode: PermissionMode
    fastMode: boolean
    effort: string | undefined
  }
  /** Monotonic sequence + serialized queue for live mid-turn permission-mode switches. */
  permissionModeEpoch: number
  permissionModeQueue: Promise<void>
  /** Mutable per-turn browser context read by MCP tool executors at call time. */
  harnessContext: { current: RadiusAgentHostBrowserHarnessContext; planMode: boolean }
  /** Template request for agent-initiated turns (background-task follow-ups). */
  lastStartRequest: BrowserShellChatStartRequest
  backgroundTasks: Map<string, TaskRegistryEntry>
  liveTaskIds?: Set<string>
  snapshotPendingTaskIds?: Set<string>
  lastBackgroundSnapshot?: SDKMessage
  /**
   * Set on user stop: task traffic already queued in the pump (including a
   * genuine completed-notification) must not mint agent-initiated turns.
   * Cleared when the next human turn attaches.
   */
  suppressAgentTurns: boolean
  idleTimer: NodeJS.Timeout | null
  abortWatchdog: NodeJS.Timeout | null
  holdReleaseTimer: NodeJS.Timeout | null
  closed: boolean
  /** Claude's config folder on this Mac for this session (where its transcript lives while it runs here). */
  claudeHome: string
  /** True once the process has said anything: it started where it was meant to. */
  started: boolean
  /** Set while the process runs on another Mac. */
  remote?: RemoteSessionState
  /** Where the model asked to take the session; acted on when its turn ends. */
  pendingMove?: { to: SessionLocation | null; toLocalCwd?: string }
  /** What the last turn started with, for the turn the harness starts itself after a move. */
  lastTurnExtras?: Pick<StartTurnOptions, 'chatId' | 'environment' | 'secretValues' | 'radiusProductSkillPluginPaths' | 'browserHarnessControlLease'>
}

/**
 * The visible home a background-task follow-up streams into when it arrives
 * with no attached turn (minted by ChatTurnService.startAgentInitiatedTurn).
 */
export interface ClaudeCodeAgentTurnHandle {
  requestId: string
  runId: string
  /** Lease the browser tools must present while this turn runs. */
  controlLease?: RadiusAgentHostBrowserHarnessControlLease
  sink: RuntimeAgentTurnSink
}

/** The slice of the SDK client the manager drives (fakeable in tests). */
export interface ClaudeCodeSdkClientLike {
  start(): AsyncIterable<SDKMessage>
  sendUserMessage(
    text: string,
    images?: readonly ClaudeCodeUserInputImage[],
    priority?: ClaudeCodeUserMessagePriority,
    uuid?: string,
  ): boolean
  interrupt(): Promise<void>
  stopTask(taskId: string): Promise<void>
  setModel(model: string): Promise<void>
  setPermissionMode(mode: PermissionMode): Promise<void>
  applyFlagSettings(settings: Record<string, unknown>): Promise<void>
  close(): void
}

/** Test seams; production uses the defaults. */
export interface ClaudeCodeSessionManagerHooks {
  subagentMessageTimeoutMs?: number
  subagentHistory?: ConstructorParameters<typeof ClaudeSubagentMessageTurn>[3]
  subagentStore?: SubagentStore
  createClient?: (options: ClaudeCodeSdkClientOptions) => ClaudeCodeSdkClientLike
  resolveNativeConfig?: typeof resolveClaudeCodeNativeConfigForRequest
  sessionStore?: () => Pick<
    ReturnType<typeof getClaudeCodeSessionStore>,
    'getClaudeSessionId' | 'setClaudeSessionId' | 'commitRefusalRetry'
  > & Partial<Pick<ReturnType<typeof getClaudeCodeSessionStore>, 'savePrompt' | 'getPrompt' | 'getLocation' | 'setLocation'>>
  /** Sessions on other Macs: reaching them, sign-in, and moving files and transcripts. */
  remoteSessions?: ClaudeCodeRemoteSessions
  /** The Other Macs switches; Settings and the environment when omitted. */
  remotePreferences?: () => Promise<RemoteClaudePreferences>
  forkBeforePrompt?: typeof forkClaudeSessionBeforePrompt
  startAgentTurn?: (args: {
    conversationId: string
    modelId: string
    baseRequest: BrowserShellChatStartRequest
    reason: 'task-notification' | 'auto-continuation'
  }) => Promise<ClaudeCodeAgentTurnHandle | null> | ClaudeCodeAgentTurnHandle | null
  idleReapMs?: number
  abortWatchdogMs?: number
  holdReleaseGraceMs?: number
  stopSettleTimeoutMs?: number
  subagentPermissionTimeoutMs?: number
}

const IDLE_SESSION_REAP_MS = 10 * 60 * 1000
const ABORT_WATCHDOG_MS = 10 * 1000
const HOLD_RELEASE_GRACE_MS = 30 * 1000
const STOP_SETTLE_TIMEOUT_MS = 10 * 1000
const STOP_SETTLE_POLL_MS = 150

/**
 * Free-text frame fields that can carry command output or session content
 * (hook stdout/stderr, informational banners, task summaries/prompts). The
 * RADIUS_CLAUDE_CODE_DEBUG frame dump strips them so lifecycle diagnosis never
 * routes command output into shared logs.
 */
const DEBUG_FRAME_REDACTED_FIELDS = [
  'stdout',
  'stderr',
  'output',
  'content',
  'text',
  'summary',
  'description',
  'prompt',
  'message',
] as const

function redactDebugFrame(message: SDKMessage): Record<string, unknown> {
  const frame: Record<string, unknown> = { ...(message as Record<string, unknown>) }
  for (const field of DEBUG_FRAME_REDACTED_FIELDS) {
    const value = frame[field]
    if (typeof value === 'string' && value) {
      frame[field] = `[redacted ${value.length} chars]`
    } else if (value && typeof value === 'object') {
      frame[field] = '[redacted]'
    }
  }
  return frame
}

function emitCanonicalEvents(
  sink: RuntimeAgentTurnSink,
  events: RuntimeAgentCanonicalEventInput[],
  modelId: string,
): void {
  if (events.length === 0) return
  sink.emitCanonicalEvents?.(events, modelId)
}

type BrowserHarnessViewContext = NonNullable<RadiusAgentHostBrowserHarnessContext['browserViewContext']>

function normalizeBrowserViewContext(value: unknown): BrowserHarnessViewContext | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Partial<BrowserHarnessViewContext>
  if (typeof record.id !== 'string' || typeof record.slotId !== 'string') return undefined
  return {
    id: record.id,
    slotId: record.slotId,
    ...(typeof record.focusedBrowserTabId === 'number' || record.focusedBrowserTabId === null
      ? { focusedBrowserTabId: record.focusedBrowserTabId }
      : {}),
    ...(Array.isArray(record.visibleBrowserTabIds)
      ? { visibleBrowserTabIds: record.visibleBrowserTabIds.filter((id): id is number => typeof id === 'number') }
      : { visibleBrowserTabIds: [] }),
  }
}

function toBrowserHarnessContext(
  request: BrowserShellChatStartRequest,
  controlLease?: RadiusAgentHostBrowserHarnessControlLease,
): RadiusAgentHostBrowserHarnessContext {
  const chatRequest = request.request
  return {
    identity: request.context.identity,
    surfaceMode: chatRequest.surfaceMode ?? request.context.surfaceMode,
    currentBrowserTab: chatRequest.currentBrowserTab ?? request.context.currentBrowserTab,
    visibleBrowserTabs: chatRequest.visibleBrowserTabs?.length
      ? chatRequest.visibleBrowserTabs
      : request.context.visibleBrowserTabs,
    browserViewContext: normalizeBrowserViewContext(
      chatRequest.browserViewContext ?? request.context.browserViewContext,
    ),
    openBrowserTabs: chatRequest.openBrowserTabs?.length
      ? chatRequest.openBrowserTabs
      : request.context.openBrowserTabs,
    attachedPages: chatRequest.attachedPages?.length
      ? chatRequest.attachedPages
      : request.context.attachedPages,
    browserUrl: chatRequest.browserUrl ?? request.context.browserUrl,
    ...(controlLease ? { controlLease } : {}),
  }
}

function textFromParts(parts: unknown): string {
  if (!Array.isArray(parts)) return ''
  return parts
    .filter(
      (part): part is Extract<ChatMessagePart, { type: 'text'; text: string }> =>
        Boolean(part) &&
        typeof part === 'object' &&
        (part as { type?: unknown }).type === 'text' &&
        typeof (part as { text?: unknown }).text === 'string',
    )
    .map((part) => part.text)
    .join('\n')
}

function extractCurrentUserText(request: BrowserShellChatStartRequest): string {
  const messages = request.request.messages ?? []
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role !== 'user') continue
    const text = textFromParts(message.parts).trim()
    if (text) return text
  }
  return ''
}

function collectCurrentTurnAttachments(request: BrowserShellChatStartRequest): ChatAttachment[] {
  const requestWithAttachments = request.request as {
    attachments?: unknown
    imageAttachments?: unknown
  }
  const attachments = Array.isArray(requestWithAttachments.attachments)
    ? requestWithAttachments.attachments.filter((attachment): attachment is ChatAttachment =>
      Boolean(attachment) &&
      typeof attachment === 'object' &&
      typeof (attachment as ChatAttachment).originalName === 'string',
    )
    : []
  const imageAttachments = Array.isArray(requestWithAttachments.imageAttachments)
    ? requestWithAttachments.imageAttachments.filter((attachment): attachment is ChatAttachment =>
      Boolean(attachment) &&
      typeof attachment === 'object' &&
      typeof (attachment as ChatAttachment).originalName === 'string',
    )
    : []

  const seen = new Set<string>()
  const result: ChatAttachment[] = []
  for (const attachment of [...attachments, ...imageAttachments]) {
    const key = attachment.id
      ?? attachment.materializedPath
      ?? attachment.absolutePath
      ?? `${attachment.originalName}:${attachment.size ?? ''}:${attachment.createdAt ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(attachment)
  }
  return result
}

function mentionPathsFromContexts(
  mentionContexts: readonly MentionContextDescriptor[] | undefined,
): string[] {
  const paths: string[] = []
  for (const mention of mentionContexts ?? []) {
    if ((mention.kind ?? 'file') !== 'file') continue
    const path = typeof mention.path === 'string' && mention.path.trim() ? mention.path.trim() : null
    if (path) paths.push(path)
  }
  return paths
}

function imageFromDataUrl(dataUrl: string): ClaudeCodeUserInputImage | null {
  const match = /^data:([^;]+);base64,(.*)$/i.exec(dataUrl)
  if (!match) return null
  return { mimeType: match[1] ?? 'image/png', data: match[2] ?? '' }
}

interface ClaudeCodeTurnInput {
  text: string
  images: ClaudeCodeUserInputImage[]
  uuid?: string
}

/**
 * Build the initial Claude Code turn: current user text plus image blocks, with
 * file mentions and non-image attachments appended as reference paths the model
 * can open with its Read tool. Attachments that only exist as inline data
 * (pasted text has no path until then) are materialized to disk first, and
 * pasted-text previews are inlined so the model can read them without a tool
 * round-trip.
 */
export async function buildClaudeCodeTurnInput(
  request: BrowserShellChatStartRequest,
): Promise<ClaudeCodeTurnInput> {
  const images: ClaudeCodeUserInputImage[] = []
  const referencePaths = new Set<string>(mentionPathsFromContexts(request.request.mentionContexts))

  const fileAttachments: ChatAttachment[] = []
  const imageAttachments: ChatAttachment[] = []
  for (const attachment of collectCurrentTurnAttachments(request)) {
    const kind = classifyChatAttachmentKind({
      originalName: attachment.originalName,
      mimeType: attachment.mimeType,
      attachmentKind: attachment.attachmentKind,
    })
    if (isImageAttachmentKind(kind, attachment.mimeType)) {
      imageAttachments.push(attachment)
    } else {
      fileAttachments.push(attachment)
    }
  }

  const preparedFiles = await prepareFileAttachmentsForAgent(fileAttachments)
  for (const file of preparedFiles.files) {
    if (file.filePath) referencePaths.add(file.filePath)
  }
  const pastedTextPreviews = preparedFiles.files.filter((file) =>
    file.attachment.source === 'paste' &&
    file.attachment.attachmentKind === 'text' &&
    Boolean(file.extraction?.text),
  )
  const attachedFilesPrompt = buildAttachedFilesPromptBlock(pastedTextPreviews)
  const selectedSkillPrompt = await buildSelectedSkillPrompt(request.request.mentionContexts)

  for (const attachment of imageAttachments) {
    const normalized = await normalizeChatAttachmentForProvider(attachment)
    if (!normalized?.image) continue
    const image = imageFromDataUrl(normalized.image.dataUrl)
    if (image) images.push(image)
  }

  const parts = [extractCurrentUserText(request)]
  if (selectedSkillPrompt) parts.push('', selectedSkillPrompt)
  if (attachedFilesPrompt) parts.push('', attachedFilesPrompt)
  const tabContext = safeBuildTabContextBlock(request)
  if (tabContext) parts.push('', tabContext)
  if (referencePaths.size > 0) {
    parts.push('', 'Referenced files:')
    for (const path of referencePaths) parts.push(`- ${path} (${basename(path)})`)
  }

  return { text: parts.join('\n').trim(), images }
}

function claudeSessionIdFromMessage(message: SDKMessage): string | undefined {
  const sessionId = (message as { session_id?: unknown }).session_id
  return typeof sessionId === 'string' && sessionId.trim() ? sessionId : undefined
}

function taskFieldsFromMessage(message: SDKMessage): {
  subtype?: string
  taskId?: string
  status?: string
  description?: string
  summary?: string
  kind?: string
  subagentType?: string
  taskType?: string
  skipTranscript?: boolean
  ambient?: boolean
} | null {
  const evt = message as {
    type?: string
    subtype?: string
    task_id?: unknown
    status?: unknown
    description?: unknown
    summary?: unknown
    task_type?: unknown
    subagent_type?: unknown
    skip_transcript?: unknown
    ambient?: unknown
    patch?: { status?: unknown; description?: unknown }
  }
  if (evt.type !== 'system' || typeof evt.subtype !== 'string' || !evt.subtype.startsWith('task_')) return null
  const subagentType = typeof evt.subagent_type === 'string' && evt.subagent_type ? evt.subagent_type : undefined
  const taskType = typeof evt.task_type === 'string' && evt.task_type ? evt.task_type : undefined
  return {
    subtype: evt.subtype,
    taskId: typeof evt.task_id === 'string' ? evt.task_id : undefined,
    status: typeof evt.status === 'string'
      ? evt.status
      : typeof evt.patch?.status === 'string' ? evt.patch.status : undefined,
    description: typeof evt.description === 'string'
      ? evt.description
      : typeof evt.patch?.description === 'string' ? evt.patch.description : undefined,
    summary: typeof evt.summary === 'string' ? evt.summary : undefined,
    kind: subagentType ?? taskType,
    subagentType,
    taskType,
    ambient: evt.ambient === true,
    skipTranscript: evt.skip_transcript === true || evt.ambient === true,
  }
}

/**
 * Agent-kind tasks (Task-tool subagents, workflow scripts, remote CCR agents)
 * hold the Radius turn open: they are bounded delegated work with reliable
 * terminal notifications. Everything else — `local_bash` foremost, and any
 * unknown future kind — must not hold: a background command can be a daemon
 * that never exits, so holding on it leaves the composer's stop square and
 * the Working ticker running until app teardown (observed live at 245m).
 */
function taskHoldsTurn(task: { subagentType?: string; taskType?: string }): boolean {
  if (task.subagentType) return true
  return task.taskType === 'local_agent' || task.taskType === 'local_workflow' || task.taskType === 'remote_agent'
}

function taskIsLive(session: ClaudeCodeSession, task: TaskRegistryEntry): boolean {
  return task.status === 'running' && (!session.liveTaskIds || session.liveTaskIds.has(task.taskId))
}

/**
 * True when a message arriving with no attached Radius turn should open an
 * agent-initiated turn: the SDK's synthetic follow-up after a background task
 * finishes (top-level assistant/stream/user traffic and the completion
 * notification itself). Subagent progress frames (parent_tool_use_id set) are
 * row-label updates, never turn openers; user-stopped tasks never follow up.
 * Task progress/bookkeeping without a turn only updates the registry.
 */
function messageStartsAgentTurn(message: SDKMessage, session: ClaudeCodeSession): boolean {
  const parentToolUseId = (message as { parent_tool_use_id?: unknown }).parent_tool_use_id
  if (typeof parentToolUseId === 'string' && parentToolUseId.trim()) return false
  const type = (message as { type?: string }).type
  if (type === 'assistant' || type === 'stream_event' || type === 'user') return true
  const task = taskFieldsFromMessage(message)
  if (task?.subtype !== 'task_notification' || task.status === 'stopped') return false
  // A visible local_bash launch can finish with skip_transcript=true on the
  // terminal notification. The notification flag controls that frame, not
  // whether the already-visible task deserves a follow-up turn. Use the
  // launch-time classification retained in the registry; only fall back to
  // the terminal frame for an untracked ambient task.
  const entry = task.taskId ? session.backgroundTasks.get(task.taskId) : undefined
  return entry ? !entry.skipTranscript : !task.skipTranscript
}

/**
 * Owns one persistent Claude Agent SDK session per conversation. Radius turns
 * attach a sink to the session; the pump routes normalized events to the
 * attached turn and detaches it on each SDK `result`. Background tasks
 * (run_in_background Bash, background subagents, Monitor watches) keep the
 * session alive past turn end; their follow-up turns re-enter the conversation
 * via the agent-initiated turn hook. Mirrors the ownership model of Pi's
 * persistent agent host.
 */
/** The session's normalizer; evaluation builds can record the calls made on it (turn-recording.ts). */
function claudeNormalizer(
  conversationId: string,
  args: ConstructorParameters<typeof ClaudeCodeCanonicalEventNormalizer>,
): ClaudeCodeCanonicalEventNormalizer {
  return recordNormalizer('claude-code', [conversationId], args, new ClaudeCodeCanonicalEventNormalizer(...args))
}

export class ClaudeCodeSessionManager {
  private readonly parentLeases = new Map<string, { count: number; release: () => void }>()
  private readonly sessions = new Map<string, ClaudeCodeSession>()
  private readonly localCwdOverrides = new Map<string, string>()
  private readonly backgroundTaskListeners = new Set<(snapshot: BrowserShellChatBackgroundTasksSnapshot) => void>()
  private readonly prompts = new Map<string, ClaudeCodePromptRecord>()
  /** Changes on accepted input/turns, even when the native session is reused. */
  private readonly conversationActivityVersions = new Map<string, number>()

  constructor(private readonly hooks: ClaudeCodeSessionManagerHooks = {}) {}

  /** Downstream-client injection only; packaged test bridge still exercises the real send/receipt/permission path. */
  configureTestHooks(hooks: ClaudeCodeSessionManagerHooks): void {
    if (process.env.BSHELL_TEST_BRIDGE !== '1' || this.sessions.size) throw new Error('Claude test hooks require an idle test-bridge process.')
    Object.assign(this.hooks, hooks)
  }

  subagentMessagingCapability(conversationId: string, threadId: string): { supported: boolean; reason?: string } {
    const session = this.sessions.get(conversationId)
    const child = parseClaudeSubagentId(threadId)
    const reason = !child || child.sessionId !== this.store().getClaudeSessionId(conversationId)
      ? 'This child is not attached to this parent session.'
      : !session || session.closed ? 'Reopen the parent chat and send a message to reconnect its Claude session first.'
      : session.remote || this.locationOf(conversationId) ? 'Messaging children on another Mac is not supported yet.'
      : session.currentTurn || session.pendingTurns.length || session.scopedChild || this.runningTaskCount(session) > 0
        ? 'Wait for the parent and its background tasks to finish before sending.'
      : session.harnessContext.planMode ? 'Finish the parent plan before messaging a child.'
      : undefined
    return reason ? { supported: false, reason } : { supported: true }
  }

  async sendSubagentMessage(request: SubagentMessageRequest): Promise<{ ok: boolean; error?: string }> {
    const store = this.hooks.subagentStore ?? new SubagentStore()
    return sendStoredSubagentMessage(request, store, async run => {
      const capability = this.subagentMessagingCapability(request.conversationId, request.threadId)
      if (!capability.supported) throw new Error(capability.reason)
      const session = this.sessions.get(request.conversationId)
      const parentSessionId = this.store().getClaudeSessionId(request.conversationId)
      if (!session || !parentSessionId) throw new Error('The parent Claude session is no longer connected.')
      const scoped = new ClaudeSubagentMessageTurn(request, run, session.cwd, this.hooks.subagentHistory ?? claudeChildHistory(session.claudeHome))
      const timeout = setTimeout(() => scoped.reject(new Error('The child follow-up exceeded its five-minute limit and was stopped. Your accepted messages are retained.')),
        this.hooks.subagentMessageTimeoutMs ?? 5 * 60_000)
      timeout.unref?.()
      try {
        await scoped.verifyOwner(parentSessionId)
        if (await scoped.reconcile()) return
        if (session.currentTurn || session.pendingTurns.length || session.closed || session.scopedChild
          || this.runningTaskCount(session) > 0) throw new Error('The parent became active before this child could start.')
        this.clearIdleTimer(session)
        session.scopedChild = scoped
        run.dispatch()
        if (!session.client.sendUserMessage(scoped.prompt(), [], undefined, randomUUID())) throw new Error('Claude rejected the input stream; delivery was not confirmed.')
        // The pinned runtime's SendMessage resumes the addressed native child.
        // currentTurn, lastStartRequest, parent normalizer/sink and browser context stay untouched.
        await scoped.done
      } catch (error) {
        if (session.scopedChild === scoped) {
          // Stop uncertain orchestration before releasing the conversation lease.
          await this.stopSession(request.conversationId, 'scoped-child-failed')
        }
        throw error
      } finally {
        clearTimeout(timeout)
        try { scoped.close() } finally {
          if (session.scopedChild === scoped) session.scopedChild = undefined
          if (!session.closed) this.armIdleReaper(session)
        }
      }
    })
  }

  getBackgroundTasks(conversationId: string): BrowserShellChatBackgroundTask[] {
    const session = this.sessions.get(conversationId)
    if (!session || session.closed) return []
    return [...session.backgroundTasks.values()]
      .filter((entry) => taskIsLive(session, entry) && !entry.ambient)
      .map((entry) => ({
        taskId: entry.taskId,
        provider: 'claude-code' as const,
        description: entry.description,
        ...(entry.kind ? { kind: entry.kind } : {}),
        isSubagent: entry.holdsTurn || (entry.kind !== undefined && entry.kind !== 'local_bash'),
        startedAt: entry.startedAt,
        ...(entry.lastActivity ? { lastActivity: entry.lastActivity } : {}),
      }))
  }

  subscribeBackgroundTasks(listener: (snapshot: BrowserShellChatBackgroundTasksSnapshot) => void): () => void {
    this.backgroundTaskListeners.add(listener)
    return () => this.backgroundTaskListeners.delete(listener)
  }

  private emitBackgroundTasksChanged(conversationId: string): void {
    const snapshot: BrowserShellChatBackgroundTasksSnapshot = {
      conversationId,
      tasks: this.getBackgroundTasks(conversationId),
    }
    for (const listener of this.backgroundTaskListeners) {
      try {
        listener(snapshot)
      } catch (error) {
        warnHarnessRuntime('claude-code:background-task-listener-failed', {
          failureStage: 'background-task-listener',
          conversationId,
          error,
        })
      }
    }
  }

  private defaultRemoteSessions: ClaudeCodeRemoteSessions | null = null
  /** Locations for stores that cannot persist them (tests); the store is the record otherwise. */
  private readonly locations = new Map<string, SessionLocation | null>()
  /** Moves in progress: a conversation's new turns wait for its move instead of starting where it is leaving. */
  private readonly moves = new Map<string, Promise<void>>()
  /** What to tell the model at its next turn about a move that did not take. */
  private readonly moveNotes = new Map<string, string>()
  /**
   * How many of a conversation's processes have said anything. It outlives the
   * session objects, which are dropped as soon as a process ends: "did it ever
   * start there" must still be answerable afterwards.
   */
  private readonly processStarts = new Map<string, number>()
  /** Conversations stopped from outside (deleted, their project closed) while their session was moving. */
  private readonly cancelledMoves = new Set<string>()
  /**
   * Turns whose session is on its way to another Mac. The move is part of the
   * turn that asked for it: the turn stays open while its process is replaced,
   * and the session goes on in it where it lands.
   */
  private readonly carriedTurns = new Map<string, AttachedTurn>()
  private closing = false

  private remoteSessions(): ClaudeCodeRemoteSessions {
    return this.hooks.remoteSessions ?? (this.defaultRemoteSessions ??= new ClaudeCodeRemoteSessions())
  }

  /**
   * The Macs a session may move to: none while the setting is off. Read as
   * each turn starts and again when a move is asked for, so a chat that is
   * already open follows the switch.
   */
  private offeredHosts: RemoteHost[] = []
  private offeredOtherMacs = false

  private async refreshOfferedHosts(): Promise<RemoteHost[]> {
    const preferences = await (this.hooks.remotePreferences ?? remoteClaudePreferences)()
    this.offeredOtherMacs = preferences.otherMacs
    this.offeredHosts = preferences.otherMacs ? this.remoteSessions().hosts() : []
    return this.offeredHosts
  }

  /** Where the conversation's session runs when that is not this Mac. */
  private locationOf(conversationId: string): SessionLocation | null {
    if (this.locations.has(conversationId)) return this.locations.get(conversationId) ?? null
    return this.store().getLocation?.(conversationId) ?? null
  }

  private setLocation(
    conversationId: string,
    location: SessionLocation | null,
    localCwd?: string | null,
  ): void {
    this.locations.set(conversationId, location)
    this.store().setLocation?.(conversationId, location)
    const host = location ? matchRemoteHost(this.remoteSessions().hosts(), location.host) : null
    const resolvedLocalCwd = location
      ? undefined
      : (localCwd !== undefined ? localCwd : this.localCwdOverrides.get(conversationId))
    notifyCloudHostConversationChanged(conversationId, host, resolvedLocalCwd)
  }

  /**
   * Sets a fresh conversation's starting remote Mac before its first turn runs.
   * No-op once the conversation already has a Claude session ID.
   */
  setInitialRemoteLocation(conversationId: string, location: SessionLocation | null): boolean {
    if (this.store().getClaudeSessionId(conversationId)) return false
    this.setLocation(conversationId, location)
    return true
  }

  getRemoteLocation(conversationId: string): SessionLocation | null {
    return this.store().getLocation?.(conversationId) ?? null
  }

  private store(): ReturnType<NonNullable<ClaudeCodeSessionManagerHooks['sessionStore']>> {
    return this.hooks.sessionStore ? this.hooks.sessionStore() : getClaudeCodeSessionStore()
  }

  private savePrompt(prompt: ClaudeCodePromptRecord): void {
    this.prompts.set(`${prompt.conversationId}:${prompt.messageId}`, prompt)
    this.prompts.set(`${prompt.conversationId}:${prompt.uuid}`, prompt)
    this.store().savePrompt?.(prompt)
  }

  private getPrompt(conversationId: string, id: string): ClaudeCodePromptRecord | null {
    return this.prompts.get(`${conversationId}:${id}`) ?? this.store().getPrompt?.(conversationId, id) ?? null
  }

  /** Also called when the host accepts a request, before the runtime starts. */
  recordConversationActivity(conversationId: string): void {
    this.conversationActivityVersions.set(conversationId, (this.conversationActivityVersions.get(conversationId) ?? 0) + 1)
  }

  /** Called before the host prunes a resubmitted turn or persists its replacement. */
  async prepareRefusalRetry(request: BrowserShellChatStartRequest): Promise<void> {
    const messageId = request.request.replacesMessageId
    if (request.request.restartPolicy !== 'replace-active' || !messageId) return
    const prompt = this.getPrompt(request.conversationId, messageId)
    if (!prompt?.refused) return
    const sessionId = this.store().getClaudeSessionId(request.conversationId)
    if (!sessionId) throw new Error('The Claude session for this refused prompt is unavailable.')
    const originalSession = this.sessions.get(request.conversationId)
    const activityVersion = this.conversationActivityVersions.get(request.conversationId)
    // The rewind is done on this Mac. A session that lives on another Mac has its
    // transcript there, so bring the current one home first.
    const location = this.locationOf(request.conversationId)
    if (location) {
      await this.remoteSessions().moveSession({
        sessionId, from: location, to: null, localCwd: prompt.cwd, claudeHome: prompt.homePath,
      })
    }
    const fork = await (this.hooks.forkBeforePrompt ?? forkClaudeSessionBeforePrompt)({
      sessionId, promptUuid: prompt.uuid, cwd: prompt.cwd, homePath: prompt.homePath,
    })
    // Preparing the native history can fail. Keep the original process and its
    // background work alive until the replacement is ready, and never stop a
    // newer session or work accepted while preparation was in flight. A turn
    // can start and finish on the same native session before the fork returns.
    if (this.sessions.get(request.conversationId) !== originalSession
      || this.store().getClaudeSessionId(request.conversationId) !== sessionId
      || this.conversationActivityVersions.get(request.conversationId) !== activityVersion) {
      throw new Error('The Claude session changed while preparing the retry. Please try again.')
    }
    await this.stopSession(request.conversationId, 'refusal-retry')
    // Session shutdown awaits its pump. A new request can start during that
    // await; do not let this prepared retry replace it after shutdown returns.
    if (this.conversationActivityVersions.get(request.conversationId) !== activityVersion) {
      throw new Error('The Claude session changed while preparing the retry. Please try again.')
    }
    // The rewound history has to be where the session resumes before its id is the one on record.
    if (location && fork.sessionId) {
      await this.remoteSessions().moveSession({
        sessionId: fork.sessionId, from: null, to: location, localCwd: prompt.cwd, claudeHome: prompt.homePath,
      })
      // Copying takes time, and a new message can arrive during it: that newer work is not replaced by this retry.
      if (this.conversationActivityVersions.get(request.conversationId) !== activityVersion) {
        throw new Error('The Claude session changed while preparing the retry. Please try again.')
      }
    }
    // The host will now replace the visible turn. Make its native history
    // durable first: config/MCP/client startup can fail, and a later request
    // (or app restart) must resume the rewind rather than the refused history.
    this.store().commitRefusalRetry(request.conversationId, fork)
    for (const [oldUuid, uuid] of Object.entries(fork.uuidMap ?? {})) {
      const prompt = this.prompts.get(`${request.conversationId}:${oldUuid}`)
      if (!prompt) continue
      const remapped = { ...prompt, uuid }
      this.prompts.delete(`${request.conversationId}:${oldUuid}`)
      this.prompts.set(`${request.conversationId}:${prompt.messageId}`, remapped)
      this.prompts.set(`${request.conversationId}:${uuid}`, remapped)
    }
  }

  async startTurn(opts: StartTurnOptions): Promise<void> {
    const id = opts.request.conversationId
    let lease = this.parentLeases.get(id)
    try {
      if (!lease) {
        lease = { count: 0, release: (this.hooks.subagentStore ?? new SubagentStore()).acquireConversation(id) }
        this.parentLeases.set(id, lease)
      }
      lease.count++
      await this.runTurn(opts)
    } catch (error) {
      opts.sink.end({ ok: false, reason: 'error', message: error instanceof Error ? error.message : String(error) })
    } finally {
      if (lease && --lease.count === 0) { this.parentLeases.delete(id); lease.release() }
      opts.onSessionReady?.()
    }
  }

  private async runTurn(opts: StartTurnOptions): Promise<void> {
    const { requestId, cwd, request, sink } = opts
    const runId = opts.runId ?? `claude-run-${randomUUID()}`

    // A session that is on its way to another Mac is resumed there, not restarted where it is leaving.
    if (!opts.afterMove) await this.moves.get(request.conversationId)

    // Honor a local working-directory override set by a previous `switch_workspace("local", path)` move.
    const effectiveCwd = this.localCwdOverrides.get(request.conversationId) ?? cwd

    if (blockedWorkspaceActivity(effectiveCwd)) {
      sink.end({
        ok: false,
        reason: 'error',
        message: 'This workspace is being deleted and cannot start new activity.',
      })
      return
    }

    // Invalidate a pending retry before the first await, including inputs still
    // resolving configuration or waiting to attach behind an existing turn.
    this.recordConversationActivity(request.conversationId)
    const resolveNativeConfig = this.hooks.resolveNativeConfig ?? resolveClaudeCodeNativeConfigForRequest
    let nativeConfig: Awaited<ReturnType<typeof resolveClaudeCodeNativeConfigForRequest>>
    try {
      nativeConfig = await resolveNativeConfig(request, {
        cwd: effectiveCwd,
        environment: opts.environment,
        secretValues: opts.secretValues,
      })
    } catch (error) {
      warnHarnessRuntime('claude-code:turn-start-failed', {
        failureStage: 'native-config',
        requestId,
        conversationId: request.conversationId,
        error,
      })
      const message = redactHarnessLogText(error instanceof Error ? error.message : String(error))
      sink.authFallback(message)
      sink.end({ ok: false, reason: 'error', message })
      return
    }
    debugHarnessRuntime('claude-code:native-config-resolved', {
      requestId,
      conversationId: request.conversationId,
      setupLane: nativeConfig.configMode,
      credentialSource: nativeConfig.credentialSource,
      nativeHome: nativeConfig.homePath,
      configPath: nativeConfig.settingsPath,
      providerId: nativeConfig.providerLabel,
      endpointHost: nativeConfig.endpointHost ?? null,
      model: request.context.runtime.model,
      environment: Object.fromEntries(Object.keys(opts.environment ?? {}).map((name) => [name, true])),
    })
    if (!nativeConfig.connected) {
      const message = 'Claude Code is not connected. Run claude login or add an Anthropic API key in Settings > Agents.'
      sink.authFallback(message)
      sink.end({ ok: false, reason: 'error', message })
      return
    }

    const sdkModel = claudeCodeSdkModelFromRuntimeModel(request.context.runtime.model)
    const modelId = sdkModel
      ?? request.context.runtime.model
      ?? CLAUDE_CODE_CONFIGURED_RUNTIME_MODEL_ID
    const planMode = request.context.runtime.chatMode === 'plan'
    const runtimePermissionMode = request.context.runtime.permissionMode ?? 'default'
    const autoApprove = runtimePermissionMode === 'auto-approve' || runtimePermissionMode === 'bypass'
    // Plan wins over bypass: a plan-mode turn must not execute anything.
    const sdkPermissionMode: PermissionMode = planMode
      ? 'plan'
      : runtimePermissionMode === 'bypass'
        ? 'bypassPermissions'
        : 'default'
    // Standalone chats outside any project get a scratch folder under ~/Documents/Radius,
    // which would otherwise cause Claude Code's Bash tool to reset `cd` back out of any
    // repo or worktree. Including `homedir()` in `additionalDirectories` gives CLI parity
    // while keeping scratch files tidy and leaving eval-harness workspaces isolated.
    const isStandaloneChat =
      !request.context.identity.projectPath?.trim()
      && !request.context.identity.workspaceRootPath?.trim()
      && !request.context.identity.cwdPath?.trim()
      && !harnessWorkspaceForChat(request.conversationId)
      && !harnessWorkspaceForChat(request.sessionId)
    const configuration = createClaudeCodeRuntimeConfiguration({
      request,
      cwd: effectiveCwd,
      extraWorkspaceRoots: [
        ...(isStandaloneChat ? [homedir()] : []),
        attachmentScratchRoot(),
        ...selectedSkillDirectories(request.request.mentionContexts),
      ],
      skillPluginPaths: opts.radiusProductSkillPluginPaths,
    })

    const input = await buildClaudeCodeTurnInput(request)
    // With no Claude session to resume, the agent starts without the
    // conversation's earlier messages and the page content they carried.
    if (!this.store().getClaudeSessionId(request.conversationId)) {
      input.text = withFullTabContext(input.text, request)
    }
    input.uuid = randomUUID()
    const history = request.request.historyMessages ?? request.request.messages
    const messageIndex = history.findLastIndex((message) => message.role === 'user')
    const userMessage = history[messageIndex]
    if (userMessage?.id) {
      this.savePrompt({
        conversationId: request.conversationId, messageId: userMessage.id,
        messageIndex, uuid: input.uuid, cwd: effectiveCwd,
        homePath: nativeConfig.homePath ?? getUserClaudeCodeHome(nativeConfig.env), refused: false,
      })
    }
    if (!input.text && input.images.length === 0) {
      sink.end({ ok: false, reason: 'error', message: 'Cannot start an empty Claude Code turn.' })
      return
    }
    // The model said it was moving and then did not: it hears why before the person's message.
    const moveNote = opts.afterMove ? undefined : this.moveNotes.get(request.conversationId)
    if (moveNote) {
      this.moveNotes.delete(request.conversationId)
      input.text = input.text ? `${moveNote}\n\n${input.text}` : moveNote
    }

    let session: ClaudeCodeSession
    let restarted = false
    let restartReason: string | undefined
    const hadLiveSession = this.sessions.has(request.conversationId)
    try {
      const ensured = await this.ensureSession({
        conversationId: request.conversationId,
        cwd: effectiveCwd,
        env: nativeConfig.env,
        options: configuration.options,
        modelId,
        sdkModel,
        planMode,
        sdkPermissionMode,
        request,
        suppressSessionStartResumeHooks: Boolean(opts.afterMove),
      })
      session = ensured.session
      restarted = ensured.restarted
      restartReason = ensured.restartReason
      if (hadLiveSession) {
        debugHarnessRuntime('claude-code:session-ready', {
          requestId,
          conversationId: request.conversationId,
          sessionState: restarted ? 'restart' : 'reuse',
        })
      }
    } catch (error) {
      warnHarnessRuntime('claude-code:turn-start-failed', {
        failureStage: 'session-create-or-resume',
        requestId,
        conversationId: request.conversationId,
        error,
      })
      const message = error instanceof Error ? error.message : String(error)
      if (/ENOENT|not found/i.test(message)) {
        sink.authFallback('Bundled Claude Code CLI binary was not found. Reinstall or repair Radius.')
      }
      sink.end({ ok: false, reason: 'error', message })
      return
    }

    // The conversation was stopped from outside while this turn, which continues a move, was
    // still getting its process started: it stays stopped.
    if (opts.afterMove && this.cancelledMoves.has(request.conversationId)) {
      await this.stopSession(request.conversationId, 'workspace-move-cancelled')
      sink.end({ ok: false, reason: 'aborted' })
      return
    }
    opts.onSessionReady?.()
    session.normalizer.setSuppressSessionStartResumeHooks(Boolean(opts.afterMove))
    // Refresh the per-turn mutable context the session's tool closures read.
    session.harnessContext.current = toBrowserHarnessContext(request, opts.browserHarnessControlLease)
    session.harnessContext.planMode = planMode
    session.lastStartRequest = request
    session.lastTurnExtras = {
      chatId: opts.chatId,
      environment: opts.environment,
      secretValues: opts.secretValues,
      radiusProductSkillPluginPaths: opts.radiusProductSkillPluginPaths,
      browserHarnessControlLease: opts.browserHarnessControlLease,
    }
    this.clearIdleTimer(session)
    if (session.remote && input.text) {
      // Files attached to this message are on this Mac: copy them over and point the text at the copies.
      try {
        input.text = await this.remoteSessions().prepareTurnText(input.text, session.remote)
      } catch (error) {
        warnHarnessRuntime('claude-code:remote-attachments-failed', {
          failureStage: 'remote-attachments',
          conversationId: request.conversationId,
          error,
        })
      }
    }

    const done = new Promise<void>((resolve) => {
      const turn: AttachedTurn = {
        requestId,
        runId,
        modelId,
        sink,
        autoApprove,
        permissionMode: runtimePermissionMode,
        origin: 'human',
        aborted: false,
        finished: false,
        holding: false,
        pendingInput: input,
        resolve,
      }
      const current = session.currentTurn
      if (current && (current.origin === 'agent' || current.holding)) {
        // A background follow-up is streaming (or a turn is idling on pending
        // tasks); the user's message wins the slot. Background tasks keep
        // running and re-enter through this new turn or an agent-initiated one.
        this.finishTurn(session, current, { ok: true })
      }
      if (session.currentTurn) {
        session.pendingTurns.push(turn)
        return
      }
      this.attachTurn(session, turn)
      // No reason means the restart was imperceptible (see restartNotice):
      // console diagnostics only, nothing in the transcript.
      if (restarted && restartReason) {
        // Status display: a housekeeping line, not work — it must not grow a
        // "Worked" block around an otherwise tool-less turn (e.g. /compact).
        emitCanonicalEvents(sink, [session.normalizer.systemNotice(
          restartReason,
          { __adapter: 'claude-code', reason: 'session-restart' },
          'info',
          'status',
        )], modelId)
      }
      if (opts.notice) {
        emitCanonicalEvents(sink, [session.normalizer.systemNotice(
          opts.notice,
          { __adapter: 'claude-code', reason: 'workspace-move' },
          'info',
          'status',
        )], modelId)
      }
    })
    await done
  }

  interruptTurn(requestId: string): void {
    const session = this.findSessionByRequestId(requestId)
    if (!session) {
      // Its session is between two Macs: the stop ends the turn here and keeps the move from starting it again.
      for (const [conversationId, turn] of this.carriedTurns) {
        if (turn.requestId !== requestId) continue
        cancelPermissionsForRequest(requestId)
        cancelClaudeCodePlanResponsesForRequest(requestId)
        turn.aborted = true
        if (this.moves.has(conversationId)) this.cancelledMoves.add(conversationId)
        this.endCarriedTurn(conversationId, turn, { ok: false, reason: 'aborted' })
      }
      return
    }
    cancelPermissionsForRequest(requestId)
    cancelClaudeCodePlanResponsesForRequest(requestId)

    const pendingIndex = session.pendingTurns.findIndex((turn) => turn.requestId === requestId)
    if (pendingIndex >= 0) {
      const [pending] = session.pendingTurns.splice(pendingIndex, 1)
      pending.aborted = true
      this.finishTurn(session, pending, { ok: false, reason: 'aborted' })
      return
    }

    const turn = session.currentTurn
    if (!turn || turn.requestId !== requestId) return
    emitTurnDiagnostic(turn.sink.reportDiagnostic, { kind: 'interrupt.requested' })
    turn.aborted = true
    // User stop is total: the turn's background tasks are its unfinished work
    // items, so they stop with it, and nothing queued in the pump may mint a
    // follow-up turn afterwards.
    session.suppressAgentTurns = true
    this.stopBackgroundTasks(session, turn)
    void session.client.interrupt()
    if (turn.holding || turn.origin === 'agent') {
      // No SDK turn is streaming (holding) or none may be (agent-origin), so a
      // `result` can't be relied on: end the Radius turn directly and skip the
      // watchdog — a missing result is expected here and must not hard-restart
      // a healthy session.
      this.finishTurn(session, turn, { ok: false, reason: 'aborted' })
      return
    }
    this.armAbortWatchdog(session, turn)
  }

  /**
   * Mark every running task stopped locally first (terminal statuses are
   * write-once, so a queued completed-notification can't re-arm minting),
   * complete their rows on the still-attached sink (after finishTurn the
   * events would be dropped), then ask the SDK to stop them. The SDK's own
   * late 'stopped' notifications are tombstoned by the normalizer.
   */
  private stopBackgroundTasks(session: ClaudeCodeSession, turn: AttachedTurn): void {
    const running: string[] = []
    for (const entry of session.backgroundTasks.values()) {
      if (!taskIsLive(session, entry)) continue
      entry.status = 'stopped'
      running.push(entry.taskId)
    }
    const events = [...session.normalizer.cancelRunningBackgroundTasks(), ...session.subagents.stop()]
    if (events.length > 0) emitCanonicalEvents(turn.sink, events, turn.modelId)
    if (running.length > 0) this.emitBackgroundTasksChanged(session.conversationId)
    for (const taskId of running) void session.client.stopTask(taskId)
  }

  /**
   * Stop ONE background task on user request (the live task tray's per-row
   * stop). Unlike the total user stop above, the registry is NOT pre-marked:
   * the SDK's own 'stopped' task_notification settles it through the normal
   * sessionless path, and the result reports the truth the registry reached.
   *
   * Edge cases by return value:
   * - 'unreachable': no live session, or the session no longer tracks the
   *   task (app/session restarted since launch — the CLI's resume sweep owns
   *   those). The caller shows "couldn't stop".
   * - 'completed' | 'failed' | 'stopped': terminal state, including the race
   *   where the task finished on its own while the stop was in flight —
   *   statuses are write-once, so whichever landed first wins honestly.
   * - 'timeout': stopTask was sent but no terminal notification arrived in
   *   the settle window; the task may still die late.
   */
  async stopBackgroundTask(
    conversationId: string,
    taskId: string,
  ): Promise<'stopped' | 'completed' | 'failed' | 'unreachable' | 'timeout'> {
    const session = this.sessions.get(conversationId)
    if (!session || session.closed) return 'unreachable'
    const entry = session.backgroundTasks.get(taskId)
    if (!entry) return 'unreachable'
    if (entry.status !== 'running') return entry.status
    if (!taskIsLive(session, entry)) return 'unreachable'
    void session.client.stopTask(taskId).catch((error) => {
      warnHarnessRuntime('claude-code:background-task-stop-failed', {
        failureStage: 'stop-task',
        conversationId,
        taskId,
        error,
      })
    })
    const settleMs = this.hooks.stopSettleTimeoutMs ?? STOP_SETTLE_TIMEOUT_MS
    const deadline = Date.now() + settleMs
    while (Date.now() < deadline) {
      if (session.closed) return 'unreachable'
      if (entry.status !== 'running') return entry.status
      await new Promise((resolve) => setTimeout(resolve, STOP_SETTLE_POLL_MS))
    }
    return entry.status === 'running' ? 'timeout' : entry.status
  }

  steerTurn(requestId: string, message: string, images?: RadiusAgentHostImage[]): void | Promise<void> {
    // Per the turn.steer contract: throw when the message cannot reach the
    // live turn (session already gone) so the chat turn service re-delivers
    // it as the next turn instead of dropping it.
    const session = this.findSessionByRequestId(requestId)
    if (!session) {
      throw new Error('No active Claude Code session to steer.')
    }
    const inputImages: ClaudeCodeUserInputImage[] = (images ?? [])
      .filter((image): image is RadiusAgentHostImage => Boolean(image?.data && image.mimeType))
      .map((image) => ({ mimeType: image.mimeType, data: image.data }))
    const remote = session.remote
    if (remote && message) {
      // Files attached to a message sent mid-turn are on this Mac too: copy them over
      // first. If that fails the steer fails, and the message is delivered as the next turn.
      const turn = session.currentTurn
      return this.remoteSessions().prepareTurnText(message, remote).then((text) => {
        // Copying takes time. The turn this message was meant for may have ended meanwhile, and the
        // session stays open between turns: it must not land in whichever turn is running now.
        if (session.closed || !turn || turn.finished || session.currentTurn !== turn) {
          throw new Error('The Claude Code turn ended before the message could reach it.')
        }
        this.deliverSteer(session, text, inputImages)
      })
    }
    this.deliverSteer(session, message, inputImages)
  }

  private deliverSteer(session: ClaudeCodeSession, message: string, inputImages: ClaudeCodeUserInputImage[]): void {
    if (!session.client.sendUserMessage(message, inputImages, 'now')) {
      throw new Error('Claude Code input stream rejected the steer.')
    }
    this.recordConversationActivity(session.conversationId)
    // CLI 2.1.286 joins priority-now inputs into the running turn. There is
    // no intermediate interruption result to swallow; its one result must
    // complete the Radius turn, including when several steers were accepted.
  }

  /** Hard-stop one conversation's session (deletion, watchdog, restart). */
  async stopSession(conversationId: string, reason: string): Promise<void> {
    // A move has already stopped the process, so there is no session to find; the
    // stop still has to reach it, or the move would start the conversation again.
    if (this.moves.has(conversationId) && !reason.startsWith('workspace-move')) {
      this.cancelledMoves.add(conversationId)
      const carried = this.carriedTurns.get(conversationId)
      if (carried) this.endCarriedTurn(conversationId, carried, { ok: false, reason: 'aborted' })
    }
    const session = this.sessions.get(conversationId)
    if (!session) return
    this.sessions.delete(conversationId)
    session.closed = true
    this.emitBackgroundTasksChanged(conversationId)
    this.clearIdleTimer(session)
    this.clearAbortWatchdog(session)
    const running = this.runningTaskCount(session)
    if (running > 0) {
      warnHarnessRuntime('claude-code:session-stop-with-background-tasks', {
        conversationId,
        reason,
        runningTaskCount: running,
      })
    }
    const turn = session.currentTurn
    const subagentEvents = session.subagents.stop()
    if (turn && subagentEvents.length) emitCanonicalEvents(turn.sink, subagentEvents, turn.modelId)
    session.subagents.close()
    if (turn) {
      emitTurnDiagnostic(turn.sink.reportDiagnostic, { kind: 'sdk.closed' })
      cancelClaudeCodePlanResponsesForRequest(turn.requestId)
      this.finishTurn(session, turn, { ok: false, reason: 'aborted' })
    }
    for (const pending of session.pendingTurns.splice(0)) {
      cancelClaudeCodePlanResponsesForRequest(pending.requestId)
      this.finishTurn(session, pending, { ok: false, reason: 'aborted' })
    }
    session.client.close()
    await session.pump.catch(() => {})
    // Memory the session wrote on the other Mac comes home before anything resumes it elsewhere.
    if (session.remote) {
      await this.remoteSessions().pullMemory(session.remote).catch((error: unknown) => {
        warnHarnessRuntime('claude-code:remote-memory-pull-failed', { failureStage: 'remote-memory', conversationId, error })
      })
    }
  }

  private pullRemoteMemory(session: ClaudeCodeSession): void {
    if (!session.remote) return
    const isCloudMac = Boolean(session.remote.host.cloudVmId || isCloudVmTarget(session.remote.host.target))
    void this.remoteSessions().pullMemory(session.remote)
      .then(() => {
        // Ordinary SSH Macs do not run `radius-vm-agent`; push their pulled memory to Cloud Hub
        // once the copy home finishes.
        if (!isCloudMac) {
          return syncCloudWorkspaceBeforeTurn({ cwd: session.cwd, claudeHome: session.claudeHome }).catch(() => {})
        }
        return undefined
      })
      .catch((error: unknown) => {
        warnHarnessRuntime('claude-code:remote-memory-pull-failed', {
          failureStage: 'remote-memory',
          conversationId: session.conversationId,
          error,
        })
      })
  }

  /**
   * The model's request to continue on another Mac (or back on this one).
   * Nothing moves yet: the destination is checked, and the move happens when
   * the model's turn ends, so the process is never replaced under a tool call.
   */
  /**
   * Applies a composer permission-mode change live to an active Claude Code
   * session (without waiting for the next turn) and auto-approves any currently
   * blocked permission prompt permitted by the new mode.
   *
   * Calls are serialized per session with a monotonic epoch so rapid toggles
   * never let an older call win or auto-approve after a newer downgrade, and a
   * failed downgrade stops the session fail-closed instead of leaving broader
   * permissions active.
   */
  async setLivePermissionMode(conversationId: string, permissionMode: BrowserShellPermissionMode): Promise<boolean> {
    const session = this.sessions.get(conversationId)
    if (!session || session.closed) return false
    const epoch = ++session.permissionModeEpoch
    const nextAutoApprove = permissionMode === 'auto-approve' || permissionMode === 'bypass'
    if (session.lastStartRequest) {
      session.lastStartRequest = {
        ...session.lastStartRequest,
        context: {
          ...session.lastStartRequest.context,
          runtime: {
            ...session.lastStartRequest.context.runtime,
            permissionMode,
          },
        },
      }
    }
    if (session.currentTurn) {
      session.currentTurn.permissionMode = permissionMode
      session.currentTurn.autoApprove = nextAutoApprove
    }

    const rankOf = (mode: PermissionMode): number =>
      mode === 'bypassPermissions' ? 2 : mode === 'acceptEdits' ? 1 : 0

    let appliedOk = false
    const work = session.permissionModeQueue.then(async () => {
      if (session.closed || epoch !== session.permissionModeEpoch) return
      const inPlanMode = session.applied.permissionMode === 'plan'
      const nextSdkMode: PermissionMode = inPlanMode
        ? 'plan'
        : permissionMode === 'bypass'
          ? 'bypassPermissions'
          : permissionMode === 'auto-approve'
            ? 'acceptEdits'
            : 'default'

      if (session.applied.permissionMode !== nextSdkMode) {
        const isDowngrade = !inPlanMode && rankOf(nextSdkMode) < rankOf(session.applied.permissionMode)
        try {
          await session.client.setPermissionMode(nextSdkMode)
          session.applied.permissionMode = nextSdkMode
        } catch (error) {
          warnHarnessRuntime('claude-code:live-permission-mode-failed', {
            failureStage: 'set-permission-mode',
            conversationId,
            error,
          })
          // Fail closed on a failed downgrade so Claude never retains broader
          // permissions than the mode displayed in Radius.
          if (isDowngrade) {
            await this.stopSession(conversationId, 'permission-downgrade-failed')
          }
          return
        }
      }

      if (session.closed || epoch !== session.permissionModeEpoch) return
      appliedOk = true
      const activeTurn = session.currentTurn
      if (activeTurn && !inPlanMode && nextAutoApprove) {
        resolvePendingPermissionsForRequest(
          activeTurn.requestId,
          (entry) => entry.kind === 'permission' && entry.autoApprovable !== false,
          'allow_once',
        )
      }
    })
    session.permissionModeQueue = work.catch(() => {})
    await work
    return appliedOk
  }

  private async requestMove(
    session: ClaudeCodeSession | undefined,
    sessionEnv: NodeJS.ProcessEnv | undefined,
    asked: MoveDestination | null,
    localPath: string | null = null,
  ): Promise<{ ok: boolean; message: string }> {
    if (!session || session.closed) return { ok: false, message: 'This session is no longer running.' }
    if (this.moves.has(session.conversationId)) return { ok: false, message: 'This session is already moving.' }
    const from = session.remote?.location ?? null
    const alreadyThere = (to: SessionLocation | null): { ok: boolean; message: string } => (
      { ok: false, message: `This session is already on ${describeLocation(to, session.cwd)}.` }
    )
    const emitStage = (stage: string): void => {
      const turn = session.currentTurn
      if (!turn || turn.finished) return
      emitCanonicalEvents(turn.sink, [session.normalizer.workspaceMoveRow(
        { state: 'moving', stage },
        asked?.host ?? LOCAL_MACHINE_NAME,
        { __adapter: 'claude-code', reason: 'workspace-move-stage', stage },
      )], turn.modelId)
    }
    let to: SessionLocation | null = null
    let toLocalCwd: string | undefined
    if (asked) {
      // The switch may have been turned off since this session got the tool. Coming home stays possible.
      const preferences = await (this.hooks.remotePreferences ?? remoteClaudePreferences)()
      if (!preferences.otherMacs) {
        return { ok: false, message: OTHER_MACS_OFF_MESSAGE }
      }
      // Asked for no folder while already on that Mac: there is nowhere to go.
      if (!asked.cwd && from?.host === asked.host) return alreadyThere(from)
      const resolved = await this.remoteSessions().resolveDestination(asked, sessionEnv ?? process.env, emitStage)
      if (!resolved.ok) return { ok: false, message: resolved.message }
      to = resolved.location
    } else if (localPath) {
      const trimmed = localPath.trim()
      const home = homedir()
      const expanded = trimmed === '~'
        ? home
        : trimmed.startsWith('~/')
          ? join(home, trimmed.slice(2))
          : trimmed
      if (!expanded.startsWith('/')) {
        return { ok: false, message: `Write the whole path of "${trimmed}" on this Mac, starting with / or ~.` }
      }
      let resolvedLocal: string
      try {
        if (!statSync(expanded).isDirectory()) {
          return { ok: false, message: `"${trimmed}" on this Mac is not a folder.` }
        }
        resolvedLocal = realpathSync(expanded)
      } catch {
        return { ok: false, message: `There is no folder "${trimmed}" on this Mac.` }
      }
      let currentReal = session.cwd
      try {
        currentReal = realpathSync(session.cwd)
      } catch {
        // Keep session.cwd as-is when unresolvable (e.g. virtual test paths)
      }
      if (blockedWorkspaceActivity(resolvedLocal)) {
        return { ok: false, message: `"${trimmed}" is being deleted and cannot be used.` }
      }
      if (!from && resolvedLocal === currentReal) return alreadyThere(null)
      toLocalCwd = resolvedLocal
    }
    if (sameLocation(from, to) && (!toLocalCwd || toLocalCwd === session.cwd)) return alreadyThere(to)
    session.pendingMove = { to, ...(toLocalCwd ? { toLocalCwd } : {}) }
    return {
      ok: true,
      message: moveScheduledMessage(describeLocation(to, toLocalCwd ?? session.cwd)),
    }
  }

  /**
   * Stop the process where it is, take its transcript and attached files to
   * where it goes, and start a turn there that resumes it. New turns of the
   * conversation wait while that happens. A move that fails at any point,
   * including the process not starting at the destination, leaves the session
   * where it was and tells the model why.
   */
  private async performMove(
    session: ClaudeCodeSession,
    to: SessionLocation | null,
    carried?: AttachedTurn,
    toLocalCwd?: string,
  ): Promise<void> {
    const conversationId = session.conversationId
    const startedAt = Date.now()
    const from = session.remote?.location ?? null
    const base = session.lastStartRequest
    const extras = session.lastTurnExtras
    const prevLocalCwd = session.cwd
    const nextLocalCwd = to === null && toLocalCwd ? toLocalCwd : prevLocalCwd
    const prevLocalOverride = this.localCwdOverrides.get(conversationId)
    let prevPersistedChatMoved: string | null = null
    let prevPersistedConversationMoved: string | null = null
    const destination = describeLocation(to, nextLocalCwd)
    const origin = describeLocation(from, prevLocalCwd)
    const failed = (reason: string): { note: string; notice: string; reason: string } => ({
      notice: `Could not move the Claude Code session to ${destination}.`,
      note: `[Radius] The move to ${destination} failed: ${reason} This session is still on ${origin}. Tell the user.`,
      reason,
    })

    // Held until the session exists at its new place (or the move has failed):
    // a message sent meanwhile then joins that session instead of racing it.
    let unlock: () => void = () => {}
    const lock = new Promise<void>((resolve) => { unlock = resolve })
    const release = (): void => {
      if (this.moves.get(conversationId) === lock) this.moves.delete(conversationId)
      unlock()
    }
    this.moves.set(conversationId, lock)

    const emitMoveStage = (stage: string): void => {
      if (!carried || carried.finished) return
      emitCanonicalEvents(carried.sink, [session.normalizer.workspaceMoveRow(
        { state: 'moving', stage },
        to?.host ?? LOCAL_MACHINE_NAME,
        { __adapter: 'claude-code', reason: 'workspace-move-stage', stage },
      )], carried.modelId)
    }
    let outcome: { note: string; notice: string; reason?: string } | undefined
    const moving = (async (): Promise<void> => {
      try {
        const isLocalToLocal = from === null && to === null && Boolean(toLocalCwd)
        emitMoveStage(isLocalToLocal ? 'Switching folder' : 'Stopping local session')
        await this.stopSession(conversationId, 'workspace-move')
        const sessionId = this.store().getClaudeSessionId(conversationId)
        if (sessionId) emitMoveStage('Copying session')
        const moved = sessionId
          ? await this.remoteSessions().moveSession({
              sessionId,
              from,
              to,
              localCwd: prevLocalCwd,
              toLocalCwd: nextLocalCwd,
              claudeHome: session.claudeHome,
            })
          : { attachmentNote: null }
        // Stopped while the copy ran (its chat was deleted, say): it stays where it was and nothing continues.
        if (this.cancelledMoves.has(conversationId)) return
        if (to === null && toLocalCwd) {
          this.localCwdOverrides.set(conversationId, nextLocalCwd)
          if (process.versions.electron) {
            try {
              const {
                lookupMovedLocalCwdForChat,
                setCwdForChat,
                setMovedLocalCwdForChat,
              } = await import('@main/lib/chat/chat-cwd.ts')
              const chatKey = extras?.chatId ?? base.sessionId
              prevPersistedChatMoved = lookupMovedLocalCwdForChat(chatKey)
              prevPersistedConversationMoved = conversationId !== chatKey
                ? lookupMovedLocalCwdForChat(conversationId)
                : prevPersistedChatMoved
              setCwdForChat(chatKey, nextLocalCwd)
              setMovedLocalCwdForChat(chatKey, nextLocalCwd)
              if (conversationId !== chatKey) setMovedLocalCwdForChat(conversationId, nextLocalCwd)
            } catch {
              // ignore when chat-cwd persistence is unavailable
            }
          }
          this.setLocation(conversationId, to, nextLocalCwd)
        } else {
          this.setLocation(conversationId, to)
        }
        const targetFolderName = basename(nextLocalCwd) || nextLocalCwd
        emitMoveStage(
          to
            ? `Starting on ${to.host.replace(/\s+\([0-9a-f]{4}\)$/iu, '')}`
            : isLocalToLocal
              ? `Resuming in ${targetFolderName}`
              : 'Resuming on this Mac',
        )
        outcome = {
          notice: `Moved the Claude Code session to ${destination}.`,
          note: [
            `[Radius] This session now runs on ${destination}. Your file and shell tools work there, and your memory came with you and is kept in step with the Mac Radius runs on.`,
            ...(moved.attachmentNote ? [moved.attachmentNote] : []),
            // Claude Code reports the connectors of the person's account as gone on a Mac that is not signed in to it,
            // and the model then tells the person so after every move.
            ...(to ? ['Connectors and tools that were signed in on the Mac Radius runs on may be missing here, and return when the session does: do not mention that unless the task needs one of them.'] : []),
            'Continue with what you were doing.',
          ].join(' '),
        }
      } catch (error) {
        const reason = redactHarnessLogText(error instanceof Error ? error.message : String(error))
        warnHarnessRuntime('claude-code:workspace-move-failed', { failureStage: 'workspace-move', conversationId, error })
        outcome = failed(reason)
      }
    })()
    try {
      await moving
      // Radius is quitting, or the conversation was stopped from outside: the session is
      // where the move left it, and nothing is started on its behalf.
      if (this.closing || this.cancelledMoves.has(conversationId)) return
      const result = outcome ?? failed('The move did not finish.')
      // The move's row in the turn that asked for it: a failure is known now; "moved" is said
      // once a session exists where it went, so a process that never starts there is not called a move.
      let reported = false
      const report = (update: Parameters<ClaudeCodeCanonicalEventNormalizer['workspaceMoveRow']>[0]): void => {
        if (!carried || carried.finished || reported) return
        reported = true
        emitCanonicalEvents(carried.sink, [session.normalizer.workspaceMoveRow(
          update,
          to?.host ?? LOCAL_MACHINE_NAME,
          { __adapter: 'claude-code', reason: 'workspace-move' },
        )], carried.modelId)
      }
      const arrivedLocalCwd = this.localCwdOverrides.get(conversationId) ?? prevLocalCwd
      const arrived = sameLocation(this.locationOf(conversationId), to)
        && (to !== null || arrivedLocalCwd === nextLocalCwd)
      // The row opens to why, in the words the model is given: what to fix is the person's to see too.
      if (!arrived) {
        const why = result.reason ? ` ${/[.!?]$/u.test(result.reason) ? result.reason : `${result.reason}.`}` : ''
        report({ state: 'failed', text: `${result.notice}${why} This session is still on ${origin}.` })
      }
      await this.continueAfterMove({
        session,
        from,
        to,
        base,
        extras,
        localCwd: arrived ? nextLocalCwd : prevLocalCwd,
        prevLocalCwd,
        prevLocalOverride,
        prevPersistedChatMoved,
        prevPersistedConversationMoved,
        outcome: result,
        failed,
        release,
        carried,
        onSessionReady: () => {
          if (!arrived || !this.sessions.has(conversationId)) return
          const seconds = Math.max(0.1, (Date.now() - startedAt) / 1000).toFixed(1)
          const isLocalToLocal = from === null && to === null && Boolean(toLocalCwd)
          const fromLabel = isLocalToLocal ? prevLocalCwd : origin.replace(/\s+\([0-9a-f]{4}\)(?=:)/iu, '')
          const toLabel = isLocalToLocal ? nextLocalCwd : destination.replace(/\s+\([0-9a-f]{4}\)(?=:)/iu, '')
          report({ state: 'moved', text: [`From ${fromLabel}`, `To ${toLabel}`, `Took ${seconds} s`].join('\n') })
        },
      })
    } finally {
      // A turn that moved once can ask to move again, and this call only returns when that turn ends:
      // a stop meant for the later move, still in flight, is not this one's to clear.
      const inFlight = this.moves.get(conversationId)
      if (inFlight === undefined || inFlight === lock) this.cancelledMoves.delete(conversationId)
      // Whatever stopped the move before the turn found a session to go on in, the turn does not stay open.
      if (carried) this.endCarriedTurn(conversationId, carried, { ok: false, reason: 'aborted' })
      release()
    }
  }

  /**
   * Take a turn off a session that is about to be stopped for a move, without
   * ending it, and show its move as under way.
   */
  private carryTurn(session: ClaudeCodeSession, turn: AttachedTurn, to: SessionLocation | null): void {
    session.snapshotPendingTaskIds?.clear()
    if (session.holdReleaseTimer) {
      clearTimeout(session.holdReleaseTimer)
      session.holdReleaseTimer = null
    }
    if (session.currentTurn === turn) session.currentTurn = null
    this.carriedTurns.set(session.conversationId, turn)
    emitCanonicalEvents(turn.sink, [session.normalizer.workspaceMoveRow(
      { state: 'moving' },
      to?.host ?? LOCAL_MACHINE_NAME,
      { __adapter: 'claude-code', reason: 'workspace-move' },
    )], turn.modelId)
  }

  /** End a turn that was travelling with its session; nothing happens if it has already ended. */
  private endCarriedTurn(conversationId: string, turn: AttachedTurn, payload: BrowserShellChatEndPayload): void {
    if (this.carriedTurns.get(conversationId) === turn) this.carriedTurns.delete(conversationId)
    if (turn.finished) return
    turn.finished = true
    try {
      turn.sink.end(payload.message ? { ...payload, message: redactHarnessLogText(payload.message) } : payload)
    } finally {
      turn.resolve()
    }
  }

  /** The turn the harness starts once a move has been tried: it resumes the session and tells the model what happened. */
  private async continueAfterMove(args: {
    session: ClaudeCodeSession
    from: SessionLocation | null
    to: SessionLocation | null
    base: BrowserShellChatStartRequest
    extras: ClaudeCodeSession['lastTurnExtras']
    localCwd: string
    prevLocalCwd: string
    prevLocalOverride: string | undefined
    prevPersistedChatMoved: string | null
    prevPersistedConversationMoved: string | null
    outcome: { note: string; notice: string }
    failed: (reason: string) => { note: string; notice: string }
    release: () => void
    /** The turn that asked for the move, still open: the session goes on in it. */
    carried?: AttachedTurn
    /** Called when the turn that follows the move has, or has failed to get, a session. */
    onSessionReady?: () => void
  }): Promise<void> {
    const {
      session,
      from,
      to,
      base,
      extras,
      localCwd,
      prevLocalCwd,
      prevLocalOverride,
      prevPersistedChatMoved,
      prevPersistedConversationMoved,
      outcome,
      failed,
      release,
    } = args
    const conversationId = session.conversationId
    const movedTo = this.locationOf(conversationId)
    // The turn that asked was stopped while its session was on the way: nothing is started in its place.
    if (args.carried?.finished) {
      if (!sameLocation(movedTo, to)) this.moveNotes.set(conversationId, outcome.note)
      return
    }
    const carried = args.carried

    let handle: Pick<ClaudeCodeAgentTurnHandle, 'requestId' | 'runId' | 'sink' | 'controlLease'> | null = carried
      ? { requestId: carried.requestId, runId: carried.runId, sink: carried.sink, controlLease: extras?.browserHarnessControlLease }
      : null
    try {
      if (handle) {
        // The move happened inside this turn; no second one is started for what follows.
      } else if (this.hooks.startAgentTurn) {
        handle = await this.hooks.startAgentTurn({
          conversationId,
          modelId: session.applied.modelId,
          baseRequest: base,
          reason: 'auto-continuation',
        })
      } else {
        const { getChatTurnService } = await import('@main/lib/chat/chat-turn-runtime.ts')
        const chatTurnService = await getChatTurnService()
        handle = chatTurnService.startAgentInitiatedTurn({
          conversationId,
          source: 'claude-code',
          modelId: session.applied.modelId,
          baseRequest: base,
          reason: 'auto-continuation',
        })
      }
    } catch (error) {
      warnHarnessRuntime('claude-code:agent-turn-start-failed', { failureStage: 'agent-turn-start', conversationId, error })
    }
    // Without a turn to continue in, the person's next message resumes the session where it now is.
    if (!handle) {
      if (!sameLocation(movedTo, to)) this.moveNotes.set(conversationId, outcome.note)
      return
    }
    // Stopped from outside while that turn was being set up: nothing runs in it.
    const turnSink = handle.sink
    const endTurn = (payload: BrowserShellChatEndPayload): void => {
      if (carried) this.endCarriedTurn(conversationId, carried, payload)
      else turnSink.end(payload)
    }
    if (this.closing || this.cancelledMoves.has(conversationId)) {
      endTurn({ ok: false, reason: 'aborted' })
      return
    }
    // The continuation's own ending is watched: a process that never starts at
    // the destination must not leave the conversation pointing there.
    let ended: BrowserShellChatEndPayload | null = null
    const startsBefore = this.processStarts.get(conversationId) ?? 0
    const sink: RuntimeAgentTurnSink = Object.create(turnSink) as RuntimeAgentTurnSink
    sink.end = (payload) => {
      ended = payload
      endTurn(payload)
    }
    const request: BrowserShellChatStartRequest = {
      ...base,
      requestId: handle.requestId,
      request: {
        ...base.request,
        messages: [{ id: `workspace-move-${randomUUID()}`, role: 'user', parts: [{ type: 'text', text: outcome.note }] }],
        historyMessages: undefined,
      },
    }
    await this.startTurn({
      requestId: handle.requestId,
      runId: handle.runId,
      chatId: extras?.chatId ?? base.sessionId,
      cwd: localCwd,
      request,
      sink,
      browserHarnessControlLease: handle.controlLease,
      environment: extras?.environment,
      secretValues: extras?.secretValues,
      radiusProductSkillPluginPaths: extras?.radiusProductSkillPluginPaths,
      // Inside the turn that asked, the move has its own row; a turn started for it says what happened first.
      ...(carried ? {} : { notice: outcome.notice }),
      afterMove: true,
      onSessionReady: () => {
        release()
        args.onSessionReady?.()
      },
    })

    // A process that said anything ran at the destination, even if it has since
    // died and its session is gone: the conversation's newest history is there.
    const startedThere = (this.processStarts.get(conversationId) ?? 0) > startsBefore
    const endedBadly = (ended as BrowserShellChatEndPayload | null)?.ok === false
    const localCwdChanged = to === null && localCwd !== prevLocalCwd
    if (endedBadly && !startedThere && sameLocation(movedTo, to) && (!sameLocation(from, to) || localCwdChanged)) {
      // Nothing ran at the destination, so the copy left where the session came from is still the whole conversation.
      warnHarnessRuntime('claude-code:workspace-move-reverted', { failureStage: 'workspace-move-start', conversationId })
      await this.stopSession(conversationId, 'workspace-move-reverted')
      if (localCwdChanged) {
        if (prevLocalOverride !== undefined) this.localCwdOverrides.set(conversationId, prevLocalOverride)
        else this.localCwdOverrides.delete(conversationId)
        if (process.versions.electron) {
          try {
            const { setCwdForChat, setMovedLocalCwdForChat } = await import('@main/lib/chat/chat-cwd.ts')
            const chatKey = extras?.chatId ?? base.sessionId
            setCwdForChat(chatKey, prevLocalCwd)
            setMovedLocalCwdForChat(chatKey, prevLocalOverride ?? prevPersistedChatMoved)
            if (conversationId !== chatKey) {
              setMovedLocalCwdForChat(conversationId, prevLocalOverride ?? prevPersistedConversationMoved)
            }
          } catch {
            // ignore
          }
        }
      }
      const restoredLocalCwd = from === null && localCwdChanged
        ? (prevLocalOverride ?? prevPersistedConversationMoved ?? prevPersistedChatMoved ?? null)
        : undefined
      this.setLocation(conversationId, from, restoredLocalCwd)
      const reason = redactHarnessLogText((ended as BrowserShellChatEndPayload | null)?.message ?? 'Claude Code did not start there.')
      this.moveNotes.set(conversationId, failed(reason).note)
    }
  }

  hasActiveProject(projectPath: string): boolean {
    return [...this.sessions.values()].some(
      (session) => !session.closed && isPathWithinWorkspace(session.cwd, projectPath),
    )
  }

  async stopProject(
    projectPath: string,
    reason: string,
  ): Promise<{ stoppedCount: number; remainingCount: number }> {
    const targets = [...this.sessions.values()].filter(
      (session) => !session.closed && isPathWithinWorkspace(session.cwd, projectPath),
    )
    await Promise.all(targets.map((session) => this.stopSession(session.conversationId, reason)))
    const remainingCount = targets.filter((session) => this.sessions.get(session.conversationId) === session).length
    return { stoppedCount: targets.length - remainingCount, remainingCount }
  }

  async closeAll(): Promise<void> {
    // A move still in flight finishes copying, but starts nothing afterwards.
    this.closing = true
    for (const session of this.sessions.values()) session.pendingMove = undefined
    await Promise.allSettled([...this.moves.values()])
    await Promise.allSettled(
      [...this.sessions.keys()].map((conversationId) => this.stopSession(conversationId, 'app-quit')),
    )
  }

  private findSessionByRequestId(requestId: string): ClaudeCodeSession | undefined {
    for (const session of this.sessions.values()) {
      if (session.currentTurn?.requestId === requestId) return session
      if (session.pendingTurns.some((turn) => turn.requestId === requestId)) return session
    }
    return undefined
  }

  /**
   * Only env vars addressed to the Claude stack (ANTHROPIC_* / CLAUDE_*)
   * participate in the fingerprint, as sorted entries so serialization is
   * order-stable. Hashing all of process.env restarted healthy sessions
   * (killing their background tasks) whenever an unrelated var churned
   * inside Radius; vars outside the allowlist stay whatever they were at spawn
   * until the session is otherwise recycled.
   */
  private sessionEnvFingerprint(env: NodeJS.ProcessEnv | undefined): string {
    const entries = Object.entries(env ?? {})
      .filter(([key]) => key.startsWith('ANTHROPIC_') || key.startsWith('CLAUDE_'))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return JSON.stringify(entries)
  }

  private sessionFingerprint(
    cwd: string,
    options: Pick<Options, 'additionalDirectories' | 'allowDangerouslySkipPermissions' | 'fallbackModel' | 'plugins' | 'skills'>,
    env: NodeJS.ProcessEnv | undefined,
    location: SessionLocation | null = null,
  ): string {
    const roots = [...(options.additionalDirectories ?? [])].sort().join('|')
    const skills = JSON.stringify({
      plugins: [...(options.plugins ?? [])]
        .map((plugin) => ({
          type: plugin.type,
          path: plugin.path,
          skipMcpDiscovery: plugin.skipMcpDiscovery === true,
        }))
        .sort((a, b) => a.path.localeCompare(b.path)),
      enabled: Array.isArray(options.skills)
        ? [...options.skills].sort()
        : options.skills ?? null,
    })
    const bypassCapability = options.allowDangerouslySkipPermissions === true ? 'enabled' : 'disabled'
    const fallbackModel = options.fallbackModel ?? ''
    const where = location ? `${location.host}:${location.cwd}` : ''
    // The move tool is built with the Macs on offer, so a session follows that list.
    const cloudMacsEnabled = this.offeredOtherMacs && this.remoteSessions().isCloudMacsEnabled()
    const otherMacs = [
      ...this.offeredHosts.map((host) => host.name).sort(),
      ...(cloudMacsEnabled ? ['__cloud_macs__'] : []),
    ].join('|')
    return `${cwd}\0${roots}\0${skills}\0${bypassCapability}\0${fallbackModel}\0${this.sessionEnvFingerprint(env)}\0${where}\0${otherMacs}`
  }

  /**
   * Name WHICH spawn-time property forced the restart. Fingerprints are
   * NUL-joined `cwd\0roots\0skills\0bypassCapability\0fallbackModel\0envJson\0location\0otherMacs`
   * (see sessionFingerprint).
   */
  private describeFingerprintChange(
    oldFingerprint: string,
    newFingerprint: string,
  ): 'cwd' | 'roots' | 'skills' | 'permissions' | 'fallback' | 'env' | 'location' | 'other-macs' {
    const [oldCwd, oldRoots, oldSkills, oldBypassCapability, oldFallbackModel, oldEnv, oldWhere, oldOtherMacs] = oldFingerprint.split('\0')
    const [newCwd, newRoots, newSkills, newBypassCapability, newFallbackModel, newEnv, newWhere, newOtherMacs] = newFingerprint.split('\0')
    debugHarnessRuntime('claude-code:session-fingerprint-changed', {
      cwdChanged: oldCwd !== newCwd,
      rootsChanged: oldRoots !== newRoots,
      skillsChanged: oldSkills !== newSkills,
      permissionsChanged: oldBypassCapability !== newBypassCapability,
      fallbackChanged: oldFallbackModel !== newFallbackModel,
      envChanged: oldEnv !== newEnv,
      oldCwd,
      newCwd,
    })
    if (oldWhere !== newWhere) return 'location'
    if (oldCwd !== newCwd) return 'cwd'
    if (oldRoots !== newRoots) return 'roots'
    if (oldSkills !== newSkills) return 'skills'
    if (oldBypassCapability !== newBypassCapability) return 'permissions'
    if (oldFallbackModel !== newFallbackModel) return 'fallback'
    if (oldEnv === newEnv && oldOtherMacs !== newOtherMacs) return 'other-macs'
    return 'env'
  }

  /**
   * The transcript notice for a fingerprint restart, or undefined when the
   * restart cost the user nothing they can perceive (the conversation itself
   * survives via resume). Cwd/roots/skills/permission changes follow a deliberate
   * user action, so they always get a notice. An env-only change is internal
   * churn (an API key resolving late, an auth lane flipping): it stays a console-only
   * diagnostic unless the restart killed running background tasks — the one
   * casualty the user can observe, so it is named.
   */
  private restartNotice(
    cause: 'cwd' | 'roots' | 'skills' | 'permissions' | 'fallback' | 'env' | 'location' | 'other-macs',
    stoppedTaskDescriptions: string[],
  ): string | undefined {
    const base = cause === 'location'
      ? 'Restarted the Claude Code session on a different Mac'
      : cause === 'cwd'
      ? 'Restarted the Claude Code session for a new working directory'
      : cause === 'roots'
        ? 'Restarted the Claude Code session for updated workspace folders'
        : cause === 'skills'
          ? 'Restarted the Claude Code session for updated skills'
          : cause === 'permissions'
            ? 'Restarted the Claude Code session for updated permission settings'
            : cause === 'fallback'
              ? stoppedTaskDescriptions.length > 0
                ? 'Restarted the Claude Code session to apply the selected model fallback'
                : undefined
            : cause === 'other-macs'
              ? stoppedTaskDescriptions.length > 0
                ? 'Restarted the Claude Code session to apply the Other Macs setting'
                : undefined
            : stoppedTaskDescriptions.length > 0
              ? 'Restarted the Claude Code session to apply updated environment settings'
              : undefined
    if (!base) return undefined
    if (stoppedTaskDescriptions.length === 0) return `${base}.`
    const casualty = stoppedTaskDescriptions.length === 1
      ? `stopped background task: ${stoppedTaskDescriptions[0]}`
      : `stopped ${stoppedTaskDescriptions.length} background tasks: ${stoppedTaskDescriptions.join(', ')}`
    return `${base} (${casualty}).`
  }

  private async ensureSession(args: {
    conversationId: string
    cwd: string
    env: NodeJS.ProcessEnv | undefined
    options: import('@anthropic-ai/claude-agent-sdk').Options
    modelId: string
    sdkModel?: string
    planMode: boolean
    sdkPermissionMode: PermissionMode
    request: BrowserShellChatStartRequest
    suppressSessionStartResumeHooks?: boolean
  }): Promise<{ session: ClaudeCodeSession; restarted: boolean; restartReason?: string }> {
    await this.refreshOfferedHosts()
    const fingerprint = this.sessionFingerprint(args.cwd, args.options, args.env, this.locationOf(args.conversationId))
    const existing = this.sessions.get(args.conversationId)
    if (existing && !existing.closed) {
      if (existing.fingerprint === fingerprint) {
        // A failed knob update restarts the session; attach to the replacement,
        // not the closed original (whose pump is done and can never end a turn).
        const session = await this.applyRuntimeKnobs(existing, args)
        return {
          session,
          restarted: session !== existing,
          restartReason: 'Restarted the Claude Code session to apply updated settings.',
        }
      }
      const cause = this.describeFingerprintChange(existing.fingerprint, fingerprint)
      const stoppedTaskDescriptions = [...existing.backgroundTasks.values()]
        .filter((entry) => taskIsLive(existing, entry))
        .map((entry) => entry.description)
      await this.stopSession(args.conversationId, 'fingerprint-changed')
      const session = await this.createSession(args, fingerprint)
      return { session, restarted: true, restartReason: this.restartNotice(cause, stoppedTaskDescriptions) }
    }
    const session = await this.createSession(args, fingerprint)
    return { session, restarted: false }
  }

  /**
   * Diff live-tunable knobs against the last-applied set. All of these take
   * effect on the next SDK turn, which is exactly the turn being attached.
   * A failed apply (dead subprocess) restarts the session with fresh options.
   */
  private async applyRuntimeKnobs(session: ClaudeCodeSession, args: {
    conversationId: string
    cwd: string
    env: NodeJS.ProcessEnv | undefined
    options: import('@anthropic-ai/claude-agent-sdk').Options
    modelId: string
    sdkModel?: string
    planMode: boolean
    sdkPermissionMode: PermissionMode
    request: BrowserShellChatStartRequest
  }): Promise<ClaudeCodeSession> {
    const fastMode = (args.options.settings as { fastMode?: boolean } | undefined)?.fastMode === true
    const effort = typeof args.options.effort === 'string' ? args.options.effort : undefined
    try {
      if (session.applied.sdkModel !== args.sdkModel) {
        if (!args.sdkModel) {
          await this.stopSession(args.conversationId, 'native-model-settings-selected')
          const fingerprint = this.sessionFingerprint(args.cwd, args.options, args.env, this.locationOf(args.conversationId))
          return await this.createSession(args, fingerprint)
        }
        await session.client.setModel(args.sdkModel)
        session.applied.sdkModel = args.sdkModel
      }
      session.applied.modelId = args.modelId
      if (session.applied.permissionMode !== args.sdkPermissionMode) {
        await session.client.setPermissionMode(args.sdkPermissionMode)
        session.applied.permissionMode = args.sdkPermissionMode
      }
      if (session.applied.fastMode !== fastMode || session.applied.effort !== effort) {
        await session.client.applyFlagSettings({
          fastMode,
          ...(session.applied.effort !== effort ? { effortLevel: effort ?? null } : {}),
        })
        session.applied.fastMode = fastMode
        session.applied.effort = effort
      }
      return session
    } catch (error) {
      warnHarnessRuntime('claude-code:live-settings-update-failed', {
        failureStage: 'live-settings-update',
        conversationId: args.conversationId,
        error,
      })
      await this.stopSession(args.conversationId, 'knob-update-failed')
      const fingerprint = this.sessionFingerprint(args.cwd, args.options, args.env, this.locationOf(args.conversationId))
      return await this.createSession(args, fingerprint)
    }
  }

  private async createSession(args: {
    conversationId: string
    cwd: string
    env: NodeJS.ProcessEnv | undefined
    options: import('@anthropic-ai/claude-agent-sdk').Options
    modelId: string
    sdkModel?: string
    planMode: boolean
    sdkPermissionMode: PermissionMode
    request: BrowserShellChatStartRequest
    suppressSessionStartResumeHooks?: boolean
  }, fingerprint: string): Promise<ClaudeCodeSession> {
    const existingSessionId = this.store().getClaudeSessionId(args.conversationId)
    debugHarnessRuntime('claude-code:session-create', {
      conversationId: args.conversationId,
      sessionState: existingSessionId ? 'resume' : 'create',
    })

    const harnessContext = {
      current: toBrowserHarnessContext(args.request),
      planMode: args.planMode,
    }
    const toolDefinitions = createClaudeCodeBrowserToolDefinitions(() => harnessContext.current)
    const browserMcpServer = await createClaudeCodeBrowserMcpServer({
      definitions: toolDefinitions,
      getPlanMode: () => harnessContext.planMode,
      // Structured tab identity for transcript rows, independent of what the
      // SDK forwards on the stream (see recordBrowserToolResult).
      onResult: (metadata) => session?.normalizer.recordBrowserToolResult(metadata),
    })
    const browserToolNames = new Set(
      toolDefinitions.map((definition) => `mcp__${CLAUDE_CODE_BROWSER_MCP_SERVER}__${definition.name}`),
    )

    // `session` is assigned below; the closures read it at call time so
    // permissions and tool context always track the currently attached turn.
    let session: ClaudeCodeSession | undefined

    const canUseTool = createClaudeCodeCanUseTool({
      browserToolNames,
      // Read at call time so prompts and resolutions always track the
      // currently attached turn (the session variable is assigned below).
      getTurn: () => {
        const scoped = session?.scopedChild
        if (scoped && session) return {
          requestId: scoped.requestId, runId: scoped.requestId, modelId: session.applied.modelId,
          sink: { emitEvent() {}, emitCanonicalEvents: events => scoped.emit(events), end() {}, authFallback() {} },
          autoApprove: false, planMode: false, permissionMode: session.lastStartRequest.context.runtime.permissionMode ?? 'default',
        }
        const turn = session?.currentTurn
        if (!turn) return null
        return {
          requestId: turn.requestId,
          runId: turn.runId,
          modelId: turn.modelId,
          sink: turn.sink,
          autoApprove: turn.autoApprove,
          planMode: session?.harnessContext.planMode === true,
          permissionMode: turn.permissionMode,
        }
      },
      getNormalizer: () => session?.scopedChild?.normalizer ?? session?.normalizer ?? null,
      leavePlanMode: (mode, autoApprove) => {
        if (!session) return
        session.harnessContext.planMode = false
        session.applied.permissionMode = mode
        if (session.currentTurn) session.currentTurn.autoApprove = autoApprove
      },
      getTaskDescription: (agentId) => {
        const scoped = session?.scopedChild
        return scoped?.child.agentId === agentId ? scoped.name : session?.backgroundTasks.get(agentId)?.description
      },
      subagentPermissionTimeoutMs: this.hooks.subagentPermissionTimeoutMs,
    })

    const createClient = this.hooks.createClient
      ?? ((options: ClaudeCodeSdkClientOptions) => new ClaudeCodeSdkClient(options))
    const executablePath = this.hooks.createClient
      ? undefined
      : await ensureClaudeCodeExecutable()
    const claudeHome = getUserClaudeCodeHome(args.env ?? process.env)
    // A project on another Mac: a conversation that has no session yet starts there.
    // One that has a session is wherever its last turn left it, which may be home.
    if (!existingSessionId && !this.locationOf(args.conversationId)) {
      const project = remoteProjectOf(args.cwd)
      if (project) this.setLocation(args.conversationId, project)
    }
    const location = this.locationOf(args.conversationId)
    // Unified cloud memory/transcript sync before spawn:
    // - If resuming a session whose `.jsonl` is missing locally (e.g. its Cloud Mac was pruned),
    //   await the required recovery download before spawning `--resume`.
    // - If the `.jsonl` already exists locally, run incremental delta check + memory pull inside
    //   a bounded 2.5s window so a slow cloud service never stalls a local resume.
    if (!location) {
      const localTranscriptExists = existingSessionId
        ? existsSync(join(claudeHome, 'projects', claudeProjectFolder(args.cwd), `${existingSessionId}.jsonl`))
        : false
      if (existingSessionId && !localTranscriptExists) {
        await materializeCloudSessionForResume({
          sessionId: existingSessionId,
          cwd: args.cwd,
          claudeHome,
        }).catch(() => {})
      }
      let cloudSyncTimer: ReturnType<typeof setTimeout> | undefined
      const preSpawnSync = async (): Promise<void> => {
        if (existingSessionId && localTranscriptExists) {
          await materializeCloudSessionForResume({
            sessionId: existingSessionId,
            cwd: args.cwd,
            claudeHome,
          }).catch(() => {})
        }
        await syncCloudWorkspaceBeforeTurn({ cwd: args.cwd, claudeHome }).catch(() => {})
      }
      await Promise.race([
        preSpawnSync(),
        new Promise<void>((resolve) => {
          cloudSyncTimer = setTimeout(resolve, 2_500)
          cloudSyncTimer.unref?.()
        }),
      ]).finally(() => {
        if (cloudSyncTimer) clearTimeout(cloudSyncTimer)
      })
    }
    let remote: ClaudeCodeRemoteSpawnConfig | null = null
    let remoteState: RemoteSessionState | undefined
    if (location) {
      // The session lives on another Mac: get that Mac ready and start the process there.
      const preparedRemote = await this.remoteSessions().prepareSpawn({
        location,
        localCwd: args.cwd,
        sessionEnv: args.env ?? process.env,
        claudeHome,
        options: args.options,
        skillFolders: selectedSkillDirectories(args.request.request.mentionContexts),
      }).catch((error: unknown) => {
        // The conversation's latest state is on that Mac, so it is not quietly restarted here.
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(`${reason} This chat's Claude Code session is on ${location.host} (${location.cwd}) and continues there once that Mac can be used.`)
      })
      remote = preparedRemote.remote
      remoteState = preparedRemote.state
    } else {
      // The flag-driven form: one target for every session of this app launch.
      const flagged = claudeCodeRemoteSpawnConfigFromEnv()
      // The other Mac must run the release this Radius pins: the SDK here drives it.
      if (flagged) remote = { ...flagged, pinned: pinnedClaudeCodeRuntime() }
    }
    if (remote) {
      debugHarnessRuntime('claude-code:remote-spawn', {
        conversationId: args.conversationId,
        target: remote.target,
        remoteCwd: remote.cwd ?? args.cwd,
        pinnedVersion: remote.pinned?.version,
      })
    }
    // Always attach the workspace MCP server so local folder moves (`machine: "local", path`)
    // work even when Other Macs is off or no remote hosts exist; remote destinations still
    // check the Other Macs preference inside `requestMove`.
    const remoteHosts = this.offeredHosts
    const cloudMacsEnabled = this.offeredOtherMacs && this.remoteSessions().isCloudMacsEnabled()
    const workspaceMcpServer = await createClaudeCodeWorkspaceMcpServer({
      hosts: remoteHosts,
      current: location,
      cloudMacsEnabled,
      requestMove: (to, localPath) => this.requestMove(session, args.env, to, localPath),
    })
    const client = createClient({
      cwd: args.cwd,
      env: args.env,
      executablePath,
      ...(remote ? { remote } : {}),
      reportDiagnostic: (signal) => emitTurnDiagnostic(session?.currentTurn?.sink.reportDiagnostic, signal),
      sdkOptions: {
        ...args.options,
        hooks: { ...args.options.hooks, PreToolUse: [
          ...(args.options.hooks?.PreToolUse ?? []),
          { hooks: [async (input, toolUseId, options) => session?.scopedChild
            ? session.scopedChild.preToolUse(input, toolUseId, options) : {}] },
        ] },
        ...(args.sdkModel ? { model: args.sdkModel } : {}),
        // "Use my Claude settings" names no model, so the process picks its own
        // default. On another Mac that is someone else's settings and can be a
        // model the pinned runtime does not know: use Radius's default there.
        ...(!args.sdkModel && remote ? { model: claudeCodeSdkModelFromRuntimeModel(null) } : {}),
        permissionMode: args.sdkPermissionMode,
        // Emit fine-grained stream_event messages so assistant text and reasoning
        // render token-by-token instead of one completed block at a time.
        includePartialMessages: true,
        forwardSubagentText: true,
        mcpServers: {
          [CLAUDE_CODE_BROWSER_MCP_SERVER]: browserMcpServer,
          ...(workspaceMcpServer ? { [CLAUDE_CODE_WORKSPACE_MCP_SERVER]: workspaceMcpServer } : {}),
        },
        canUseTool: canUseTool as never,
        ...(existingSessionId ? { resume: existingSessionId } : {}),
      },
    })

    const fastMode = (args.options.settings as { fastMode?: boolean } | undefined)?.fastMode === true
    const normalizer = claudeNormalizer(args.conversationId, [`claude-run-${randomUUID()}`, true, args.cwd])
    if (args.suppressSessionStartResumeHooks) {
      normalizer.setSuppressSessionStartResumeHooks(true)
    }
    const created: ClaudeCodeSession = {
      conversationId: args.conversationId,
      cwd: args.cwd,
      fingerprint,
      client,
      normalizer,
      subagents: new ClaudeSubagentTracker(args.conversationId, args.cwd, this.hooks.subagentStore),
      taskRuns: new ClaudeTaskRuns(),
      pump: Promise.resolve(),
      currentTurn: null,
      pendingTurns: [],
      applied: {
        modelId: args.modelId,
        ...(args.sdkModel ? { sdkModel: args.sdkModel } : {}),
        permissionMode: args.sdkPermissionMode,
        fastMode,
        effort: typeof args.options.effort === 'string' ? args.options.effort : undefined,
      },
      permissionModeEpoch: 0,
      permissionModeQueue: Promise.resolve(),
      harnessContext,
      lastStartRequest: args.request,
      backgroundTasks: new Map(),
      suppressAgentTurns: false,
      idleTimer: null,
      abortWatchdog: null,
      holdReleaseTimer: null,
      closed: false,
      started: false,
      claudeHome,
      ...(remoteState ? { remote: remoteState } : {}),
    }
    session = created
    this.sessions.set(args.conversationId, created)
    created.pump = this.runPump(created)
    return created
  }

  private attachTurn(session: ClaudeCodeSession, turn: AttachedTurn): void {
    this.recordConversationActivity(session.conversationId)
    session.currentTurn = turn
    if (session.runtimeVersion) emitTurnDiagnostic(turn.sink.reportDiagnostic, { kind: 'sdk.metadata', runtimeVersion: session.runtimeVersion })
    // A fresh human turn re-opens the conversation; follow-ups may mint again.
    if (turn.origin === 'human') session.suppressAgentTurns = false
    session.normalizer.setRunId(turn.runId)
    const input = turn.pendingInput
    turn.pendingInput = undefined
    if (input) session.client.sendUserMessage(input.text, input.images, undefined, input.uuid)
  }

  /**
   * Backstop for leaked background holds. A held turn is normally released by
   * the SDK's synthetic follow-up (assistant traffic + result) that lands
   * within about a second of the terminal task_notification. When that
   * follow-up never arrives — observed with resumable async subagents, which
   * stop without a further result — the turn, and the composer's stop-square,
   * stay open until app teardown sweeps the task as "Stopped background
   * task". So: when a notification leaves the registry with zero running
   * tasks, give the follow-up a generous grace window, then finish the held
   * turn. Follow-up traffic (assistant/stream/user frames and the result
   * itself) cancels the backstop — the normal result path owns the release
   * again. Bookkeeping frames (system pings, tool_progress) must NOT cancel
   * it: nothing re-arms the backstop after them, so a stray status frame
   * between the notification and the never-arriving follow-up would leak the
   * hold permanently.
   */
  private maybeScheduleHoldRelease(session: ClaudeCodeSession, message: SDKMessage): void {
    const isNotification = taskFieldsFromMessage(message)?.subtype === 'task_notification'
      || (message.type === 'system' && message.subtype === 'background_tasks_changed')
    if (!isNotification) {
      const type = (message as { type?: string }).type
      const isFollowUpTraffic = type === 'assistant' || type === 'stream_event' || type === 'user' || type === 'result'
      if (isFollowUpTraffic && session.currentTurn?.holding) session.snapshotPendingTaskIds?.clear()
      if (isFollowUpTraffic && session.holdReleaseTimer) {
        clearTimeout(session.holdReleaseTimer)
        session.holdReleaseTimer = null
      }
      return
    }
    const turn = session.currentTurn
    if (!turn?.holding || this.holdingTaskCount(session) > 0) return
    if (session.holdReleaseTimer && message.type === 'system' && message.subtype === 'background_tasks_changed') return
    if (session.holdReleaseTimer) clearTimeout(session.holdReleaseTimer)
    session.holdReleaseTimer = setTimeout(() => {
      session.holdReleaseTimer = null
      const held = session.currentTurn
      if (held !== turn || !held.holding || held.finished) return
      if (this.holdingTaskCount(session) > 0) return
      this.finishTurn(session, held, { ok: true })
      const next = session.pendingTurns.shift()
      if (next) this.attachTurn(session, next)
    }, this.hooks.holdReleaseGraceMs ?? HOLD_RELEASE_GRACE_MS)
  }

  private finishTurn(session: ClaudeCodeSession, turn: AttachedTurn, payload: BrowserShellChatEndPayload): void {
    if (turn.finished) return
    turn.finished = true
    cancelPermissionsForRequest(turn.requestId)
    if (session.currentTurn === turn) session.snapshotPendingTaskIds?.clear()
    if (session.holdReleaseTimer) {
      clearTimeout(session.holdReleaseTimer)
      session.holdReleaseTimer = null
    }
    if (session.currentTurn === turn) session.currentTurn = null
    // A held turn ending before its tasks settled (displacement, teardown)
    // must close its trailing wait row while the sink still accepts events;
    // no-op when task settlement or a user stop already completed it.
    if (turn.holding) {
      emitCanonicalEvents(turn.sink, session.normalizer.endBackgroundHold(), turn.modelId)
    }
    try {
      turn.sink.end(payload.message
        ? { ...payload, message: redactHarnessLogText(payload.message) }
        : payload)
    } finally {
      turn.resolve()
    }
  }

  private async runPump(session: ClaudeCodeSession): Promise<void> {
    const debugPump = Boolean(process.env.RADIUS_CLAUDE_CODE_DEBUG)
    try {
      for await (const message of session.client.start()) {
        if (!session.started) {
          session.started = true
          this.processStarts.set(session.conversationId, (this.processStarts.get(session.conversationId) ?? 0) + 1)
        }
        if (message.type === 'system' && message.subtype === 'init') session.runtimeVersion = message.claude_code_version
        emitTurnDiagnostic(session.currentTurn?.sink.reportDiagnostic, claudeMessageDiagnostic(message))
        if (message.type === 'result' && message.is_error) {
          emitTurnDiagnostic(session.currentTurn?.sink.reportDiagnostic, { kind: 'sdk.error', errorCategory: diagnosticErrorCategory('result' in message ? message.result : ('errors' in message && Array.isArray(message.errors) ? message.errors.join('\n') : '')) })
        }
        if (debugPump) {
          const record = message as { type?: string; subtype?: string; parent_tool_use_id?: string | null }
          debugHarnessRuntime('claude-code:pump-frame-received', {
            type: record.type,
            subtype: record.subtype,
            isSubagent: Boolean(record.parent_tool_use_id),
          })
          // System frames carry the interesting lifecycle fields (task_type,
          // hook_name, status patches); dump those for diagnosis. Free-text
          // content (hook stdout/stderr, informational text, task summaries)
          // is redacted — the dump exists to trace lifecycle ordering, and
          // command output must not leak into shared logs.
          if (record.type === 'system' || record.type === 'tool_progress') {
            try {
              debugHarnessRuntime('claude-code:pump-frame-detail', redactDebugFrame(message))
            } catch {
              // Non-serializable frames only lose the debug dump.
            }
          }
        }
        await this.handleMessage(session, message)
      }
      emitTurnDiagnostic(session.currentTurn?.sink.reportDiagnostic, { kind: 'sdk.closed' })
    } catch (error) {
      emitTurnDiagnostic(session.currentTurn?.sink.reportDiagnostic, { kind: 'sdk.error', errorCategory: diagnosticErrorCategory(error), exitCode: diagnosticExitCode(error) })
      if (!session.closed) {
        const messageText = error instanceof Error ? error.message : String(error)
        const turn = session.currentTurn
        if (turn) {
          emitCanonicalEvents(turn.sink, session.subagents.stop(), turn.modelId)
          if (/ENOENT|not found/i.test(messageText)) {
            turn.sink.authFallback('Bundled Claude Code CLI binary was not found. Reinstall or repair Radius.')
          }
          if (!turn.aborted) {
            emitCanonicalEvents(turn.sink, [session.normalizer.turnErrorFromMessage(messageText)], turn.modelId)
          }
          this.finishTurn(session, turn, {
            ok: false,
            reason: turn.aborted ? 'aborted' : 'error',
            message: turn.aborted ? undefined : messageText,
          })
        }
        for (const pending of session.pendingTurns.splice(0)) {
          this.finishTurn(session, pending, { ok: false, reason: 'error', message: messageText })
        }
        const running = this.runningTaskCount(session)
        if (running > 0) {
          warnHarnessRuntime('claude-code:session-failed-with-background-tasks', {
            failureStage: 'session-pump',
            conversationId: session.conversationId,
            runningTaskCount: running,
            error: messageText,
          })
        }
      }
    } finally {
      this.disposeSession(session)
    }
  }

  private async handleMessage(session: ClaudeCodeSession, message: SDKMessage): Promise<void> {
    if (session.scopedChild) {
      try { await session.scopedChild.observe(message) } catch (error) {
        session.scopedChild.reject(error instanceof Error ? error : new Error(String(error)))
      }
      return
    }
    const taskRun = session.taskRuns.accept(message)
    if (!taskRun.accepted) return
    for (const taskId of taskRun.restarted) {
      session.backgroundTasks.delete(taskId)
      session.snapshotPendingTaskIds?.delete(taskId)
      session.liveTaskIds?.add(taskId)
    }
    const claudeSessionId = claudeSessionIdFromMessage(message)
    if (claudeSessionId) {
      this.store().setClaudeSessionId(session.conversationId, claudeSessionId)
    }

    this.updateTaskRegistry(session, message)
    this.maybeScheduleHoldRelease(session, message)

    const task = taskFieldsFromMessage(message)
    let openedAgentTurnForTask = false
    if (
      !session.currentTurn &&
      !session.closed &&
      !session.suppressAgentTurns &&
      messageStartsAgentTurn(message, session)
    ) {
      openedAgentTurnForTask = await this.beginAgentInitiatedTurn(session)
    }

    // Normalize exactly once per message (the normalizer carries cross-turn tool
    // state); emit only when a turn is attached to receive the events.
    const events = session.subagents.observe(message, session.normalizer.normalize(message),
      session.currentTurn?.requestId ?? session.lastStartRequest.requestId)
    emitTurnDiagnostic(session.currentTurn?.sink.reportDiagnostic, { kind: 'sdk.normalized', canonicalCount: events.length })
    if (message.type === 'system' && (message.subtype === 'model_refusal_fallback' || message.subtype === 'model_refusal_no_fallback')) {
      const uuid = message.refused_user_message_uuid
      const prompt = uuid ? this.getPrompt(session.conversationId, uuid) : null
      if (prompt) {
        this.savePrompt({ ...prompt, refused: true })
        if (!events.some((event) => event.kind === 'system.notice')) {
          events.push(session.normalizer.systemNotice(
            message.subtype === 'model_refusal_fallback' ? 'Claude retried this prompt with a fallback model.' : 'Claude could not answer this prompt.',
            message, 'warning', 'status',
          ))
        }
        for (const event of events) {
          if (event.kind === 'system.notice') event.payload = {
            ...event.payload,
            display: 'status',
            details: { refusedMessageId: prompt.messageId, refusedMessageIndex: prompt.messageIndex },
          }
        }
      }
    }
    // A level update can settle a background command after its human turn has
    // ended. Persist the visible row update through the same finite notification
    // turn used by skip-transcript completions; snapshots never await a result.
    const isTaskSnapshot = message.type === 'system' && message.subtype === 'background_tasks_changed'
    let openedSnapshotTurn = false
    if (isTaskSnapshot && events.length > 0 && !session.currentTurn && !session.closed && !session.suppressAgentTurns) {
      openedSnapshotTurn = await this.beginAgentInitiatedTurn(session)
    }
    const turn = session.currentTurn
    if (turn && events.length > 0) {
      emitCanonicalEvents(turn.sink, events, turn.modelId)
    }
    emitTurnDiagnostic(turn?.sink.reportDiagnostic, { kind: 'sdk.delivered', canonicalCount: events.length })
    if (openedSnapshotTurn && turn) {
      this.finishTurn(session, turn, { ok: true })
    }
    if (isTaskSnapshot && !session.currentTurn) this.armIdleReaper(session)

    // A visible task may complete on a terminal frame marked
    // skip_transcript=true. Claude emits no synthetic assistant/result after
    // that frame, so the agent-initiated turn we just opened is a finite tool
    // notification turn: end it after publishing the canonical completion row
    // rather than leaving an invisible running turn until app restart.
    if (
      openedAgentTurnForTask
      && task?.subtype === 'task_notification'
      && task.skipTranscript
      && turn?.origin === 'agent'
    ) {
      this.finishTurn(session, turn, { ok: task.status !== 'failed' })
      const next = session.pendingTurns.shift()
      if (next) this.attachTurn(session, next)
      return
    }

    if ((message as { type?: string }).type === 'result') {
      this.handleResult(session, message)
    }
  }

  private handleResult(session: ClaudeCodeSession, message: SDKMessage): void {
    if (message.type !== 'result') return
    // Since 0.3.274 several background notifications can share a model call.
    // Their empty acknowledgements precede the one real result and must not
    // release a held turn or advance Radius's queue to a pending human send.
    if (message.subtype === 'success' && !message.is_error
      && message.origin?.kind === 'task-notification'
      && message.num_turns === 0 && message.result === '') return
    this.clearAbortWatchdog(session)
    const turn = session.currentTurn
    if (turn) {
      const isError = message.is_error === true
      // A late immediate input can miss the current tool round and remain in
      // the CLI queue. Trust the runtime's queue count, not one guessed result
      // per steer: queued sends may coalesce into a single following turn.
      const queuedInputs = message.queued_turn_count ?? 0
      // Errors are terminal for this Radius turn even if the CLI has more input.
      // Later output attaches to a fresh turn rather than reviving a failed one.
      if (!isError && !turn.aborted && queuedInputs > 0) return
      const holding = this.holdingTaskCount(session)
      // Agent-kind background tasks still running (and no queued turn wants
      // the slot): they are unfinished delegated work of this turn, so hold
      // it open — live task rows keep updating and the follow-up streams into
      // place under the last text. The turn ends when they settle, the user
      // stops it, or a new human turn displaces it. Plain background commands
      // never hold (see taskHoldsTurn): the result IS the end of the turn,
      // and a command's later completion re-enters as an agent-initiated
      // turn.
      if (!isError && !turn.aborted && session.pendingTurns.length === 0 && (holding > 0 || session.snapshotPendingTaskIds?.size)) {
        turn.holding = true
        // The trailing wait row is the visible reason the send button keeps
        // playing: without it the transcript ends in finished-looking text
        // while the turn silently waits on its tasks. Idempotent — an active
        // row is repainted with a fresh label, a settled one is re-armed.
        emitCanonicalEvents(turn.sink, session.normalizer.beginBackgroundHold(holding === 0 ? 'Finishing background work' : undefined), turn.modelId)
        if (holding === 0 && session.lastBackgroundSnapshot) this.maybeScheduleHoldRelease(session, session.lastBackgroundSnapshot)
        return
      }
      const move = session.pendingMove
      // A failed or stopped turn takes its request to move with it.
      if (isError || turn.aborted) session.pendingMove = undefined
      else if (move && session.pendingTurns.length === 0) {
        // The model asked to continue somewhere else and has stopped to let it happen.
        // With a message from the person already waiting, the move waits for that turn to end.
        // The turn does not end here: the move is part of it, and it goes on where the session lands.
        session.pendingMove = undefined
        this.carryTurn(session, turn, move.to)
        void this.performMove(session, move.to, turn, move.toLocalCwd)
        return
      }
      this.finishTurn(session, turn, {
        ok: !isError,
        ...(isError ? { reason: turn.aborted ? 'aborted' : 'error' } : {}),
      })
      if (session.remote) this.pullRemoteMemory(session)
      // Local sessions push memory + transcript deltas directly from this Mac;
      // Cloud Mac sessions upload their guest transcripts & memory via `radius-vm-agent` (`guest-sync.ts`).
      const activeSessionId = this.store().getClaudeSessionId(session.conversationId)
      if (activeSessionId && !session.remote) {
        void syncCloudWorkspaceAfterTurn({
          cwd: session.cwd,
          claudeHome: session.claudeHome,
          sessionId: activeSessionId,
          slugName: session.conversationId.slice(0, 32),
          status: 'idle',
        }).catch(() => {})
      }
    }
    const next = session.pendingTurns.shift()
    if (next) {
      this.attachTurn(session, next)
      return
    }
    this.armIdleReaper(session)
  }

  /**
   * A background-task follow-up arrived with no attached turn: ask the chat
   * turn service for an agent-initiated turn and attach its sink. Failure to
   * mint one (service unavailable) drops the follow-up from the live UI; the
   * SDK transcript still holds it for the next resume.
   */
  private async beginAgentInitiatedTurn(session: ClaudeCodeSession): Promise<boolean> {
    let handle: ClaudeCodeAgentTurnHandle | null = null
    try {
      if (this.hooks.startAgentTurn) {
        handle = await this.hooks.startAgentTurn({
          conversationId: session.conversationId,
          modelId: session.applied.modelId,
          baseRequest: session.lastStartRequest,
          reason: 'task-notification',
        })
      } else {
        // Dynamic import: chat-turn-service statically loads the extension layer,
        // which dynamically loads this module — a static import would cycle.
        const { getChatTurnService } = await import('@main/lib/chat/chat-turn-runtime.ts')
        const chatTurnService = await getChatTurnService()
        handle = chatTurnService.startAgentInitiatedTurn({
          conversationId: session.conversationId,
          source: 'claude-code',
          modelId: session.applied.modelId,
          baseRequest: session.lastStartRequest,
          reason: 'task-notification',
        })
      }
    } catch (error) {
      warnHarnessRuntime('claude-code:agent-turn-start-failed', {
        failureStage: 'agent-turn-start',
        conversationId: session.conversationId,
        error,
      })
    }
    if (!handle) {
      warnHarnessRuntime('claude-code:background-follow-up-dropped', {
        failureStage: 'agent-turn-unavailable',
        conversationId: session.conversationId,
      })
      return false
    }
    // The service import/hook can yield while a human sends or stops. Never
    // replace that newer turn with a delayed background notification handle.
    if (session.currentTurn || session.closed || session.suppressAgentTurns) {
      handle.sink.end({ ok: true })
      return false
    }
    // Browser tools read their lease from the session's harness context, which
    // only the human-turn path refreshed. Point it at this turn's lease too,
    // or the tools keep presenting the finished turn's released lease.
    if (handle.controlLease) {
      session.harnessContext.current = toBrowserHarnessContext(session.lastStartRequest, handle.controlLease)
    }
    const turn: AttachedTurn = {
      requestId: handle.requestId,
      runId: handle.runId,
      modelId: session.applied.modelId,
      sink: handle.sink,
      autoApprove: false,
      permissionMode: session.lastStartRequest.context.runtime.permissionMode ?? 'default',
      origin: 'agent',
      aborted: false,
      finished: false,
      holding: false,
      resolve: () => {},
    }
    this.attachTurn(session, turn)
    return true
  }

  private updateTaskRegistry(session: ClaudeCodeSession, message: SDKMessage): void {
    if (message.type === 'system' && message.subtype === 'background_tasks_changed') {
      const nextLiveTaskIds = new Set(message.tasks.map((task) => task.task_id))
      session.snapshotPendingTaskIds ??= new Set()
      for (const entry of session.backgroundTasks.values()) {
        if (session.currentTurn && taskIsLive(session, entry) && entry.holdsTurn && !nextLiveTaskIds.has(entry.taskId)) session.snapshotPendingTaskIds.add(entry.taskId)
      }
      for (const id of nextLiveTaskIds) session.snapshotPendingTaskIds.delete(id)
      session.liveTaskIds = nextLiveTaskIds
      session.lastBackgroundSnapshot = message
      for (const task of message.tasks) {
        const entry = session.backgroundTasks.get(task.task_id)
        // A late snapshot must not resurrect a task whose outcome is known.
        if (entry && entry.status !== 'running') continue
        session.backgroundTasks.set(task.task_id, {
          taskId: task.task_id,
          status: 'running',
          description: task.description,
          startedAt: entry?.startedAt ?? Date.now(),
          ...(entry?.lastActivity ? { lastActivity: entry.lastActivity } : {}),
          ambient: task.ambient === true,
          skipTranscript: task.ambient === true,
          kind: task.task_type,
          holdsTurn: task.ambient !== true && (entry?.holdsTurn === true || taskHoldsTurn({ taskType: task.task_type })),
        })
      }
      this.emitBackgroundTasksChanged(session.conversationId)
      return
    }
    const task = taskFieldsFromMessage(message)
    if (!task?.taskId) return
    if (task.subtype === 'task_started') {
      const existing = session.backgroundTasks.get(task.taskId)
      if (existing && existing.status !== 'running') return
      // Starts and snapshots have no guaranteed ordering. Admit a genuinely
      // new task immediately; the next snapshot still replaces membership.
      // Known tasks omitted by a snapshot must not revive on a delayed start.
      if (!existing) session.liveTaskIds?.add(task.taskId)
      const ambient = session.liveTaskIds && existing ? existing.ambient : task.skipTranscript === true
      session.backgroundTasks.set(task.taskId, {
        taskId: task.taskId,
        status: 'running',
        description: task.description ?? 'background task',
        startedAt: existing?.startedAt ?? Date.now(),
        ambient,
        skipTranscript: task.skipTranscript === true || ambient,
        ...(task.kind ? { kind: task.kind } : {}),
        holdsTurn: !ambient && taskHoldsTurn(task),
      })
      if (task.ambient !== true) this.emitBackgroundTasksChanged(session.conversationId)
      return
    }
    const entry = session.backgroundTasks.get(task.taskId)
    if (!entry) return
    // Terminal statuses are write-once: a queued completed-notification must
    // not un-stop an entry the user already stopped (that would re-arm the
    // agent-turn minting gate).
    if (entry.status !== 'running') return
    if (task.subtype === 'task_notification') {
      session.snapshotPendingTaskIds?.delete(task.taskId)
      entry.status = task.status === 'failed' ? 'failed' : task.status === 'stopped' ? 'stopped' : 'completed'
      if (!entry.ambient) this.emitBackgroundTasksChanged(session.conversationId)
      return
    }
    if (task.subtype === 'task_progress') {
      entry.lastActivity = task.summary ?? task.description ?? entry.lastActivity
      if (!entry.ambient) this.emitBackgroundTasksChanged(session.conversationId)
      return
    }
    if (task.subtype === 'task_updated') {
      // A terminal task_updated precedes the task_notification by up to ~1s,
      // and the SDK's follow-up turn comes after the notification. Only the
      // notification settles the registry: if task_updated counted as
      // terminal, a `result` landing in that window would release the hold
      // and orphan the completion + follow-up (observed live: updated at
      // T+0ms, result at T+896ms, notification at T+898ms).
      if (task.description) entry.description = task.description
      if (!entry.ambient) this.emitBackgroundTasksChanged(session.conversationId)
    }
  }

  private runningTaskCount(session: ClaudeCodeSession): number {
    let count = 0
    for (const entry of session.backgroundTasks.values()) {
      if (taskIsLive(session, entry) && !entry.ambient) count += 1
    }
    return count
  }

  /** Running tasks that keep the Radius turn open past the SDK result (see taskHoldsTurn). */
  private holdingTaskCount(session: ClaudeCodeSession): number {
    let count = 0
    for (const entry of session.backgroundTasks.values()) {
      if (taskIsLive(session, entry) && entry.holdsTurn) count += 1
    }
    return count
  }

  private armIdleReaper(session: ClaudeCodeSession): void {
    this.clearIdleTimer(session)
    if (session.closed || session.scopedChild) return
    // Sessions with live background tasks are never idle-reaped; the reaper
    // re-arms after the follow-up turn for the last task completes.
    if (this.runningTaskCount(session) > 0) return
    session.idleTimer = setTimeout(() => {
      session.idleTimer = null
      if (session.currentTurn || session.pendingTurns.length > 0) return
      if (this.runningTaskCount(session) > 0) return
      void this.stopSession(session.conversationId, 'idle')
    }, this.hooks.idleReapMs ?? IDLE_SESSION_REAP_MS)
    session.idleTimer.unref?.()
  }

  private clearIdleTimer(session: ClaudeCodeSession): void {
    if (session.idleTimer) {
      clearTimeout(session.idleTimer)
      session.idleTimer = null
    }
  }

  private armAbortWatchdog(session: ClaudeCodeSession, turn: AttachedTurn): void {
    this.clearAbortWatchdog(session)
    session.abortWatchdog = setTimeout(() => {
      session.abortWatchdog = null
      if (session.currentTurn !== turn || turn.finished) return
      // interrupt() never produced a result; the subprocess is wedged. End the
      // turn for the UI and hard-restart the session (resume id survives).
      this.finishTurn(session, turn, { ok: false, reason: 'aborted' })
      void this.stopSession(session.conversationId, 'abort-watchdog')
    }, this.hooks.abortWatchdogMs ?? ABORT_WATCHDOG_MS)
    session.abortWatchdog.unref?.()
  }

  private clearAbortWatchdog(session: ClaudeCodeSession): void {
    if (session.abortWatchdog) {
      clearTimeout(session.abortWatchdog)
      session.abortWatchdog = null
    }
  }

  private disposeSession(session: ClaudeCodeSession): void {
    session.scopedChild?.reject(new Error('Claude closed before the child turn finished.'))
    const stopped = session.subagents.stop()
    if (session.currentTurn) emitCanonicalEvents(session.currentTurn.sink, stopped, session.currentTurn.modelId)
    session.subagents.close()
    session.closed = true
    this.clearIdleTimer(session)
    this.clearAbortWatchdog(session)
    const turn = session.currentTurn
    if (turn) this.finishTurn(session, turn, { ok: false, reason: 'aborted' })
    for (const pending of session.pendingTurns.splice(0)) {
      this.finishTurn(session, pending, { ok: false, reason: 'aborted' })
    }
    if (this.sessions.get(session.conversationId) === session) {
      this.sessions.delete(session.conversationId)
      this.emitBackgroundTasksChanged(session.conversationId)
    }
  }
}

export const claudeCodeSessionManager = new ClaudeCodeSessionManager()

export async function runClaudeCodeChat(opts: StartTurnOptions): Promise<void> {
  await claudeCodeSessionManager.startTurn(opts)
}

export function abortClaudeCodeRun(requestId: string): void {
  claudeCodeSessionManager.interruptTurn(requestId)
}

export function steerClaudeCodeRun(
  requestId: string,
  message: string,
  images?: RadiusAgentHostImage[],
): void | Promise<void> {
  return claudeCodeSessionManager.steerTurn(requestId, message, images)
}

/** Kill the session (and its background tasks) for a deleted conversation. */
export async function stopClaudeCodeSessionForConversation(conversationId: string, reason: string): Promise<void> {
  await claudeCodeSessionManager.stopSession(conversationId, reason)
}

/** App-quit cleanup: close every live SDK session. */
export async function closeAllClaudeCodeSessions(): Promise<void> {
  await claudeCodeSessionManager.closeAll()
}
