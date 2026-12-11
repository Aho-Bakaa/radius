import { initSentryRenderer } from '@renderer/lib/observability/sentry-runtime'
import { startSentryReplay } from '@renderer/lib/observability/sentry-runtime'
import { startChatReplayAfterHandoff } from './replay-startup'
import { recordChatCreationSeedCheck } from './creation-monitoring'
import { chatCreationSeed } from './creation-bootstrap'
import { creationBranchLabel, chatCreationScopeKey } from '@shared/chat/chat-creation-seed'
import type { ReadSubagents, SendSubagentMessage } from '@inspector/chat-core'
import { SubagentChatSurface } from './subagent-chat-surface'
import { useComposerKeybindings } from '@renderer/features/chat/runtime/use-composer-keybindings'
import { useChatModelFavorites } from '@renderer/features/chat/runtime/use-chat-model-favorites'
import { useAsyncQuestionFlow } from '@renderer/features/chat/components/use-async-question-flow'
import { recordChatDeliveryDiagnostic } from '@shared/observability/chat-delivery-diagnostics'
import { WorktreeCreationFailure } from '../newtab/components/worktree-creation-failure'
import '../newtab/components/worktree-creation-failure.css'
import type {
  BrowserTabAttachmentDescriptor,
  ChatAttachment,
  ChatMessage,
  MentionContextDescriptor,
} from '@inspector/contracts'
import type { AgentEventItem, AgentRunEntry } from '@inspector/chat-core'
import {
  ChatScrollableTranscript,
  type ChatFileChangeSummaryActionContext,
  type ChatInputEditorContent,
  type ChatInputModelSelection,
  type ChatVirtualTurnRangeIntent,
} from '@inspector/chat-ui'
import { AsyncQuestionProvider, PermissionApprovalCard, PlanReplyCard, QuestionPromptCard } from '@inspector/chat-ui/tools'
import {
  BackgroundTasksStrip,
  type BackgroundTaskStripEntry,
} from '@inspector/chat-ui/agent-items'
import React from 'react'
import { InternalPageLoading } from '../shared/internal-page-loading'
import { positionFirstMessageEntrance } from './first-message-entrance'
import { runtimeSelectionValuesEqual, useFirstSubmitRuntime } from './use-first-submit-runtime'
import { useChatPageRouteChange } from './use-chat-page-route-change'
import { createRoot } from 'react-dom/client'
import { ChevronDown, GitBranch, LoaderCircle, Plus, X } from 'lucide-react'

import {
  CHAT_PAGE,
  CHAT_PAGE_SURFACE_OWNED_TURN_HYDRATION_VERSION,
  NEWTAB_ATTACHED_PROJECT_PLACEHOLDER_PATH,
  type ChatPageCommand,
  type ChatPageSnapshot,
  type ChatPageVisibilityStatePayload,
  type NewtabProjectGitRequestMetadata,
  type NewtabTabSnapshot,
} from '@shared/internal-pages/contracts/chat'
import { shouldPersistChatRuntimeDefault } from '@shared/internal-pages/chat-runtime-default-routing'
import { buildSubagentPageUrl, parseChatPageUrl, parseSubagentPageUrl, type SubagentPageRoute } from '@shared/chat/chat-url'
import { SubagentWorkspace } from '@inspector/chat-ui/tools'
import { BrowserShellToolHostProvider } from '@renderer/features/chat/components/browser-shell-tool-host-provider'
import { pageContextForChat, withPageContextMention } from '@shared/chat/chat-page-context'
import { withPageContextAttachment } from '@renderer/features/chat/input/chat-page-context-attachment'
import { pageReferencesFromTabAttachments } from '@renderer/features/chat/input/browser-shell-page-references'
import type { ChatLinkNavigationTarget } from '@shared/chat/link-navigation'
import {
  clearStagedNewtabPresentationSeed,
  readStagedNewtabPresentationSeed,
  stageNewtabPresentationSeed,
  type NewtabPresentationSeed,
} from '@shared/internal-pages/newtab-presentation-seed'
import {
  NEWTAB_GLOBAL_SNAPSHOT_CHANNEL,
  NEWTAB_TAB_SNAPSHOT_CHANNEL,
  NEWTAB_START_CHAT_RESULT_CHANNEL,
  sendNewtabSetDefaultBrowser,
  type NewtabArchivedProject,
  type NewtabRecentProject,
} from '@shared/internal-pages/newtab-commands'
import {
  sendChatSurfaceAttachProject,
  sendChatSurfaceArchiveRecentProject,
  sendChatSurfaceDeleteArchivedProject,
  sendChatSurfaceOpenSideChat,
  sendChatSurfaceOpenUrlInSplit,
  sendChatSurfaceRemoveProject,
  sendChatSurfaceRestoreArchivedProject,
  sendChatSurfaceSelectRecentProject,
  sendChatSurfaceTerminalFocusChanged,
} from '@shared/internal-pages/chat-surface-commands'
import {
  type BrowserShellChatResumeAdviceRequest,
  type BrowserShellChatResumeAdviceResponse,
  type BrowserShellChatBackgroundTasksGetRequest,
  type BrowserShellChatBackgroundTasksGetResponse,
  type BrowserShellChatBackgroundTasksSnapshot,
  type BrowserShellChatResumeWarningDismissRequest,
  type BrowserShellChatBackgroundTaskStopRequest,
  type BrowserShellChatBackgroundTaskStopResponse,
  type BrowserShellChatResumeWarningDismissResponse,
  type BrowserShellRuntimeSelection,
} from '@shared/chat/contracts'
import type {
  ProjectGitCheckoutBranchRequest,
  ProjectGitCommitAndCheckoutBranchRequest,
  ProjectGitRequestKind,
  ProjectGitStatusRequest,
  ProjectGitStatusResponse,
} from '@shared/project-git/contracts'
import { buildRadiusCoreTerminalPopoutPageUrl } from '@shared/internal-pages/urls'
import {
  isPiCodexIntelligenceLevel,
  isPiCodexSpeed,
} from '@shared/pi/codex-runtime-settings'
import { isBrowserShellPermissionMode } from '@shared/chat/agent-permission-settings'
import { permissionOptionsForRuntimeProvider } from '@renderer/features/chat/runtime/permission-options'
import { debugProjectGitBranchSync } from '@renderer/features/project-git/debug/project-git-branch-sync-debug'
import {
  newtabPresentationSeedWithRuntimePatch,
  presentationRuntimeForSelection,
} from '@renderer/features/tabs/runtime/newtab-presentation-seed'
import { rememberChatRuntimePresentation } from '@shared/chat/chat-runtime-presentation-memory'
import { readChatBootRuntime } from './chat-boot-runtime'
import {
  useAgentConnectGate,
  type AgentConnectGate,
} from '@renderer/features/chat/hooks/use-agent-connect-gate'
import { useLatestRef } from '@renderer/shared/hooks/use-latest-ref'
import {
  useStaleResumeGate,
  type StaleResumeGate,
} from '@renderer/features/chat/hooks/use-stale-resume-gate'
import type {
  BrowserShellAgentHarnessConnectRequest,
  BrowserShellAgentHarnessConnectResponse,
} from '@shared/agent-auth/contracts'
import {
  createChatBackgroundTasksRegistry,
  useChatBackgroundTasks,
} from '@renderer/features/chat/hooks/use-chat-background-tasks'
import {
  resolveBrowserShellRuntimeSelection,
  resolveBrowserShellRuntimeSelectionForModelSelection,
} from '@renderer/features/chat/runtime/browser-shell-runtime-selection'
import { useContentViewPage } from '@renderer/lib/internal-pages/use-content-view-page'
import { ChatCommandResultWaiter } from './chat-command-result-waiter'
import { FirstChatSubmit, matchesSubmittedChatDraft } from './first-chat-submit'
import { FirstChatSubmitErrorBanner } from './first-chat-submit-error-banner'
import { startComposerMotion } from './start-composer-motion'
import { resolveResubmitAttachments } from './resubmit-attachments'
import { useSurfaceChatTurns } from './use-surface-chat-turns'
import {
  applyInternalPagePrivateState,
  applyInternalPageAppearance,
  persistInternalPageAppearance,
  registerInternalPageThemeBootstrap,
} from '@renderer/lib/internal-pages/theme'
import { SentryErrorBoundary } from '@renderer/lib/observability/SentryErrorBoundary'
import { BrowserShortcutsProvider } from '@renderer/lib/shortcuts/browser-shortcuts-provider'
import { formatShortcutById } from '@shared/shortcuts/contracts'
import { useDocumentPasteWithin } from '@renderer/shared/hooks/use-document-paste-within'
import { NativeOmnibarPageFocusLease } from '@renderer/features/navigation/lib/native-omnibar-page-focus'
import { usePageInputFocus } from '../shared/use-page-input-focus'
import { blurPageEditor, focusPageEditor, mountedPageEditorView } from '../shared/page-editor-focus'
import { connectPageFocus, pageFocus } from '../shared/page-focus'
import {
  ChatComposerCore,
  ChatSurfaceCore,
  type ChatComposerController,
} from '@renderer/features/chat/components/chat-surface'
import { usePlanReplyFlow } from '@renderer/features/chat/components/use-plan-reply-flow'
import { AgentItemRenderer } from '@renderer/features/chat/components/agent-item-renderer'
import { BrowserShellUserMessage } from '@renderer/features/chat/components/browser-shell-user-message'
import { AgentConnectBanner } from '@renderer/features/chat/components/agent-connect-banner'
import { BrowserShellChatErrorBanner } from '@renderer/features/chat/components/chat-error-banner'
import { getCodexImageLimitRecoveryInput } from '@renderer/features/chat/host/chat-error-recovery'
import Tooltip from '@renderer/components/native-tooltip'
import { CitationSourceProvider } from '@renderer/features/chat/components/citation-source-context'
import { derivePlanProgressState } from '@renderer/features/chat/plan-progress/plan-progress-model'
import { PlanProgressActivity } from '@renderer/features/chat/plan-progress/plan-progress-pill'
import {
  buildChatQuoteContext,
  createChatSurfaceQuoteAttachment,
  mergeQuoteAttachmentsIntoFeature,
  type ChatSurfaceQuoteAttachment,
} from '@renderer/features/chat/host/chat-surface-quote-attachments'
import { chatSteerBlockReason } from '@renderer/features/chat/host/chat-steer-policy'
import {
  TRANSPARENT_IMAGE_PLACEHOLDER,
  buildAttachmentNote,
  buildChatSurfaceAccentStyle,
  buildChatInputPromptHistoryEntries,
  buildModelChangeEvents,
  buildPendingPermissionSurface,
  buildProviderConnectionStatus,
  buildUserMessageEntryRecords,
  canSteerActiveAgentRuns,
  filterReplacedAgentRuns,
  findErrorRetryUserMessageEntry,
  type UserMessageEntry,
  type UserMessageEntryRecord,
} from '@renderer/features/chat/components/chat-surface.helpers'
import { useConversationSources } from '@renderer/features/chat/components/use-conversation-sources'
import type { UserMessageAdapters } from '@renderer/features/chat/host/hooks/use-user-message-adapters'
import type { BrowserShellChatEditorHandle } from '@renderer/features/chat/host/types'
import {
  ACCEPTED_BROWSER_SHELL_ATTACHMENT_TYPES,
  buildChatInputAttachmentFeature,
  materializeImageAttachmentsForSend,
  persistImageAttachmentDataUrls,
  stripTransientAttachmentData,
  useBrowserShellImageAttachments,
  useBrowserShellMessageAttachmentPreviews,
} from '@renderer/features/chat/input/browser-shell-image-attachments'
import {
  descriptorToTabAttachment,
  extractMentionContextsFromJSON,
  partitionMentionContexts,
} from '@renderer/features/chat/input/browser-shell-mention-context'
import { createBrowserShellChatInputExtensions } from '@renderer/features/chat/input/browser-shell-chat-input-extensions'
import { exitBrowserShellComposerSuggestions } from '@renderer/features/chat/input/browser-shell-editor-suggestions'
import type { BrowserShellMentionTab } from '@renderer/features/chat/input/browser-shell-mention-tabs'
import { isBrowserShellSkillSuggestionSendBlocked } from '@renderer/features/chat/input/browser-shell-skill-suggestion'
import { browserTabMentionPluginKey } from '@renderer/features/chat/input/browser-shell-tab-mention-suggestion'
import {
  chatModeOptionsForProvider,
  clampPermissionModeForRuntimeProvider,
  clampRuntimeIntelligenceLevelForRuntimeModel,
  clampRuntimeSpeedForRuntimeModel,
  capabilitiesForRuntimeProvider,
  applyRuntimeProviderPresentationSeed,
  intelligenceOptionsForRuntimeModel,
  isRuntimeProvider,
  modelGroupsForRuntimeModel,
  modelGroupsWithProviderConnectionStatus,
  modelOptionsWithProviderConnectionStatus,
  modelsForProvider,
  modelsForRuntimeModel,
  useRuntimeProviderCatalogsVersion,
  providerForRuntimeModel,
  runtimeModelForProvider,
  modelPickerIdForRuntimeModel,
  shouldShowIntelligenceControlForRuntimeModel,
  speedOptionsForRuntimeModel,
} from '@renderer/features/chat/runtime/browser-shell-runtime-providers'
import { debugChatSend, warnChatSend } from '@renderer/features/chat/debug/chat-send-debug-log'
import { debugHarnessSelection } from '@renderer/features/chat/debug/harness-selection-debug-log'
import { ProjectGitBlockedCheckoutModal } from '@renderer/features/project-git/components/project-git-blocked-checkout-modal'
import { ProjectGitCommitCheckoutModal } from '@renderer/features/project-git/components/project-git-commit-checkout-modal'
import { ProjectGitCreateBranchModal } from '@renderer/features/project-git/components/project-git-create-branch-modal'
import type { ProjectTerminalDockHandle } from '@renderer/features/terminal/project-terminal-dock'
import { useTerminalFocusIntent } from '@renderer/features/terminal/use-terminal-focus-intent'
import { WorkspaceIcon } from '@renderer/features/workspaces/components/workspace-icon'
import { resolveSurfaceWorktreeStatus } from '@renderer/features/tabs/lib/workspace-tab-descriptor'
import {
  toRecentProjectWorkspaceOptions,
  workspaceMetadataWithFallback,
} from '@renderer/features/workspaces/lib/workspace-metadata'
import { ProjectDropdown } from '../newtab/components/project-dropdown'
import {
  ArchiveWorktreeConfirmationModal,
  DeleteArchivedWorktreeConfirmationModal,
} from '../newtab/components/archive-worktree-confirmation-modal'
import { ProjectGitBranchMenuPortal } from '../newtab/components/project-git-branch-menu-portal'
import { logNewtabSplitDebug, summarizeDebugElement } from '../newtab/debug-log'
import { RadiusLogoMark } from '../shared/RadiusLogoMark'
import { useInternalPageMenuState } from '../shared/use-internal-page-menu-state'
import { useProjectBranchWorkflow } from '../shared/use-project-branch-workflow'
import { useNewtabSnapshot } from '../newtab/use-newtab-snapshot'
import { useChatTitleRequest } from './use-chat-title-request'
import {
  loadChatPageState,
  saveChatPageState,
  type PersistedQueuedComposerMessage,
} from './chat-page-state'
import {
  getChatMessageText,
  getConfirmedUserMessageIds,
  isPendingUserMessageConfirmed,
  type PendingUserMessage,
} from './pending-user-message-reconciliation'
import {
  buildHistoricalMessageAgentRuns,
  maskPendingHistoricalAgentRuns,
  mergeHistoricalAndLiveAgentRuns,
  prioritizeLayoutPlanTurnIndexes,
} from './historical-agent-runs'
import { installRadiusCoreSurfaceBrowserShellShim } from '@renderer/features/radius-core-surfaces/browser-shell-shim'
import { chatBootstrapSnapshot } from './bootstrap-snapshot'
import { chatPageContextBootstrap } from './page-context-bootstrap'
import { saveSideChatSelectionDraft } from './side-chat-selection'
import {
  dismissPrelaunchBootShell,
  isPrelaunchBootShellDismissed,
  isPrelaunchComposerComposing,
  oncePrelaunchCompositionSettled,
  readPrelaunchComposerSnapshot,
} from './prelaunch-composer'
import '@renderer/shared/styles/browser-shell.css'

// --- Lazy chunk boundaries ---------------------------------------------------
// These render behind the first interaction (or never, on a pristine newtab),
// so they load as their own chunks instead of weighing down the main chat-app
// chunk. The terminal dock is warmed via requestIdleCallback right after
// hydration (see bottom of file), so opening it never waits on a fetch.
//
// Note: the markdown/diff/tool render graph (streamdown, @pierre/diffs, shiki
// core, chat-ui tools) intentionally stays in the main chat-app chunk for now:
// it is pinned by static value imports of the `@inspector/chat-ui` root barrel
// (BrowserShellUserMessage, ChatScrollableTranscript) whose CSS side effects
// defeat tree-shaking. Splitting it needs subpath-import surgery inside
// chat-ui — a follow-up step of this rearchitecture.

// Terminal dock: xterm + addons + framer-motion; only visible once opened.
const ProjectTerminalDock = React.lazy(async () => ({
  default: (await import('@renderer/features/terminal/project-terminal-dock')).ProjectTerminalDock,
}))

// Benchmark surface (?benchmark=render): dev/CI-only page.
const ChatRenderBenchmarkPage = React.lazy(async () => ({
  default: (await import('./chat-render-benchmark')).ChatRenderBenchmarkPage,
}))

// Mirrors isChatRenderBenchmarkMode in ./chat-render-benchmark.tsx (which
// keeps the canonical constants + automation API) without statically
// importing that module, so the benchmark surface stays a lazy chunk.
function isChatRenderBenchmarkMode(rawUrl = window.location.href): boolean {
  try {
    const url = new URL(rawUrl)
    return (
      url.searchParams.get('benchmark') === 'render'
      || url.searchParams.get('chatRenderBenchmark') === '1'
    )
  } catch {
    return false
  }
}

const DEFAULT_BROWSER_PROMPT_DEBUG_LOGS =
  import.meta.env.VITE_DEFAULT_BROWSER_PROMPT_DEBUG_LOGS === '1'

function logDefaultBrowserPromptDebug(message: string, detail?: unknown): void {
  if (!DEFAULT_BROWSER_PROMPT_DEBUG_LOGS) return
  if (detail === undefined) {
    console.info(message)
    return
  }
  console.info(message, detail)
}

const CHAT_ROUTE_REPLACED_EVENT = 'browser-shell:chat-route-replaced'
const BOOTSTRAP_PRESENTATION_SEED = (
  window as Window & { __radiusNewtabPresentationSeed?: NewtabPresentationSeed }
).__radiusNewtabPresentationSeed ?? null
applyRuntimeProviderPresentationSeed(BOOTSTRAP_PRESENTATION_SEED)
// A restored chat's own model can belong to a provider whose catalog is still
// loading; seed its label the same way so React matches the boot shell.
const BOOT_CHAT_RUNTIME = readChatBootRuntime()
applyRuntimeProviderPresentationSeed(BOOT_CHAT_RUNTIME)

function getPresentationSeedStorage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

const DEFAULT_INTERNAL_CHAT_ACCENT = BOOTSTRAP_PRESENTATION_SEED?.profile.colorHex ?? '#8ddfba'
const INTERNAL_CHAT_TERMINAL_HEIGHT_PX = 240
// Long enough for slow turn starts (model spin-up, permission prompts); a
// wedge only resolves this way when a drained send truly went nowhere.
const QUEUED_DRAIN_WATCHDOG_MS = 30_000
const EMPTY_CHAT_MESSAGES: readonly ChatMessage[] = []
const CHAT_PAGE_READY_CAPABILITIES = {
  warmNewtabReset: 1,
  surfaceOwnedTurnHydration: CHAT_PAGE_SURFACE_OWNED_TURN_HYDRATION_VERSION,
} as const
const PROJECT_TRIGGER_LABEL_FALLBACK = 'Work in a project'
const COMPOSER_FOCUS_HINT_DISPLAY = formatShortcutById('chat.focus-composer')
const COMPOSER_FOCUS_HINT = COMPOSER_FOCUS_HINT_DISPLAY
  ? `${COMPOSER_FOCUS_HINT_DISPLAY} to focus`
  : undefined
const BRANCH_TRIGGER_LABEL_FALLBACK = 'Choose a branch'
const INTERNAL_CHAT_BRANCH_BRIDGE_REQUEST_ID_BASE = 1_000_000
const INTERNAL_CHAT_BRANCH_BRIDGE_TIMEOUT_MS = 30_000

interface PendingInternalChatBranchRequest {
  requestKind: ProjectGitRequestKind
  resolve: (response: ProjectGitStatusResponse) => void
  timeoutId: number
}

/**
 * Queue-drain sentinel: parks the user's message while the stale-resume
 * summarize-first flow runs its compact turn. Cleared when streaming starts
 * (normal drain effect) or when the compact send fails.
 */
const STALE_RESUME_COMPACT_HOLD = 'stale-resume-compact-hold'

/** A composer send held by the stale-resume gate, re-dispatchable verbatim. */
type StaleHeldSubmit = {
  content: ChatInputEditorContent
  options: {
    mentionContexts?: MentionContextDescriptor[]
    imageAttachments?: ChatAttachment[]
    htmlContent?: string
    includeComposerAttachments?: boolean
    clearComposerOnSend?: boolean
    /** The composer's draft version when the send was made; see `submitContent`. */
    heldDraftVersion?: number
  }
}

/** A composer send held until its provider is connected, re-dispatchable verbatim. */
type ConnectHeldSubmit = {
  content: ChatInputEditorContent
  options: StaleHeldSubmit['options'] & {
    attachments?: ChatAttachment[]
    quoteAttachments?: ChatSurfaceQuoteAttachment[]
    resubmit?: { messageIndex: number }
    skipStaleResumeGate?: boolean
  }
}

function internalChatBranchOperationFailure(
  projectPath: string,
  requestId: number,
  requestKind: ProjectGitRequestKind,
  error: string,
): ProjectGitStatusResponse {
  return {
    success: false,
    projectPath,
    isGitRepository: false,
    currentBranch: null,
    defaultBranch: null,
    dirtyFileCount: 0,
    branches: [],
    error,
    errorType: 'git-command-failed',
    requestId,
    requestKind,
  }
}

function runtimeCommandSnapshot(runtime: BrowserShellRuntimeSelection): BrowserShellRuntimeSelection {
  return {
    provider: runtime.provider,
    model: runtime.model,
    ...(runtime.credentialSource ? { credentialSource: runtime.credentialSource } : {}),
    intelligenceLevel: runtime.intelligenceLevel,
    speed: runtime.speed,
    agentExecutionMode: runtime.agentExecutionMode,
    ...(runtime.chatMode ? { chatMode: runtime.chatMode } : {}),
    ...(runtime.permissionMode ? { permissionMode: runtime.permissionMode } : {}),
    ...(typeof runtime.revision === 'number' ? { revision: runtime.revision } : {}),
  }
}

// 'unknown' until the host answers `newtab:default-browser-status-request`:
// the banner is omitted from the first frame (and from the boot shell, which
// must match it pixel-for-pixel) and only appears once the host confirms Radius
// is not the default browser and prompting is allowed.
type DefaultBrowserPromptState = 'unknown' | 'visible' | 'pending' | 'dismissed'
type ChatProjectAttachment = NewtabTabSnapshot['projectAttachment']

type ChatPageNewtabSnapshotHandlers = {
  applyGlobalSnapshot: ReturnType<typeof useNewtabSnapshot>['applyGlobalSnapshot']
  applyTabSnapshot: ReturnType<typeof useNewtabSnapshot>['applyTabSnapshot']
}

function startComposerDropdownController(controller: ChatComposerController): ChatComposerController {
  return {
    ...controller,
    showBranchDropdown: false,
    providers: controller.providers
      ? { ...controller.providers, openDirection: 'down' as const }
      : controller.providers,
    models: controller.models
      ? { ...controller.models, openDirection: 'up' as const }
      : controller.models,
  }
}

function summarizeChatCommand(command: ChatPageCommand): Record<string, unknown> {
  if (command.type === 'send' || command.type === 'steer') {
    return {
      type: command.type,
      chatId: command.chatId,
      clientMessageId: command.clientMessageId ?? null,
      textLength: command.text.length,
      hasHtmlContent: Boolean(command.htmlContent),
      mentionContextCount: command.mentionContexts?.length ?? 0,
      imageAttachmentCount: command.imageAttachments?.length ?? 0,
      tabAttachmentCount: command.tabAttachments?.length ?? 0,
      isResubmit: command.type === 'send' && Boolean(command.resubmit),
      resubmitMessageIndex: command.type === 'send' ? command.resubmit?.messageIndex ?? null : null,
    }
  }
  if (command.type === 'open-review-diff') {
    return {
      type: command.type,
      chatId: command.chatId,
      projectPath: command.projectPath,
      projectLabel: command.projectLabel ?? null,
      turnId: command.turnId ?? null,
      turnIndex: command.turnIndex ?? null,
      initialFilePath: command.initialFilePath ?? null,
      fileCount: command.files.length,
      filePaths: command.files.map((file) => file.path).slice(0, 25),
    }
  }
  if (command.type === 'set-default-chat-model') {
    return {
      type: command.type,
      model: command.model,
    }
  }
  if ('chatId' in command) {
    return {
      type: command.type,
      chatId: command.chatId,
    }
  }
  return { type: command.type }
}

function reviewDiffFilesForCommand(context: ChatFileChangeSummaryActionContext) {
  return context.files.map((file) => ({
    path: file.path,
    ...(typeof file.projectPath === 'string' ? { projectPath: file.projectPath } : {}),
    additions: file.additions,
    deletions: file.deletions,
    ...(typeof file.displayDiffContent === 'string' ? { displayDiffContent: file.displayDiffContent } : {}),
    ...(typeof file.diffContent === 'string' ? { diffContent: file.diffContent } : {}),
    ...(typeof file.firstChangedLine === 'number' ? { firstChangedLine: file.firstChangedLine } : {}),
  }))
}

function getProjectLabel(projectPath: string): string {
  const normalized = projectPath.replace(/[\\/]+$/, '')
  return normalized.split(/[\\/]/).pop() || projectPath
}

function hasProjectAttachment(attachment: ChatProjectAttachment | null | undefined): boolean {
  return Boolean(attachment?.projectPath || attachment?.projectLabel)
}

function projectAttachmentFromChatContext(
  context: ChatPageSnapshot['context'] | null | undefined,
): ChatProjectAttachment | null {
  const identity = context?.identity
  const projectPath = identity?.projectPath?.trim() || null
  const projectLabel = identity?.projectLabel?.trim() || null
  if (!projectPath && !projectLabel) return null
  return {
    projectPath,
    projectLabel,
    workspaceKind: null,
    workspaceId: null,
    sourceProjectPath: null,
  }
}

/**
 * Report errors that fired during the boot-shell window (before this module
 * — and Sentry with it — loaded). The boot entry buffers them on `window`;
 * see boot.ts. The dynamic import resolves from this same chunk, so it adds
 * no network cost — it only avoids a second static import of sentry-runtime
 * (the entrypoint contract test pins the first import line).
 */
function flushChatBootShellErrors(): void {
  const holder = window as Window & {
    __radiusChatBootErrors?: Array<{ message: string; stack?: string; source: string }>
  }
  const buffered = holder.__radiusChatBootErrors
  delete holder.__radiusChatBootErrors
  if (!Array.isArray(buffered) || buffered.length === 0) return
  void import('@renderer/lib/observability/sentry-runtime').then(({ withSentryRenderer }) => {
    withSentryRenderer((sentry) => {
      for (const entry of buffered) {
        const error = new Error(`[chat-boot:${entry.source}] ${entry.message}`)
        if (entry.stack) error.stack = entry.stack
        sentry.captureException(error)
      }
    })
  })
}

initSentryRenderer({ deferReplay: true })
flushChatBootShellErrors()
startChatReplayAfterHandoff(startSentryReplay)
registerInternalPageThemeBootstrap()
installRadiusCoreSurfaceBrowserShellShim()

document.documentElement.dataset.page = 'chat'

type QueuedComposerMessage = {
  id: string
  text: string
  inputText: string
  html: string
  modelSelection?: ChatInputModelSelection
  mentionContexts: MentionContextDescriptor[]
  imageAttachments: ChatAttachment[]
  quoteAttachments: ChatSurfaceQuoteAttachment[]
}

function queuedMessagesFromPersisted(
  messages: readonly PersistedQueuedComposerMessage[],
): QueuedComposerMessage[] {
  return messages.map((message) => ({
    id: message.id,
    text: message.text,
    inputText: message.inputText,
    html: message.html,
    ...(message.modelSelection ? { modelSelection: message.modelSelection } : {}),
    mentionContexts: message.mentionContexts,
    imageAttachments: message.imageAttachments,
    quoteAttachments: message.quoteAttachments,
  }))
}

type RadiusCoreChatApi = {
  sendCommand(command: ChatPageCommand): void
  onSnapshot(listener: (snapshot: ChatPageSnapshot) => void): () => void
  resumeAdvice?(request: BrowserShellChatResumeAdviceRequest): Promise<BrowserShellChatResumeAdviceResponse>
  dismissResumeWarning?(
    request: BrowserShellChatResumeWarningDismissRequest,
  ): Promise<BrowserShellChatResumeWarningDismissResponse>
  connectAuth?(
    request: BrowserShellAgentHarnessConnectRequest,
  ): Promise<BrowserShellAgentHarnessConnectResponse>
  getSubagents?: ReadSubagents
  sendSubagentMessage?: SendSubagentMessage
  getBackgroundTasks?(
    request: BrowserShellChatBackgroundTasksGetRequest,
  ): Promise<BrowserShellChatBackgroundTasksGetResponse>
  onBackgroundTasksChanged?(
    listener: (snapshot: BrowserShellChatBackgroundTasksSnapshot) => void,
  ): () => void
  stopBackgroundTask?(
    request: BrowserShellChatBackgroundTaskStopRequest,
  ): Promise<BrowserShellChatBackgroundTaskStopResponse>
}

const readInternalPageSubagents: ReadSubagents = async request => {
  const api = getRadiusCoreChatApi()
  if (!api?.getSubagents) return { ok: false, agents: [], error: 'Subagent history is unavailable.' }
  return api.getSubagents(request)
}

const sendInternalPageSubagentMessage: SendSubagentMessage = async request => {
  const api = getRadiusCoreChatApi()
  if (!api?.sendSubagentMessage) return { ok: false, error: 'Subagent messaging is unavailable.' }
  return api.sendSubagentMessage(request)
}

type BrowserShellTabMentionEditorHandle = BrowserShellChatEditorHandle & {
  state?: Parameters<typeof browserTabMentionPluginKey.getState>[0]
}

type BrowserShellRichEditorHandle = BrowserShellChatEditorHandle & {
  commands?: {
    setContent?: (content: string, options?: { emitUpdate?: boolean }) => boolean
    focus?: (position?: 'start' | 'end' | number) => boolean
    setTextSelection?: (position: number | { from: number; to: number }) => boolean
    blur?: () => boolean
  }
  view?: {
    dom?: HTMLElement
    focus?: () => void
  }
  state?: { doc: { content: { size: number } } }
}

function getRadiusCoreChatApi(): RadiusCoreChatApi | null {
  const root = window as Window & {
    chrome?: {
      corona?: {
        agent?: Partial<RadiusCoreChatApi>
      }
    }
  }
  const chat = root.chrome?.corona?.agent
  if (
    typeof chat?.sendCommand !== 'function' ||
    typeof chat.onSnapshot !== 'function'
  ) {
    return null
  }
  return chat as RadiusCoreChatApi
}

const radiusCoreBackgroundTasksRegistry = createChatBackgroundTasksRegistry({
  getTasks: async (conversationId) => {
    const chatApi = getRadiusCoreChatApi()
    if (!chatApi?.getBackgroundTasks) {
      return { ok: false, conversationId, tasks: [], error: 'Background tasks unavailable.' }
    }
    return await chatApi.getBackgroundTasks({ conversationId })
  },
  subscribe: (listener) => getRadiusCoreChatApi()?.onBackgroundTasksChanged?.(listener) ?? (() => {}),
})

function createClientMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function pendingMessageToEntry(
  message: PendingUserMessage,
  index: number,
  baseMessageIndex: number,
  baseTurnIndex: number,
): UserMessageEntry {
  // An optimistic steer renders inline in the turn it steers (delivery + that
  // turn's index/id), not as a brand-new top-level turn.
  const isSteer = message.delivery === 'steer'
  return {
    key: message.clientMessageId,
    turnIndex: isSteer ? message.turnIndex ?? Math.max(0, baseTurnIndex - 1) : baseTurnIndex + index,
    ...(message.turnId ? { turnId: message.turnId } : {}),
    messageIndex: baseMessageIndex + index,
    text: message.htmlContent ?? message.displayText,
    htmlContent: message.htmlContent,
    contentAsHTML: Boolean(message.htmlContent),
    ...(isSteer ? { delivery: 'steer' as const } : {}),
    providerId: message.providerId,
    modelId: message.modelId,
    sentAt: message.createdAt,
    imageAttachments: message.imageAttachments,
    quoteAttachments: message.quoteAttachments,
    pageReferences: message.pageReferences,
  }
}

function buildTabAttachments(mentionContexts: readonly MentionContextDescriptor[]): BrowserTabAttachmentDescriptor[] {
  const { tabMentions } = partitionMentionContexts(mentionContexts)
  return tabMentions
    .map((mention) => descriptorToTabAttachment(mention, { expandGroup: () => [] }))
    .filter((attachment): attachment is BrowserTabAttachmentDescriptor => attachment !== null)
}

/**
 * The start transition normally ends when the logo exit animation
 * lands (animationend); this timer is only the safety net for a transition
 * where that animation never runs.
 */
const START_TRANSITION_FALLBACK_MS = 1500

function tabIdToMentionNumber(tabId: string, fallback: number): number {
  const normalized = tabId.startsWith('tab:') ? tabId.slice('tab:'.length) : tabId
  const parsed = Number.parseInt(normalized, 10)
  return Number.isFinite(parsed) ? parsed : fallback
}

function useLatestValue<T>(value: T): React.MutableRefObject<T> {
  const ref = React.useRef(value)
  React.useEffect(() => {
    ref.current = value
  }, [value])
  return ref
}

function getDocumentVisible(): boolean {
  return typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
}

function subscribeDocumentVisible(onStoreChange: () => void): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => {}

  document.addEventListener('visibilitychange', onStoreChange)
  window.addEventListener('pageshow', onStoreChange)
  window.addEventListener('focus', onStoreChange)
  window.addEventListener('blur', onStoreChange)
  return () => {
    document.removeEventListener('visibilitychange', onStoreChange)
    window.removeEventListener('pageshow', onStoreChange)
    window.removeEventListener('focus', onStoreChange)
    window.removeEventListener('blur', onStoreChange)
  }
}

function useDocumentVisible(): boolean {
  const [visible, setVisible] = React.useState(getDocumentVisible)
  React.useEffect(() => {
    // The flip is applied inside a transition on purpose. A synchronous store
    // update here would re-render the whole page inside the visibilitychange
    // dispatch, ahead of the renderer's first frame after a tab return. The
    // transcript DOM is already current (hidden text settles as it arrives),
    // so nothing visible depends on this flag landing in that first frame;
    // letting React yield keeps the first paint on the earliest vsync.
    const update = () => {
      const next = getDocumentVisible()
      recordChatDeliveryDiagnostic('page.visibility', { documentVisible: next, reason: 'document' })
      React.startTransition(() => setVisible(next))
    }
    update()
    return subscribeDocumentVisible(update)
  }, [])
  return visible
}

function isChatPageForegroundForTranscript(
  visibilityState: ChatPageVisibilityStatePayload | null,
  documentVisible: boolean,
): boolean {
  // The document's own lifecycle signal is the renderer's truth about whether
  // it can paint: it flips the moment Chromium shows or hides this widget. The
  // host payload only arrives after the shell's activation commit, so it can
  // trail the first frames after a tab return by tens of milliseconds. Treat
  // either signal as foreground so transcript work never waits on the shell.
  // (A restored or freshly reloaded ContentView can also become paint-visible
  // before the host replays its payload; the same rule covers that.)
  if (documentVisible) return true
  if (!visibilityState) return false

  // `pageVisible` is native/compositor state and can lag a tab activation while
  // the ContentView rebinds. Treat the active chat tab as foreground for
  // transcript work so users never see hidden-tab agent placeholders flash in.
  return visibilityState.pageVisible || visibilityState.active
}

function clearEditorContent(editor: BrowserShellChatEditorHandle | null): void {
  const richEditor = editor as BrowserShellRichEditorHandle | null
  exitBrowserShellComposerSuggestions(richEditor)
  richEditor?.commands?.setContent?.('', { emitUpdate: false })
}

function escapeEditorHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function editorHtmlFromText(value: string): string {
  const blocks = value
    .trim()
    .split(/\n{2,}/)
    .flatMap((block) => {
      const trimmed = block.trim()
      return trimmed ? [trimmed] : []
    })
  return blocks
    .map((block) => `<p>${block.split(/\n/).map(escapeEditorHtml).join('<br>')}</p>`)
    .join('')
}

function editorHtmlFromContent(html: string | undefined, text: string): string {
  const trimmedHtml = html?.trim()
  if (trimmedHtml && trimmedHtml !== '<p></p>') return trimmedHtml
  return editorHtmlFromText(text)
}

function joinEditorHtmlFragments(...fragments: string[]): string {
  return fragments.map((fragment) => fragment.trim()).filter(Boolean).join('')
}

function ChatInternalPage({
  chatId,
  surfaceId,
}: {
  chatId: string | null
  surfaceId: string | null
}) {
  // The boot script subscribes before React loads; paint the snapshot it
  // already holds instead of one skeleton frame before the effect replays it.
  const [snapshot, setSnapshot] = React.useState<ChatPageSnapshot | null>(() => chatBootstrapSnapshot.read(chatId))
  const pageContextBootstrap = React.useSyncExternalStore(
    chatPageContextBootstrap.subscribe, chatPageContextBootstrap.read, chatPageContextBootstrap.read,
  )
  const [draft, setDraft] = React.useState('')
  const draftLatestRef = useLatestValue(draft)
  const [startSubmitError, setStartSubmitError] = React.useState<string | null>(null)
  const [acceptedStartChatId, setAcceptedStartChatId] = React.useState<string | null>(null)
  const [firstChatSubmit] = React.useState(() => new FirstChatSubmit())
  const isStartingChat = React.useSyncExternalStore(firstChatSubmit.subscribe, firstChatSubmit.getIsStarting)
  React.useEffect(() => () => firstChatSubmit.dispose(), [firstChatSubmit])
  const [dismissedPageContextId, setDismissedPageContextId] = React.useState<string | null>(null)
  const draftHtmlRef = React.useRef<string | undefined>(undefined)
  const [showMissingChat, setShowMissingChat] = React.useState(false)
  const [pendingUserMessages, setPendingUserMessages] = React.useState<PendingUserMessage[]>([])
  const [queuedMessages, setQueuedMessages] = React.useState<QueuedComposerMessage[]>([])
  const queuedMessageIdRef = React.useRef(0)
  const [dismissedErrorMessage, setDismissedErrorMessage] = React.useState<string | null>(null)
  const recoveryInFlightRef = React.useRef<string | null>(null)
  const [recoveryRetryError, setRecoveryRetryError] = React.useState<{ chatId: string; message: string } | null>(null)
  const [profileColorHex, setProfileColorHex] = React.useState(DEFAULT_INTERNAL_CHAT_ACCENT)
  const [isTerminalOpen, setIsTerminalOpen] = React.useState(false)
  const isTerminalOpenRef = React.useRef(isTerminalOpen)
  isTerminalOpenRef.current = isTerminalOpen
  const [isTerminalResizing, setIsTerminalResizing] = React.useState(false)
  const [terminalHeightPx, setTerminalHeightPx] = React.useState(INTERNAL_CHAT_TERMINAL_HEIGHT_PX)
  const [defaultBrowserPromptState, setDefaultBrowserPromptState] =
    React.useState<DefaultBrowserPromptState>(chatCreationSeed?.defaultBrowserPrompt ?? 'unknown')
  const [worktreePendingArchive, setWorktreePendingArchive] =
    React.useState<NewtabRecentProject | null>(null)
  const [worktreePendingDelete, setWorktreePendingDelete] =
    React.useState<NewtabArchivedProject | null>(null)
  const [isStartTransitioning, setIsStartTransitioning] = React.useState(false)
  const [isStartSubmitPending, setIsStartSubmitPending] = React.useState(false)
  const [hostVisibilityState, setHostVisibilityState] =
    React.useState<ChatPageVisibilityStatePayload | null>(null)
  const dispatchedSeedRef = React.useRef<string | null>(null)
  const startSubmitPendingRef = React.useRef(false)
  const draftHydratedRef = React.useRef(false)
  const startTransitionCleanupRef = React.useRef<(() => void) | null>(null)
  const firstMessageSourceTopRef = React.useRef<number | null>(null)
  const skipNextPageStatePersistRef = React.useRef(false)
  const drainingQueuedMessageRef = React.useRef<string | null>(null)
  const staleResumeGateRef = React.useRef<StaleResumeGate<StaleHeldSubmit> | null>(null)
  const agentConnectGateRef = React.useRef<AgentConnectGate<ConnectHeldSubmit> | null>(null)
  // The composer's draft changed: text edited, attachment added or removed,
  // page card removed. A send held by either gate was made from the draft as
  // it was, so it is given up; the user sends again from what is there now.
  const noteComposerDraftChanged = React.useCallback(() => {
    agentConnectGateRef.current?.draftChanged()
    staleResumeGateRef.current?.cancel()
  }, [])
  const editorRef = React.useRef<BrowserShellChatEditorHandle | null>(null)
  const unbindPageFocusRef = React.useRef<(() => void) | null>(null)
  const terminalDockRef = React.useRef<ProjectTerminalDockHandle | null>(null)
  const terminalFocusedRef = React.useRef(false)
  const {
    cancelTerminalFocus,
    requestTerminalFocus,
    terminalFocusRequestId,
  } = useTerminalFocusIntent()
  const [fallbackNewtabTerminalId] = React.useState(() => `newtab-terminal-${createClientMessageId()}`)
  const inputShellRef = React.useRef<HTMLDivElement | null>(null)
  const omnibarFocusLeaseRef = React.useRef(new NativeOmnibarPageFocusLease())
  const pendingChatInputFocusRef = React.useRef(false)
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  const projectTriggerRef = React.useRef<HTMLButtonElement | null>(null)
  const greetingProjectTriggerRef = React.useRef<HTMLButtonElement | null>(null)
  const branchTriggerRef = React.useRef<HTMLButtonElement | null>(null)
  const newtabSnapshotHandlersRef = React.useRef<ChatPageNewtabSnapshotHandlers | null>(null)
  // Warm newtab adoption (Cmd+T primary path). Ref-indirected because the
  // useContentViewPage handler map is built before the callbacks exist in
  // render order (same pattern as newtabSnapshotHandlersRef).
  const warmNewtabAdoptHandlersRef = React.useRef<{
    adopt: (payload: { adoptId: string }) => void
    commit: (payload: { adoptId: string; browserTabId: number }) => void
  } | null>(null)
  const projectBranchesUpdatedRef = React.useRef<((payload: ProjectGitStatusResponse) => void) | null>(null)
  const branchDropdownRequestIdRef = React.useRef(INTERNAL_CHAT_BRANCH_BRIDGE_REQUEST_ID_BASE)
  const pendingBranchDropdownRequestsRef =
    React.useRef<Map<number, PendingInternalChatBranchRequest> | null>(null)
  if (pendingBranchDropdownRequestsRef.current === null) {
    pendingBranchDropdownRequestsRef.current = new Map()
  }
  const pendingBranchDropdownRequests = pendingBranchDropdownRequestsRef.current
  const chatCommandResultWaiterRef = React.useRef<ChatCommandResultWaiter | null>(null)
  if (chatCommandResultWaiterRef.current === null) {
    chatCommandResultWaiterRef.current = new ChatCommandResultWaiter()
  }
  const chatCommandResultWaiter = chatCommandResultWaiterRef.current
  const branchDropdownBranchesUpdatedRef = React.useRef<((payload: ProjectGitStatusResponse) => void) | null>(null)
  branchDropdownBranchesUpdatedRef.current = (payload) => {
    const requestId = payload.requestId
    if (typeof requestId !== 'number') return
    const pending = pendingBranchDropdownRequests.get(requestId)
    if (!pending || payload.requestKind !== pending.requestKind) return
    window.clearTimeout(pending.timeoutId)
    pendingBranchDropdownRequests.delete(requestId)
    pending.resolve(payload)
  }
  const attachments = useBrowserShellImageAttachments()
  // Read saved quotes at mount: an inherited split birth skips the stored-state
  // restore below, and a selection side chat is born with its quote saved.
  const [quoteAttachments, setQuoteAttachments] = React.useState<ChatSurfaceQuoteAttachment[]>(
    () => loadChatPageState(chatId, surfaceId)?.composer.quoteAttachments ?? [],
  )
  const addQuoteAttachment = React.useCallback((text: string) => {
    const attachment = createChatSurfaceQuoteAttachment(text)
    if (!attachment) return
    setQuoteAttachments((current) => [...current, attachment])
  }, [])
  const removeQuoteAttachment = React.useCallback((id: string) => {
    setQuoteAttachments((current) => current.filter((attachment) => attachment.id !== id))
  }, [])
  const clearQuoteAttachments = React.useCallback(() => setQuoteAttachments([]), [])
  const { activeMenu, cardRef, portalOwnerId, toggleMenu, closeMenu } = useInternalPageMenuState(greetingProjectTriggerRef)
  const logProjectTriggerEvent = React.useCallback((
    event: React.MouseEvent<HTMLButtonElement> | React.PointerEvent<HTMLButtonElement>,
  ) => {
    logNewtabSplitDebug('internal-chat-project-trigger', 'H9', event.type, {
      activeMenu,
      portalOwnerId,
      button: 'button' in event ? event.button : null,
      clientX: Math.round(event.clientX),
      clientY: Math.round(event.clientY),
      isTrusted: event.nativeEvent.isTrusted,
      target: summarizeDebugElement(event.target),
      currentTarget: summarizeDebugElement(event.currentTarget),
      elementFromPoint: summarizeDebugElement(document.elementFromPoint(event.clientX, event.clientY)),
      trigger: summarizeDebugElement(projectTriggerRef.current),
    })
  }, [activeMenu, portalOwnerId])

  const focusChatInput = React.useCallback(() => {
    if (!pageFocus.canFocus()) return false
    if (omnibarFocusLeaseRef.current.isActive()) {
      pendingChatInputFocusRef.current = true
      return false
    }
    cancelTerminalFocus()
    const editor = editorRef.current as BrowserShellRichEditorHandle | null
    const editorDom = mountedPageEditorView(editor)?.dom ??
      inputShellRef.current?.querySelector<HTMLElement>('.ProseMirror') ??
      null
    if (!editor && !editorDom) return false

    pendingChatInputFocusRef.current = !focusPageEditor(
      editor ?? { view: { dom: editorDom ?? undefined } },
      'end',
    )
    return !pendingChatInputFocusRef.current
  }, [cancelTerminalFocus])

  React.useEffect(() => {
    connectPageFocus()
    return () => unbindPageFocusRef.current?.()
  }, [])

  const closeMenuRef = useLatestValue(closeMenu)
  const focusChatInputRef = useLatestValue(focusChatInput)
  const restorePageInputFocus = usePageInputFocus({
    focusDefault: focusChatInput,
    isBlocked: () => omnibarFocusLeaseRef.current.isActive(),
    cancelPendingFocus: () => {
      pendingChatInputFocusRef.current = false
      cancelTerminalFocus()
    },
  })

  const focusComposerFromShortcut = React.useCallback(() => {
    closeMenuRef.current()
    pageFocus.requestComposerFocus()
  }, [closeMenuRef])
  const focusComposerFromShortcutRef = useLatestValue(focusComposerFromShortcut)

  React.useEffect(() => {
    // Fallback for the in-page case when the `chat.focus-composer`
    // globalShortcut registration is unavailable (another app owns Cmd+E):
    // with page focus the raw keydown still reaches this document. The
    // primary delivery is the host's `newtab:focus-intent` message, which
    // works even when key focus is in the address bar or native omnibar —
    // states this page's own key listeners can never observe.
    const handleFocusShortcut = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== 'e' ||
        !event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing
      ) {
        return
      }

      event.preventDefault()
      event.stopPropagation()
      focusComposerFromShortcut()
    }

    document.addEventListener('keydown', handleFocusShortcut, true)
    return () => {
      document.removeEventListener('keydown', handleFocusShortcut, true)
    }
  }, [focusComposerFromShortcut])

  const closeTerminalAndFocusChatInput = React.useCallback(() => {
    terminalFocusedRef.current = false
    isTerminalOpenRef.current = false
    setIsTerminalOpen(false)
    setIsTerminalResizing(false)
    focusChatInput()
  }, [focusChatInput])

  const toggleTerminal = React.useCallback((options: { focusIfOpen?: boolean } = {}) => {
    pageFocus.cancelPending()
    closeMenu()
    if (isTerminalOpenRef.current) {
      if (options.focusIfOpen === true && !terminalFocusedRef.current) {
        const editor = editorRef.current as BrowserShellRichEditorHandle | null
        blurPageEditor(editor)
        requestTerminalFocus()
        return
      }
      terminalFocusedRef.current = false
      isTerminalOpenRef.current = false
      setIsTerminalOpen(false)
      setIsTerminalResizing(false)
      focusChatInput()
      return
    }

    const editor = editorRef.current as BrowserShellRichEditorHandle | null
    blurPageEditor(editor)
    isTerminalOpenRef.current = true
    setIsTerminalOpen(true)
    requestTerminalFocus()
  }, [closeMenu, focusChatInput, requestTerminalFocus])
  const toggleTerminalRef = useLatestValue(toggleTerminal)

  const { info, post } = useContentViewPage(CHAT_PAGE, {
    [NEWTAB_START_CHAT_RESULT_CHANNEL]: (result) => { firstChatSubmit.settle(result) },
    'theme:changed': (appearance) => {
      applyInternalPageAppearance(appearance)
    },
    'profiles:updated': ({ colorHex, offTheRecord }) => {
      if (typeof colorHex === 'string' && colorHex.trim()) {
        setProfileColorHex(colorHex)
        persistInternalPageAppearance({ colorHex })
      }
      applyInternalPagePrivateState(offTheRecord === true)
    },
    'chat:toggle-terminal': (payload) => {
      toggleTerminalRef.current({ focusIfOpen: payload.focusIfOpen === true })
    },
    'chat:visibility-state': (payload) => {
      recordChatDeliveryDiagnostic('page.visibility', {
        pageVisible: payload.pageVisible, active: payload.active, reason: 'native-tab',
        clientMessageId: firstChatSubmit.pendingClientMessageId,
      })
      setHostVisibilityState(payload)
    },
    'chat:command-result': (payload) => {
      chatCommandResultWaiter.settle(payload)
      if (payload.queued) {
        setPendingUserMessages(current => current.filter(message => message.clientMessageId !== payload.clientMessageId))
      }
    },
    'newtab:toggle-terminal': (payload) => {
      toggleTerminalRef.current({ focusIfOpen: payload.focusIfOpen === true })
    },
    'newtab:focus-input': (payload) => {
      if (payload?.restore === true) restorePageInputFocus()
      else focusComposerFromShortcutRef.current()
    },
    'newtab:omnibar-focus-changed': (payload) => {
      const wasActive = omnibarFocusLeaseRef.current.isActive()
      const active = omnibarFocusLeaseRef.current.update(payload)
      if (active) {
        const editor = editorRef.current as BrowserShellRichEditorHandle | null
        blurPageEditor(editor)
      } else if (wasActive && pendingChatInputFocusRef.current) {
        focusChatInputRef.current()
      }
    },
    'terminal:new-tab': () => {
      terminalDockRef.current?.newTerminal()
    },
    'terminal:close-tab': () => {
      terminalDockRef.current?.closeActiveTerminalTab()
    },
    'terminal:interrupt-command': () => {
      terminalDockRef.current?.interruptActiveTerminalCommand()
    },
    'newtab:default-browser-status': ({ isDefault, canPrompt }) => {
      logDefaultBrowserPromptDebug('[internal-chat:default-browser] status', { isDefault, canPrompt })
      if (chatCreationSeed) recordChatCreationSeedCheck('default-browser',
        chatCreationSeed.defaultBrowserPrompt === 'unknown' ? null
          : (chatCreationSeed.defaultBrowserPrompt === 'visible') === (!isDefault && canPrompt))
      setDefaultBrowserPromptState((current) => {
        if (isDefault || !canPrompt) return 'dismissed'
        if (current === 'pending') return 'visible'
        if (current === 'unknown') return 'visible'
        return current
      })
    },
    [NEWTAB_GLOBAL_SNAPSHOT_CHANNEL]: (payload) => {
      newtabSnapshotHandlersRef.current?.applyGlobalSnapshot(payload)
    },
    [NEWTAB_TAB_SNAPSHOT_CHANNEL]: (payload) => {
      newtabSnapshotHandlersRef.current?.applyTabSnapshot(payload)
    },
    'newtab:adopt': (payload) => {
      warmNewtabAdoptHandlersRef.current?.adopt(payload)
    },
    'newtab:adopt-commit': (payload) => {
      warmNewtabAdoptHandlersRef.current?.commit(payload)
    },
    'project-branches:updated': (payload) => {
      debugProjectGitBranchSync('chat-page:project-branches-updated', {
        projectPath: payload.projectPath,
        requestId: payload.requestId ?? null,
        requestKind: payload.requestKind ?? null,
        success: payload.success,
        currentBranch: payload.currentBranch,
      })
      branchDropdownBranchesUpdatedRef.current?.(payload)
      projectBranchesUpdatedRef.current?.(payload)
    },
  })
  const documentVisible = useDocumentVisible()
  const isInternalChatPageVisible = isChatPageForegroundForTranscript(
    hostVisibilityState,
    documentVisible,
  )
  // Before the host has supplied authoritative native-tab visibility, allow
  // the document-visible page to hydrate only its current runway. Kicking off
  // a full-history layout preload in every restored ContentView would make
  // background tabs compete for main/renderer time during startup.
  const canPreloadFullTranscript = hostVisibilityState !== null && isInternalChatPageVisible
  // Bottom-follow must survive a hidden interval. Dropping the transcript's
  // follow flag with the tab left the hidden transcript at the scroll offset it
  // had when it was hidden while the answer grew below it; re-enabling follow on
  // return then scrolled to the bottom one frame after the answer had already
  // been shown. Once this page has been foreground, keep following: the
  // transcript pins the hidden DOM to the bottom as it settles, so the first
  // frame after a tab return is already the final one.
  const [hasBeenForeground, setHasBeenForeground] = React.useState(false)
  React.useEffect(() => {
    if (isInternalChatPageVisible) setHasBeenForeground(true)
  }, [isInternalChatPageVisible])
  const transcriptFollowsBottom = isInternalChatPageVisible || hasBeenForeground

  const requestBranchDropdownProjectGit = React.useCallback((
    projectPath: string,
    requestKind: ProjectGitRequestKind,
    dispatch: (metadata: NewtabProjectGitRequestMetadata) => void,
  ): Promise<ProjectGitStatusResponse> => {
    const requestId = branchDropdownRequestIdRef.current + 1
    branchDropdownRequestIdRef.current = requestId

    return new Promise((resolve) => {
      const timeoutId = window.setTimeout(() => {
        pendingBranchDropdownRequests.delete(requestId)
        resolve(internalChatBranchOperationFailure(
          projectPath,
          requestId,
          requestKind,
          'Timed out waiting for branch operation.',
        ))
      }, INTERNAL_CHAT_BRANCH_BRIDGE_TIMEOUT_MS)

      pendingBranchDropdownRequests.set(requestId, {
        requestKind,
        resolve,
        timeoutId,
      })

      try {
        dispatch({ requestId, requestKind })
      } catch (error) {
        window.clearTimeout(timeoutId)
        pendingBranchDropdownRequests.delete(requestId)
        resolve(internalChatBranchOperationFailure(
          projectPath,
          requestId,
          requestKind,
          error instanceof Error ? error.message : 'Unable to send branch operation.',
        ))
      }
    })
  }, [pendingBranchDropdownRequests])

  React.useEffect(() => () => {
    for (const pending of pendingBranchDropdownRequests.values()) {
      window.clearTimeout(pending.timeoutId)
    }
    pendingBranchDropdownRequests.clear()
  }, [pendingBranchDropdownRequests])

  React.useEffect(
    () => () => chatCommandResultWaiter.dispose(),
    [chatCommandResultWaiter],
  )

  const branchDropdownProjectGit = React.useMemo<NonNullable<ChatComposerController['branchProjectGit']>>(() => ({
    status: (request: ProjectGitStatusRequest) =>
      requestBranchDropdownProjectGit(request.projectPath, 'refresh', (metadata) => {
        post('chat:project-branches-refresh', {
          projectPath: request.projectPath,
          ...metadata,
        })
      }),
    checkoutBranch: (request: ProjectGitCheckoutBranchRequest) =>
      requestBranchDropdownProjectGit(request.projectPath, 'checkout', (metadata) => {
        post('chat:project-branch-checkout', {
          projectPath: request.projectPath,
          branchName: request.branchName,
          ...metadata,
        })
      }),
    createAndCheckoutBranch: (request: ProjectGitCheckoutBranchRequest) =>
      requestBranchDropdownProjectGit(request.projectPath, 'create-checkout', (metadata) => {
        post('chat:project-branch-create-checkout', {
          projectPath: request.projectPath,
          branchName: request.branchName,
          ...metadata,
        })
      }),
    commitAndCheckoutBranch: (request: ProjectGitCommitAndCheckoutBranchRequest) =>
      requestBranchDropdownProjectGit(request.projectPath, 'commit-checkout', (metadata) => {
        post('chat:project-branch-commit-checkout', {
          projectPath: request.projectPath,
          branchName: request.branchName,
          message: request.message,
          ...(typeof request.includeUnstaged === 'boolean'
            ? { includeUnstaged: request.includeUnstaged }
            : {}),
          ...metadata,
        })
      }),
  }), [post, requestBranchDropdownProjectGit])

  const handleTerminalFocusChange = React.useCallback((focused: boolean) => {
    terminalFocusedRef.current = focused
    if (!focused) cancelTerminalFocus()
    sendChatSurfaceTerminalFocusChanged(post, focused)
  }, [cancelTerminalFocus, post])

  const {
    global: newtabGlobalSnapshot,
    tab: newtabTabSnapshot,
    runtimeDefaultsReady,
    runtimeDefaultsAuthoritative,
    setProjectAttachment,
    applyGlobalSnapshot,
    applyTabSnapshot,
  } = useNewtabSnapshot(info, BOOTSTRAP_PRESENTATION_SEED)
  newtabSnapshotHandlersRef.current = { applyGlobalSnapshot, applyTabSnapshot }

  const postChatCommand = React.useCallback((command: ChatPageCommand) => {
    const chatApi = getRadiusCoreChatApi()
    debugChatSend('internal-page:post-command', {
      ...summarizeChatCommand(command),
      transport: chatApi ? 'chrome.corona.agent' : 'contentViewPage',
      pageUrl: window.location.href,
    })
    if (chatApi) {
      chatApi.sendCommand(command)
      return
    }
    post('chat:command', command)
  }, [post])

  const handleOpenLink = React.useCallback((target: ChatLinkNavigationTarget) => {
    postChatCommand({
      type: 'open-link',
      target,
    })
  }, [postChatCommand])

  const requestChatTitle = useChatTitleRequest({ chatId, snapshot, postChatCommand })

  const restoreStoredPageState = React.useCallback((nextChatId: string | null) => {
    skipNextPageStatePersistRef.current = true
    drainingQueuedMessageRef.current = null
    queuedMessageIdRef.current = 0
    if (!nextChatId) {
      setDismissedPageContextId(null)
      attachments.clearAttachments()
      clearQuoteAttachments()
      setQueuedMessages([])
      setDraft('')
      draftHtmlRef.current = undefined
      setIsTerminalOpen(false)
      setIsTerminalResizing(false)
      setTerminalHeightPx(INTERNAL_CHAT_TERMINAL_HEIGHT_PX)
      setDismissedErrorMessage(null)
      draftHydratedRef.current = false
      return
    }

    const stored = loadChatPageState(nextChatId, surfaceId)
    setDismissedPageContextId(stored?.composer.dismissedPageContextId ?? null)
    const storedDraft = stored?.composer.draft ?? ''
    setQueuedMessages(queuedMessagesFromPersisted(stored?.composer.queuedMessages ?? []))
    setDraft(storedDraft)
    draftHtmlRef.current = undefined
    setIsTerminalOpen(stored?.ui.terminalOpen ?? false)
    setIsTerminalResizing(false)
    setTerminalHeightPx(stored?.ui.terminalHeightPx ?? INTERNAL_CHAT_TERMINAL_HEIGHT_PX)
    setDismissedErrorMessage(stored?.ui.dismissedErrorMessage ?? null)
    draftHydratedRef.current = Boolean(storedDraft)
    attachments.clearAttachments()
    setQuoteAttachments(stored?.composer.quoteAttachments ?? [])
    if (stored?.composer.imageAttachments.length) {
      void attachments.restoreAttachments(stored.composer.imageAttachments)
    }
    if (storedDraft) {
      postChatCommand({ type: 'set-draft', chatId: nextChatId, value: storedDraft })
    }
  }, [attachments, clearQuoteAttachments, postChatCommand, surfaceId])

  // --- Warm newtab adoption (Cmd+T primary path) ---------------------------
  // The hidden warm surface is a fully hydrated bare start page. On
  // 'newtab:adopt' it must become pristine SYNCHRONOUSLY (the page is idle
  // and hidden, so the reset is cheap) and ack so the shell never presents a
  // half-reset page; on 'newtab:adopt-commit' (the tab is active now) it
  // re-announces chat:command {type:'ready'} — the chat bridge installed on
  // adoption needs the announcement to deliver identity + start snapshot.
  const warmAdoptReadyRetryTimersRef = React.useRef<number[]>([])
  const snapshotForWarmAdoptRef = React.useRef<ChatPageSnapshot | null>(null)
  snapshotForWarmAdoptRef.current = snapshot
  const clearWarmAdoptReadyRetries = React.useCallback(() => {
    for (const timer of warmAdoptReadyRetryTimersRef.current) window.clearTimeout(timer)
    warmAdoptReadyRetryTimersRef.current = []
  }, [])
  const handleWarmNewtabAdopt = React.useCallback((payload: { adoptId: string }) => {
    const adoptId = typeof payload?.adoptId === 'string' ? payload.adoptId : ''
    if (!adoptId) return
    clearWarmAdoptReadyRetries()
    // Reset synchronously: composer text/attachments, queued + pending
    // messages, conversation snapshot, terminal, dismissed error, scroll.
    clearEditorContent(editorRef.current)
    firstChatSubmit.dispose()
    restoreStoredPageState(null)
    setPendingUserMessages([])
    setSnapshot(null)
    setShowMissingChat(false)
    dispatchedSeedRef.current = null
    window.scrollTo(0, 0)
    post('newtab:adopt-ack', { adoptId })
  }, [clearWarmAdoptReadyRetries, firstChatSubmit, post, restoreStoredPageState])
  const handleWarmNewtabAdoptCommit = React.useCallback(
    (_payload: { adoptId: string; browserTabId: number }) => {
      clearWarmAdoptReadyRetries()
      postChatCommand({
        type: 'ready',
        chatId,
        presentationGeneration: BOOTSTRAP_PRESENTATION_SEED?.generation ?? null,
        capabilities: CHAT_PAGE_READY_CAPABILITIES,
      })
      // Bounded re-announce in case the bridge install races the commit; a
      // delivered snapshot stops the retries.
      for (const delayMs of [150, 450, 1050]) {
        const timer = window.setTimeout(() => {
          if (snapshotForWarmAdoptRef.current) return
          postChatCommand({
            type: 'ready',
            chatId,
            presentationGeneration: BOOTSTRAP_PRESENTATION_SEED?.generation ?? null,
            capabilities: CHAT_PAGE_READY_CAPABILITIES,
          })
        }, delayMs)
        warmAdoptReadyRetryTimersRef.current.push(timer)
      }
    },
    [chatId, clearWarmAdoptReadyRetries, postChatCommand],
  )
  warmNewtabAdoptHandlersRef.current = {
    adopt: handleWarmNewtabAdopt,
    commit: handleWarmNewtabAdoptCommit,
  }
  React.useEffect(() => clearWarmAdoptReadyRetries, [clearWarmAdoptReadyRetries])

  useChatPageRouteChange(chatId, (previousChatId) => {
    setAcceptedStartChatId(null)
    if (chatId && !firstChatSubmit.pendingClientMessageId) {
      startSubmitPendingRef.current = false
      setIsStartSubmitPending(false)
    }
    const isInitialResolvedChat = previousChatId === null && chatId !== null
    if (isInitialResolvedChat) {
      setShowMissingChat(false)
      setDismissedErrorMessage(null)
      // A first-submit route adopts this surface's composer. Loading an empty
      // saved draft here would erase input typed while acceptance was pending.
      const isFirstSubmitAdoption = Boolean(firstChatSubmit.pendingClientMessageId)
        || acceptedStartChatId === chatId
        // A snapshot can consume the pending receipt before the route changes.
        // The submitted runtime still identifies this as the same surface.
        || firstSubmitRuntime !== null
      const isInheritedSplitBirth = chatCreationSeed?.runtimeInherited === true
        && chatPageContextBootstrap.read().seed?.chatId === chatId
      if (!isFirstSubmitAdoption && !isInheritedSplitBirth) {
        setStartRuntimeOverride(null)
        setFirstSubmitRuntime(null)
        restoreStoredPageState(chatId)
      }
      return
    }
    setSnapshot(null)
    setStartRuntimeOverride(null)
    setFirstSubmitRuntime(null)
    setShowMissingChat(false)
    setPendingUserMessages([])
    firstChatSubmit.dispose()
    restoreStoredPageState(chatId)
  })

  React.useEffect(() => {
    chatBootstrapSnapshot.connect(window.contentViewPage, chatId, BOOTSTRAP_PRESENTATION_SEED?.generation ?? null)
    return chatBootstrapSnapshot.subscribe((payload) => {
      if (chatId && payload.route.chatId !== chatId) return
      debugProjectGitBranchSync('chat-page:snapshot-received', {
        routeChatId: payload.route.chatId,
        expectedChatId: chatId,
        projectPath: payload.surface?.git?.projectPath ?? null,
        gitStatus: payload.surface?.git?.status ?? null,
        currentBranch: payload.surface?.git?.currentBranch ?? null,
      })
      if (payload.route.chatId && !firstChatSubmit.pendingClientMessageId) {
        startSubmitPendingRef.current = false
        setIsStartSubmitPending(false)
      }
      setSnapshot(payload)
      if (!draftHydratedRef.current && typeof payload.composer?.draft === 'string') {
        draftHydratedRef.current = true
        setDraft((current) => current || payload.composer?.draft || '')
      }
    })
  }, [chatId, firstChatSubmit])

  React.useEffect(() => () => {
    startTransitionCleanupRef.current?.()
    startTransitionCleanupRef.current = null
    document.documentElement.removeAttribute('data-internal-chat-start-transition')
  }, [])

  React.useEffect(() => {
    postChatCommand({
      type: 'ready',
      chatId,
      presentationGeneration: BOOTSTRAP_PRESENTATION_SEED?.generation ?? null,
      capabilities: CHAT_PAGE_READY_CAPABILITIES,
    })
  }, [chatId, postChatCommand])

  React.useEffect(() => {
    post('newtab:default-browser-status-request', {})
  }, [post])

  const state = snapshot?.route ?? null
  const resolvedChatId = snapshot?.route.chatId ?? chatId ?? acceptedStartChatId
  const context = snapshot?.context
  const contextProjectAttachment = React.useMemo(
    () => projectAttachmentFromChatContext(context),
    [context],
  )
  const surfaceProjectAttachment = React.useMemo<ChatProjectAttachment | null>(() => {
    const project = snapshot?.surface?.project
    if (!project || !hasProjectAttachment(project)) return null
    return project
  }, [snapshot?.surface?.project])
  const projectAttachment = React.useMemo<ChatProjectAttachment>(
    () => surfaceProjectAttachment
      ?? (hasProjectAttachment(newtabTabSnapshot.projectAttachment)
      ? newtabTabSnapshot.projectAttachment
      : contextProjectAttachment ?? newtabTabSnapshot.projectAttachment),
    [contextProjectAttachment, newtabTabSnapshot.projectAttachment, surfaceProjectAttachment],
  )
  const surfaceGit = snapshot?.surface?.git
  const recentProjects = newtabGlobalSnapshot.recentProjects
  const archivedProjects = newtabGlobalSnapshot.archivedProjects
  const hasAttachedProject = hasProjectAttachment(projectAttachment)
  const projectAttachmentPath = projectAttachment.projectPath === NEWTAB_ATTACHED_PROJECT_PLACEHOLDER_PATH
    ? null
    : projectAttachment.projectPath
  const attachedRecentProject = React.useMemo(
    () => recentProjects.find((project) => project.path === projectAttachmentPath) ?? null,
    [projectAttachmentPath, recentProjects],
  )
  const composerProjectPath = projectAttachmentPath ?? context?.identity.projectPath ?? null
  const matchesCreationProject = Boolean(chatCreationSeed?.project && (
    projectAttachment.projectPath === NEWTAB_ATTACHED_PROJECT_PLACEHOLDER_PATH
    || (composerProjectPath && chatCreationScopeKey(composerProjectPath) === chatCreationSeed.project.scopeKey)
  ))
  const worktreeStatus = resolveSurfaceWorktreeStatus(
    projectAttachment.worktreeStatus,
    attachedRecentProject?.worktreeStatus,
    projectAttachment.worktreeRetrying,
  )
  const worktreeError = projectAttachment.worktreeError?.trim() || null
  const isWorktreeCreating = projectAttachment.workspaceKind === 'worktree' && worktreeStatus === 'creating'
  const isWorktreeFailed = projectAttachment.workspaceKind === 'worktree' && worktreeStatus === 'failed'
  const isWorktreeUnavailable = isWorktreeCreating || isWorktreeFailed
  // The attachment placeholder is presentation only. Starting a workflow for
  // it accepts the bridge's initial empty-path reset as a resolved Git result.
  const branchWorkflowProjectPath = isWorktreeUnavailable
    ? null
    : composerProjectPath
  const {
    branchOptions,
    branchNames,
    pendingBranchName,
    branchError,
    createBranchOpen,
    newBranchName,
    blockedCheckout,
    isCommitModalOpen,
    isCommitting,
    commitError,
    hasResolvedBranchStatus,
    currentBranch,
    isSwitchingBranch,
    isCreatingBranch,
    setNewBranchName,
    handleProjectBranchesUpdated,
    resetProjectBranches,
    refreshBranches,
    selectBranch,
    openCreateBranch,
    closeCreateBranch,
    submitCreateBranch,
    openCommitFlow,
    closeBlockedCheckout,
    commitAndSwitchBranch,
  } = useProjectBranchWorkflow({
    projectPath: branchWorkflowProjectPath,
    post,
    isBranchMenuOpen: activeMenu === 'branch',
    closeMenu,
    surface: 'chat',
  })
  projectBranchesUpdatedRef.current = handleProjectBranchesUpdated

  React.useEffect(() => {
    if (state?.exists !== false) {
      setShowMissingChat(false)
      return undefined
    }

    const id = window.setTimeout(() => setShowMissingChat(true), 350)
    return () => window.clearTimeout(id)
  }, [state?.exists])

  // Host-resolved seed (last-used selection when valid, else catalog default),
  // pushed on the global snapshot so both start surfaces agree.
  const defaultRuntime = newtabGlobalSnapshot.defaultRuntimeSelection
  const [firstSubmitRuntime, setFirstSubmitRuntime] = useFirstSubmitRuntime(
    snapshot?.route.chatId ?? null, snapshot?.runtime,
  )
  const [startRuntimeOverride, setStartRuntimeOverride] =
    React.useState<BrowserShellRuntimeSelection | null>(() =>
      chatCreationSeed?.runtimeInherited && BOOTSTRAP_PRESENTATION_SEED
        ? BOOTSTRAP_PRESENTATION_SEED.runtime.selection : null)
  const [conversationRuntimeOverride, setConversationRuntimeOverride] =
    React.useState<{ chatId: string; runtime: BrowserShellRuntimeSelection } | null>(null)
  React.useEffect(() => {
    setConversationRuntimeOverride((current) => {
      if (!current || current.chatId === resolvedChatId) return current
      return null
    })
  }, [resolvedChatId])
  const localRuntimeOverride = conversationRuntimeOverride?.chatId === resolvedChatId
    ? conversationRuntimeOverride.runtime
    // The first snapshot can still carry the default model. Keep this surface's
    // selection until the host acknowledges it, including across first-submit
    // route adoption. Genuine conversation switches clear it above.
    : startRuntimeOverride
  // Until the host answers, an existing chat keeps the runtime it last
  // presented instead of flashing the shared new-chat default.
  const rememberedChatRuntime = BOOT_CHAT_RUNTIME && BOOT_CHAT_RUNTIME.chatId === (resolvedChatId ?? null)
    ? BOOT_CHAT_RUNTIME.runtime.selection : null
  const runtime = React.useMemo(() => {
    if (firstSubmitRuntime) return firstSubmitRuntime
    const snapshotRuntime = snapshot?.runtime
    if (!snapshotRuntime) return localRuntimeOverride ?? rememberedChatRuntime ?? defaultRuntime
    if (!localRuntimeOverride) return snapshotRuntime
    const snapshotRevision = snapshotRuntime.revision ?? -1
    const overrideRevision = localRuntimeOverride.revision ?? -1
    return overrideRevision > snapshotRevision ? localRuntimeOverride : snapshotRuntime
  }, [defaultRuntime, firstSubmitRuntime, localRuntimeOverride, rememberedChatRuntime, snapshot?.runtime])
  // What an existing chat shows before its host snapshot (the remembered
  // runtime, or the shared default) is presentation only. It can differ from
  // the conversation's current choice, and a send carrying it would be
  // accepted by the host and saved over that choice. So an existing chat sends
  // only once its own snapshot has arrived, even if the shared defaults landed
  // first. A choice the user made on this page is theirs to send.
  const sendsOwnChoice = Boolean(firstSubmitRuntime || localRuntimeOverride)
  const presentingRememberedRuntime = !snapshot?.runtime && !sendsOwnChoice && rememberedChatRuntime !== null
  const awaitingChatSnapshot = Boolean(resolvedChatId) && !snapshot && !sendsOwnChoice
  const runtimeSelectionAuthoritative = Boolean(snapshot?.runtime)
    || (runtimeDefaultsAuthoritative && !presentingRememberedRuntime && !awaitingChatSnapshot)
  React.useEffect(() => {
    debugHarnessSelection('internal-chat:runtime-presented', {
      chatId: resolvedChatId, provider: runtime.provider, model: runtime.model,
      intelligenceLevel: runtime.intelligenceLevel, speed: runtime.speed,
      inherited: chatCreationSeed?.runtimeInherited === true,
    })
  }, [resolvedChatId, runtime.provider, runtime.model, runtime.intelligenceLevel, runtime.speed])
  const stageNextTabRuntimeDefaults = React.useCallback((
    patch: Partial<BrowserShellRuntimeSelection>,
  ) => {
    if (!BOOTSTRAP_PRESENTATION_SEED) return
    const presentationSeed = newtabPresentationSeedWithRuntimePatch(
      BOOTSTRAP_PRESENTATION_SEED,
      { ...runtime, ...patch },
    )
    stageNewtabPresentationSeed(getPresentationSeedStorage(), presentationSeed)
  }, [runtime])
  React.useEffect(() => {
    if (!runtimeDefaultsAuthoritative) return
    const storage = getPresentationSeedStorage()
    const stagedSeed = readStagedNewtabPresentationSeed(storage, {
      profileId: BOOTSTRAP_PRESENTATION_SEED?.profile.id,
    })
    if (!stagedSeed) return
    if (!runtimeSelectionValuesEqual(stagedSeed.runtime.selection, defaultRuntime)) return
    clearStagedNewtabPresentationSeed(storage, stagedSeed.generation)
  }, [defaultRuntime, runtimeDefaultsAuthoritative])
  React.useEffect(() => {
    const snapshotRuntime = snapshot?.runtime
    if (!snapshotRuntime) return
    setStartRuntimeOverride((current) => {
      if (!current) return current
      const currentRevision = current.revision ?? -1
      const snapshotRevision = snapshotRuntime.revision ?? -1
      if (snapshotRevision < currentRevision) return current
      if (!runtimeSelectionValuesEqual(snapshotRuntime, current)) return current
      return null
    })
    setConversationRuntimeOverride((current) => {
      if (!current || current.chatId !== resolvedChatId) return current
      const currentRevision = current.runtime.revision ?? -1
      const snapshotRevision = snapshotRuntime.revision ?? -1
      if (snapshotRevision < currentRevision) return current
      if (!runtimeSelectionValuesEqual(snapshotRuntime, current.runtime)) return current
      return null
    })
  }, [resolvedChatId, snapshot?.runtime])

  React.useEffect(() => {
    if (!chatCreationSeed?.runtimeInherited || !snapshot?.runtime || !BOOTSTRAP_PRESENTATION_SEED) return
    const expected = BOOTSTRAP_PRESENTATION_SEED.runtime.selection
    const actual = snapshot.runtime
    recordChatCreationSeedCheck('runtime', expected.provider === actual.provider && expected.model === actual.model
      && expected.intelligenceLevel === actual.intelligenceLevel && expected.speed === actual.speed)
  }, [snapshot?.runtime])

  const applyOptimisticRuntimePatch = React.useCallback((
    patch: Partial<BrowserShellRuntimeSelection>,
    source: string,
  ) => {
    if (chatCreationSeed?.runtimeInherited) recordChatCreationSeedCheck('runtime', null)
    setFirstSubmitRuntime(null)
    const base = runtime
    const revision = (base.revision ?? 0) + 1
    const nextRuntime = resolveBrowserShellRuntimeSelection({
      patch: {
        ...base,
        ...patch,
        revision,
      },
    })
    debugHarnessSelection('internal-chat:optimistic-runtime-selected', {
      source,
      chatId: resolvedChatId,
      previousProvider: base.provider,
      previousModel: base.model,
      previousRevision: base.revision ?? null,
      nextProvider: nextRuntime.provider,
      nextModel: nextRuntime.model,
      nextRevision: nextRuntime.revision ?? null,
      credentialSource: nextRuntime.credentialSource ?? null,
      chatMode: nextRuntime.chatMode ?? 'agent',
    })
    if (resolvedChatId) {
      setConversationRuntimeOverride({ chatId: resolvedChatId, runtime: nextRuntime })
      return
    }
    setStartRuntimeOverride(nextRuntime)
    postChatCommand({
      type: 'select-start-runtime',
      runtime: nextRuntime,
      ...(source === 'model' || source === 'intelligence' || source === 'speed' ? { userPick: true } : {}),
    })
  }, [postChatCommand, resolvedChatId, runtime, setFirstSubmitRuntime])

  const capabilities = context?.capabilities ?? capabilitiesForRuntimeProvider(runtime.provider)
  const confirmedMessages = snapshot?.session?.messages ?? EMPTY_CHAT_MESSAGES
  // Host-owned queue: a host that projects composer.queuedMessages owns
  // queueing end-to-end (one store + one drain for every surface, which keeps
  // draining while this tab is backgrounded). The page renders chips from the
  // projection and posts queue commands. Absence means an older host — the
  // legacy page-local queue below stays active as a fallback.
  const hostQueuedMessages = snapshot?.composer?.queuedMessages
  const hostOwnsQueue = Array.isArray(hostQueuedMessages)
  const persistedComposerImageAttachments = React.useMemo(
    () => stripTransientAttachmentData(attachments.attachments.map((attachment) => attachment.metadata)),
    [attachments.attachments],
  )

  React.useEffect(() => {
    if (!resolvedChatId) return
    if (skipNextPageStatePersistRef.current) {
      skipNextPageStatePersistRef.current = false
      return
    }
    saveChatPageState(resolvedChatId, {
      composer: {
        draft,
        queuedMessages,
        imageAttachments: persistedComposerImageAttachments,
        quoteAttachments,
        dismissedPageContextId: dismissedPageContextId ?? undefined,
      },
      ui: {
        terminalOpen: isTerminalOpen,
        terminalHeightPx,
        dismissedErrorMessage,
      },
    }, surfaceId)
  }, [
    dismissedErrorMessage,
    dismissedPageContextId,
    draft,
    isTerminalOpen,
    persistedComposerImageAttachments,
    quoteAttachments,
    queuedMessages,
    resolvedChatId,
    surfaceId,
    terminalHeightPx,
  ])

  const confirmedClientMessageIds = React.useMemo(
    () => getConfirmedUserMessageIds(confirmedMessages),
    [confirmedMessages],
  )

  React.useEffect(() => {
    if (!resolvedChatId) return
    const tabId = snapshot?.conversation?.browserTabId
    if (typeof tabId === 'number') {
      firstChatSubmit.reconcile(confirmedClientMessageIds, resolvedChatId, tabId)
    }
    chatCommandResultWaiter.reconcile(confirmedClientMessageIds, resolvedChatId)
  }, [confirmedClientMessageIds, resolvedChatId, snapshot?.conversation?.browserTabId,
    firstChatSubmit, chatCommandResultWaiter])

  React.useEffect(() => {
    setPendingUserMessages((current) =>
      current.filter((message) => !isPendingUserMessageConfirmed(message, confirmedClientMessageIds)),
    )
  }, [confirmedClientMessageIds])

  // The surface owns its own reducer and subscribes directly to the raw turn
  // event stream (relayed by the host, fanned out by main). Current pages
  // advertise that capability in every ready command, so the host never sends
  // the deprecated agentRuns fallback to this bundle.
  const surfaceTurns = useSurfaceChatTurns(
    resolvedChatId,
    snapshot?.session?.activeTurnId ?? null,
    snapshot?.context?.identity.sessionId ?? null,
    snapshot?.session?.activeTurnIndex ?? null,
  )
  const liveAgentRuns = surfaceTurns.agentRuns
  const isStreaming = isStartingChat || surfaceTurns.isStreaming || snapshot?.session?.isStreaming === true
  React.useEffect(() => {
    if (!isStreaming) return
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [isStreaming])
  React.useEffect(() => {
    // An accepted first message can precede the surface's live subscription.
    // Idle snapshots in that interval must not turn off the busy indicator.
    if (surfaceTurns.isStreaming || surfaceTurns.end || snapshot?.session?.lastTurnEnd
      || snapshot?.session?.errorMessage) firstChatSubmit.finishStarting()
  }, [firstChatSubmit, surfaceTurns.isStreaming, surfaceTurns.end,
    snapshot?.session?.lastTurnEnd, snapshot?.session?.errorMessage])
  const historicalMessageAgentRuns = React.useMemo(
    () => buildHistoricalMessageAgentRuns(confirmedMessages, isStreaming),
    [confirmedMessages, isStreaming],
  )
  const pendingViewportProjectionTurnIndexesSignature = React.useMemo(() => {
    const projectedRootTurnIndexes = new Set<number>()
    for (const run of liveAgentRuns) {
      if (run.origin !== 'agent') projectedRootTurnIndexes.add(run.turnIndex)
    }
    const unavailableTurnIndexes = new Set(
      surfaceTurns.viewportProjectionUnavailableTurnIndexes ?? [],
    )

    // Keep every historical-only row in the same bounded loading
    // presentation until its rich projection is ready. Restricting the mask
    // to the *current* viewport made rows oscillate between a short loading
    // state and an obsolete multi-thousand-pixel durable fallback as measured
    // heights moved the virtual range. That feedback loop could both exceed
    // React's update-depth limit and teleport the reader. Recent/raw-hydrated
    // rows already have a root run and unavailable projections deliberately
    // fall back to their durable final text.
    const pendingTurnIndexes: number[] = []
    for (const run of historicalMessageAgentRuns) {
      if (
        !projectedRootTurnIndexes.has(run.turnIndex)
        && !unavailableTurnIndexes.has(run.turnIndex)
      ) {
        pendingTurnIndexes.push(run.turnIndex)
      }
    }
    return pendingTurnIndexes.join(',')
  }, [
    historicalMessageAgentRuns,
    liveAgentRuns,
    surfaceTurns.viewportProjectionUnavailableTurnIndexes,
  ])
  const pendingViewportProjectionTurnIndexes = React.useMemo(
    () => new Set(
      pendingViewportProjectionTurnIndexesSignature
        ? pendingViewportProjectionTurnIndexesSignature.split(',').map(Number)
        : [],
    ),
    [pendingViewportProjectionTurnIndexesSignature],
  )
  const visibleHistoricalMessageAgentRuns = React.useMemo(
    () => maskPendingHistoricalAgentRuns(
      historicalMessageAgentRuns,
      pendingViewportProjectionTurnIndexes,
      surfaceTurns.viewportRenderManifestsByTurnIndex,
      confirmedMessages,
      surfaceTurns.viewportLayoutPlansByTurnIndex,
    ),
    [
      confirmedMessages,
      historicalMessageAgentRuns,
      pendingViewportProjectionTurnIndexes,
      surfaceTurns.viewportRenderManifestsByTurnIndex,
      surfaceTurns.viewportLayoutPlansByTurnIndex,
    ],
  )
  // Drop runs a streaming resubmit has already superseded before the surface
  // reducer prunes them, so the failed run never flashes as "Working for 1s"
  // for the one frame between isStreaming flipping true and the prune effect.
  const surfaceAgentRuns = filterReplacedAgentRuns(
    mergeHistoricalAndLiveAgentRuns(visibleHistoricalMessageAgentRuns, liveAgentRuns),
    {
      isStreaming,
      activeTurnIndex: snapshot?.session?.activeTurnIndex,
      activeTurnId: snapshot?.session?.activeTurnId,
    },
  )

  // User-message entries align to the authoritative run turns: each entry's
  // turnIndex/turnId comes from the runs (which carry the host turnId), not from
  // a non-steer message counter that desynced under steering.
  const userMessageEntryRecordsRef = React.useRef<readonly UserMessageEntryRecord[]>([])
  const userMessageEntryRecords = React.useMemo(
    () => buildUserMessageEntryRecords(
      confirmedMessages,
      userMessageEntryRecordsRef.current,
      surfaceAgentRuns,
    ),
    [confirmedMessages, surfaceAgentRuns],
  )
  React.useLayoutEffect(() => {
    userMessageEntryRecordsRef.current = userMessageEntryRecords
  }, [userMessageEntryRecords])
  const userMessageEntries = React.useMemo(() => {
    const entries = userMessageEntryRecords.map((record) => record.entry)
    const pendingEntries = pendingUserMessages
      .filter((message) => !isPendingUserMessageConfirmed(message, confirmedClientMessageIds))
      .map((message, index) => pendingMessageToEntry(
        message,
        index,
        confirmedMessages.length,
        entries.length,
      ))
    return [...entries, ...pendingEntries]
  }, [confirmedClientMessageIds, confirmedMessages.length, pendingUserMessages, userMessageEntryRecords])
  React.useLayoutEffect(() => {
    const sourceTop = firstMessageSourceTopRef.current
    if (sourceTop === null) return
    const frame = document.querySelector<HTMLElement>(
      '.internal-chat-surface [data-first-user-message-entrance]',
    )
    if (!frame) return
    positionFirstMessageEntrance(frame, sourceTop)
    firstMessageSourceTopRef.current = null
  }, [userMessageEntries])
  const promptHistoryEntries = React.useMemo(
    () => buildChatInputPromptHistoryEntries(userMessageEntries),
    [userMessageEntries],
  )
  const transcriptTurnIndexesSignature = React.useMemo(() => {
    const turnIndexes = new Set<number>()
    for (const entry of userMessageEntries) {
      if (Number.isFinite(entry.turnIndex)) turnIndexes.add(entry.turnIndex)
    }
    return [...turnIndexes].join(',')
  }, [userMessageEntries])
  const transcriptTurnIndexes = React.useMemo(
    () => transcriptTurnIndexesSignature
      ? transcriptTurnIndexesSignature.split(',').map(Number)
      : [],
    [transcriptTurnIndexesSignature],
  )

  // These memos read the module-level catalog registry, which the async
  // newtab snapshot mutates after first render — the version dep is what
  // recomputes them when host catalogs (e.g. the fetched Cursor account
  // model list) arrive without runtime.model/provider changing.
  const runtimeCatalogsVersion = useRuntimeProviderCatalogsVersion()
  const modelOptions = React.useMemo(
    () => modelsForRuntimeModel(runtime.model),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runtime.model, runtimeCatalogsVersion],
  )
  const modelGroups = React.useMemo(
    () => modelGroupsForRuntimeModel(runtime.model, runtime.provider),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runtime.model, runtime.provider, runtimeCatalogsVersion],
  )
  const intelligenceOptions = React.useMemo(
    () => intelligenceOptionsForRuntimeModel(runtime.model),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runtime.model, runtimeCatalogsVersion],
  )
  const speedOptions = React.useMemo(
    () => speedOptionsForRuntimeModel(runtime.model),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runtime.model, runtimeCatalogsVersion],
  )
  const showIntelligence = shouldShowIntelligenceControlForRuntimeModel(runtime.model)
  const showSpeed = speedOptions.some((option) => option.id === 'fast')
  const hasHostRuntime = Boolean(snapshot?.runtime)
  React.useEffect(() => {
    // Only a host-confirmed chat is remembered: before the first snapshot the
    // presented runtime may still be the default this memory exists to replace.
    if (!resolvedChatId || !hasHostRuntime) return
    const presentation = presentationRuntimeForSelection(runtime)
    // No label yet means this provider's catalog has not arrived. The catalog
    // version reruns this once it has, so a raw model id is never remembered.
    if (presentation.modelLabel === runtime.model) return
    rememberChatRuntimePresentation(getPresentationSeedStorage(), resolvedChatId, presentation)
  }, [hasHostRuntime, resolvedChatId, runtime, runtimeCatalogsVersion])
  // Runtime identity is trustworthy when it comes from the conversation
  // itself or an explicit user pick. A fresh start surface is only showing
  // `defaultRuntime`, which holds hardcoded fallbacks until a real settings
  // source lands — and even then the first payload's catalogs can be
  // incomplete (harness extensions still registering), which renders chips
  // with failed label lookups for a commit. So on the defaults path the
  // identity controls (model/effort/speed/permissions) render only once the
  // declared defaults have landed AND the resolved model is present in the
  // current catalog options; the first paint never shows a default the user
  // didn't declare (the effort-flash bug) nor an empty/degenerate chip.
  const pickerModelId = modelPickerIdForRuntimeModel(runtime.model)
  const runtimeIdentityReady = Boolean(snapshot?.runtime)
    || Boolean(localRuntimeOverride)
    // A restored chat's remembered runtime is the conversation's own identity.
    || Boolean(rememberedChatRuntime)
    || (runtimeDefaultsReady && modelOptions.some((option) => option.id === pickerModelId))
  const modelChangeEvents = React.useMemo(
    () => buildModelChangeEvents(userMessageEntries),
    [userMessageEntries],
  )
  const canSteerActiveTurn = isStreaming && canSteerActiveAgentRuns(surfaceAgentRuns, snapshot?.session?.activeTurnId ?? null)
  const pendingPermissionSurface = React.useMemo(
    () => isInternalChatPageVisible
      ? buildPendingPermissionSurface(surfaceAgentRuns)
      : {
          pendingPermissionItem: null,
          transcriptAgentRuns: surfaceAgentRuns,
        },
    [isInternalChatPageVisible, surfaceAgentRuns],
  )
  const pendingQuestionPermissionId =
    pendingPermissionSurface.pendingPermissionItem?.permissionRequest?.kind === 'question'
      ? pendingPermissionSurface.pendingPermissionItem.permissionRequest.permissionId
      : null
  React.useEffect(() => {
    if (!pendingQuestionPermissionId || hostVisibilityState?.active !== true) return
    post('chat:command', {
      type: 'focus-chat-action',
      browserTabId: hostVisibilityState.browserTabId,
      actionKind: 'question',
      actionId: pendingQuestionPermissionId,
    } satisfies ChatPageCommand)
  }, [hostVisibilityState?.active, hostVisibilityState?.browserTabId, pendingQuestionPermissionId, post])
  const sendAsyncQuestionAnswer = React.useCallback(async (text: string, expectedTurnId: string) => {
    if (!resolvedChatId) throw new Error('No conversation is available.')
    const clientMessageId = createClientMessageId()
    const result = chatCommandResultWaiter.wait(clientMessageId, {
      operation: 'question-answer', conversationId: resolvedChatId, turnId: expectedTurnId,
    })
    try {
      postChatCommand({ type: 'steer', chatId: resolvedChatId, clientMessageId, text, preserveDraft: true, expectedTurnId })
    } catch (error) {
      chatCommandResultWaiter.settle({ clientMessageId, ok: false,
        error: error instanceof Error ? error.message : String(error) })
    }
    const response = await result
    if (!response.ok) throw new Error(response.error ?? 'Your answer could not be delivered.')
  }, [chatCommandResultWaiter, postChatCommand, resolvedChatId])
  const asyncQuestion = useAsyncQuestionFlow({
    conversationId: resolvedChatId ?? '',
    isStreaming,
    agentRuns: surfaceAgentRuns,
    activeTurnId: snapshot?.session?.activeTurnId ?? null,
    onSend: sendAsyncQuestionAnswer,
  })
  const transcriptAgentRuns = pendingPermissionSurface.transcriptAgentRuns
  // Hand the transcript the real streaming state even while the native tab is
  // hidden. Forcing `false` for a hidden tab turned the live turn's Working
  // block into a collapsed "Worked" disclosure (re-parenting the in-progress
  // final text out of it) and back again on tab return, so the drawer
  // re-animated open and rows re-entered every time the user switched back.
  // Hidden pages already stop their rAF loops (auto-scroll, text drain), so no
  // background work is saved by lying about the stream state.
  const transcriptIsStreaming = isStreaming
  const activePlanTurn = isStreaming && (!pendingPermissionSurface.pendingPermissionItem || pendingPermissionSurface.pendingPermissionItem.permissionRequest?.kind === 'question')
    ? {
        turnId: snapshot?.session?.activeTurnId ?? null,
        turnIndex: snapshot?.session?.activeTurnIndex ?? null,
      }
    : null
  const planProgressState = React.useMemo(
    () => derivePlanProgressState(
      transcriptAgentRuns,
      activePlanTurn?.turnIndex ?? null,
      activePlanTurn?.turnId ?? null,
      surfaceTurns.planProgress,
    ),
    [activePlanTurn?.turnId, activePlanTurn?.turnIndex, surfaceTurns.planProgress, transcriptAgentRuns],
  )
  const visibleTranscriptAgentRuns = planProgressState.transcriptAgentRuns
  const ensureRichSurfaceTurns = surfaceTurns.ensureRichTurns
  const preloadSurfaceTurnLayoutPlans = surfaceTurns.preloadLayoutPlans
  const lastPreloadedLayoutWidthRef = React.useRef<number | null>(null)
  const lastLayoutPlanPreloadRef = React.useRef<{
    turnIndexes: readonly number[]
    layoutWidth: number
    includeAgentRunActions: boolean
  } | null>(null)
  const pendingLayoutPlanPreloadRef = React.useRef<ChatVirtualTurnRangeIntent | null>(null)
  const layoutPlanPreloadTimerRef = React.useRef<number | null>(null)
  React.useEffect(() => () => {
    if (layoutPlanPreloadTimerRef.current !== null) {
      window.clearTimeout(layoutPlanPreloadTimerRef.current)
    }
  }, [])
  const preloadTranscriptLayoutPlans = React.useCallback((intent: ChatVirtualTurnRangeIntent) => {
    const run = (nextIntent: ChatVirtualTurnRangeIntent) => {
      const previous = lastLayoutPlanPreloadRef.current
      if (
        previous?.turnIndexes === transcriptTurnIndexes
        && previous.layoutWidth === nextIntent.layoutWidth
        && previous.includeAgentRunActions === nextIntent.includeAgentRunActions
      ) return
      lastPreloadedLayoutWidthRef.current = nextIntent.layoutWidth
      lastLayoutPlanPreloadRef.current = {
        turnIndexes: transcriptTurnIndexes,
        layoutWidth: nextIntent.layoutWidth,
        includeAgentRunActions: nextIntent.includeAgentRunActions,
      }
      void preloadSurfaceTurnLayoutPlans(prioritizeLayoutPlanTurnIndexes(
        transcriptTurnIndexes,
        nextIntent.prefetchTurnIndexes,
        nextIntent.direction,
      ), {
        layoutWidth: nextIntent.layoutWidth,
        includeAgentRunActions: nextIntent.includeAgentRunActions,
      })
    }
    const previousWidth = lastPreloadedLayoutWidthRef.current
    if (previousWidth === null || previousWidth === intent.layoutWidth) {
      pendingLayoutPlanPreloadRef.current = null
      if (layoutPlanPreloadTimerRef.current !== null) {
        window.clearTimeout(layoutPlanPreloadTimerRef.current)
        layoutPlanPreloadTimerRef.current = null
      }
      run(intent)
      return
    }
    pendingLayoutPlanPreloadRef.current = intent
    if (layoutPlanPreloadTimerRef.current !== null) {
      window.clearTimeout(layoutPlanPreloadTimerRef.current)
    }
    layoutPlanPreloadTimerRef.current = window.setTimeout(() => {
      layoutPlanPreloadTimerRef.current = null
      const pending = pendingLayoutPlanPreloadRef.current
      pendingLayoutPlanPreloadRef.current = null
      if (pending) run(pending)
    }, 120)
  }, [preloadSurfaceTurnLayoutPlans, transcriptTurnIndexes])
  React.useEffect(() => {
    if (canPreloadFullTranscript || layoutPlanPreloadTimerRef.current === null) return
    window.clearTimeout(layoutPlanPreloadTimerRef.current)
    layoutPlanPreloadTimerRef.current = null
    pendingLayoutPlanPreloadRef.current = null
  }, [canPreloadFullTranscript])
  const handleVirtualizedTurnIndexesChange = React.useCallback((intent: ChatVirtualTurnRangeIntent) => {
    void ensureRichSurfaceTurns(intent.prefetchTurnIndexes, {
      visibleTurnIndexes: intent.visibleTurnIndexes,
      // Projection can proceed in main while the compositor scrolls, but
      // mounting markdown/tool/editor subtrees is delayed until the gesture
      // settles. The runtime then publishes one prepared turn per frame.
      deferPublication: intent.isScrolling,
      incrementalPublication: true,
      layoutWidth: intent.layoutWidth,
      includeAgentRunActions: intent.includeAgentRunActions,
    })
    if (canPreloadFullTranscript) {
      preloadTranscriptLayoutPlans(intent)
    }
  }, [canPreloadFullTranscript, ensureRichSurfaceTurns, preloadTranscriptLayoutPlans])
  // Keep the same bounded virtual DOM mounted while the native tab is hidden.
  // Replacing every visible agent body with a placeholder saved little beyond
  // row virtualization, but guaranteed a blank/skeleton frame on tab return.
  // Hidden tabs stop requesting new rich projections; their existing viewport
  // rows remain intact and all offscreen rows remain unmounted.
  const transcriptVirtualization = React.useMemo(() => ({
    ...(isInternalChatPageVisible
      ? { onVisibleTurnIndexesChange: handleVirtualizedTurnIndexesChange }
      : {}),
  }), [handleVirtualizedTurnIndexesChange, isInternalChatPageVisible])
  const citationSources = useConversationSources(snapshot?.conversation?.id ?? resolvedChatId)
  const messageAttachmentPreviewUrls = useBrowserShellMessageAttachmentPreviews(confirmedMessages)
  const providerConnectionStatus = React.useMemo(
    () => buildProviderConnectionStatus(newtabGlobalSnapshot.agentAuthStatuses ?? null),
    [newtabGlobalSnapshot.agentAuthStatuses],
  )
  const gatedModelGroups = React.useMemo(
    () => modelGroupsWithProviderConnectionStatus(modelGroups, providerConnectionStatus),
    [modelGroups, providerConnectionStatus],
  )
  const gatedModelOptions = React.useMemo(
    () => modelOptionsWithProviderConnectionStatus(modelOptions, runtime.provider, providerConnectionStatus),
    [modelOptions, providerConnectionStatus, runtime.provider],
  )
  React.useEffect(() => {
    setRecoveryRetryError(null)
  }, [resolvedChatId, snapshot?.session?.errorMessage])
  const visibleError = React.useMemo(() => {
    const errorMessage = startSubmitError
      ?? (recoveryRetryError?.chatId === resolvedChatId ? recoveryRetryError.message : null)
      ?? snapshot?.session?.errorMessage?.trim()
    if (!errorMessage || dismissedErrorMessage === errorMessage) return null
    return new Error(errorMessage)
  }, [dismissedErrorMessage, recoveryRetryError, resolvedChatId, snapshot?.session?.errorMessage, startSubmitError])
  // While an existing conversation is still resolving — we have a chat id (from
  // the URL) but the host snapshot hasn't arrived yet — don't flash the new-chat
  // hero; it would briefly replace the chat on every reload. A chat with no id
  // yet is a genuine new chat and should show the start surface immediately.
  const isFreshPageChat = pageContextBootstrap.fresh && pageContextBootstrap.seed?.chatId === resolvedChatId
  const isResolvingExistingChat = snapshot === null && Boolean(resolvedChatId) && !isFreshPageChat
  const isStartSurface = (
    !isResolvingExistingChat
    && state?.exists !== false
    && userMessageEntries.length === 0
    && transcriptAgentRuns.length === 0
    && !isStreaming
    && !visibleError
    && !pendingPermissionSurface.pendingPermissionItem
  )
  const shouldUpdateSharedRuntimeDefaults = shouldPersistChatRuntimeDefault(
    resolvedChatId,
    isStartSurface,
  )
  // Project controls belong to the empty state, not the conversation composer.
  const shouldUseStartComposerController = isStartSurface
  const shouldRenderStartComposerControls = isStartSurface && !isStartSubmitPending
  const projectAttachmentWorkspace = React.useMemo(
    () => workspaceMetadataWithFallback(projectAttachment, workspaceMetadataWithFallback(
      attachedRecentProject, matchesCreationProject ? chatCreationSeed?.project : null,
    )),
    [attachedRecentProject, projectAttachment, matchesCreationProject],
  )
  const composerProjectLabel = projectAttachment.projectLabel
    ?? context?.identity.projectLabel
    ?? (composerProjectPath ? getProjectLabel(composerProjectPath) : null)
  const projectPath = composerProjectPath
  const projectLabel = composerProjectLabel ?? (projectPath ? undefined : 'Home')
  const conversationId = snapshot?.conversation?.id ?? resolvedChatId
  const backgroundTasks = useChatBackgroundTasks(
    conversationId,
    radiusCoreBackgroundTasksRegistry,
  )
  const scopeId = snapshot?.conversation?.scopeId ?? context?.identity.scopeId ?? conversationId ?? 'new-chat'
  const browserTabId = snapshot?.conversation?.browserTabId
    ?? context?.identity.browserTabId
    ?? newtabTabSnapshot.browserTabId
  const newtabTerminalId = typeof browserTabId === 'number'
    ? `newtab-terminal-tab-${browserTabId}`
    : fallbackNewtabTerminalId
  const terminalConversationId = conversationId ?? newtabTerminalId
  const terminalScopeId = conversationId ? scopeId : newtabTerminalId
  const canRenderTerminalDock = Boolean(terminalConversationId)
  const shouldReserveTerminalDockSpace = canRenderTerminalDock && isTerminalOpen && !isStartSurface
  const projectTriggerLabel = composerProjectLabel ?? PROJECT_TRIGGER_LABEL_FALLBACK
  // Git and attachment snapshots arrive independently. A ready Git snapshot
  // cannot retire the creation seed until it belongs to this destination.
  const hasResolvedSurfaceBranch = surfaceGit?.status === 'ready' && (
    composerProjectPath ? surfaceGit.projectPath === composerProjectPath
      : Boolean(matchesCreationProject && surfaceGit.projectPath
        && chatCreationScopeKey(surfaceGit.projectPath) === chatCreationSeed?.project?.scopeKey)
  )
  const composerBranchName = hasResolvedBranchStatus
    ? currentBranch
    : hasResolvedSurfaceBranch
      ? surfaceGit.currentBranch
      : null
  const branchTriggerLabel = pendingBranchName
    ? `Switching to ${pendingBranchName}…`
    : isWorktreeCreating
      ? 'Loading'
      : isWorktreeFailed
        ? 'Branch unavailable'
        : branchError
          ? 'Branch unavailable'
          : composerBranchName ?? (!hasResolvedBranchStatus && !hasResolvedSurfaceBranch && matchesCreationProject
            ? creationBranchLabel(chatCreationSeed) : null) ?? BRANCH_TRIGGER_LABEL_FALLBACK
  React.useEffect(() => {
    if (!chatCreationSeed || newtabTabSnapshot.browserTabId === null
      || projectAttachment.projectPath === NEWTAB_ATTACHED_PROJECT_PLACEHOLDER_PATH) return
    recordChatCreationSeedCheck('scope', chatCreationSeed.project
      ? Boolean(composerProjectPath && chatCreationScopeKey(composerProjectPath) === chatCreationSeed.project.scopeKey)
      : !hasAttachedProject)
    if (hasResolvedBranchStatus || hasResolvedSurfaceBranch) {
      recordChatCreationSeedCheck('branch', chatCreationSeed.branch === null ? null
        : chatCreationSeed.branch === composerBranchName)
    }
  }, [newtabTabSnapshot.browserTabId, projectAttachment.projectPath, composerProjectPath,
    hasAttachedProject, hasResolvedBranchStatus, hasResolvedSurfaceBranch, composerBranchName])
  const isBranchControlLoading = isWorktreeCreating
  const isBranchControlDisabled = isWorktreeUnavailable || isSwitchingBranch
  const showBranchControl = hasAttachedProject
  const canOpenReviewDiff = Boolean(conversationId && projectPath)

  React.useEffect(() => {
    debugProjectGitBranchSync('chat-page:branch-label-state', {
      chatId: conversationId,
      projectPath,
      surfaceGitStatus: surfaceGit?.status ?? null,
      surfaceBranch: surfaceGit?.currentBranch ?? null,
      hasResolvedBranchStatus,
      workflowBranch: currentBranch,
      pendingBranchName,
      isSwitchingBranch,
      composerBranchName,
      branchTriggerLabel,
    })
  }, [
    branchTriggerLabel,
    composerBranchName,
    conversationId,
    currentBranch,
    hasResolvedBranchStatus,
    isSwitchingBranch,
    pendingBranchName,
    projectPath,
    surfaceGit?.currentBranch,
    surfaceGit?.status,
  ])

  React.useEffect(() => {
    const latestRun = transcriptAgentRuns[transcriptAgentRuns.length - 1]
    debugChatSend('review-diff:handler-state', {
      chatId: conversationId ?? null,
      projectPath,
      projectLabel: projectLabel ?? null,
      enabled: canOpenReviewDiff,
      disabledReason: canOpenReviewDiff
        ? null
        : !conversationId
          ? 'missing-conversation-id'
          : 'missing-project-path',
      isStreaming,
      transcriptAgentRunCount: transcriptAgentRuns.length,
      latestRunId: latestRun?.runId ?? null,
      latestTurnId: latestRun?.turnId ?? null,
      latestItemCount: latestRun?.items.length ?? 0,
    })
  }, [
    canOpenReviewDiff,
    conversationId,
    isStreaming,
    projectLabel,
    projectPath,
    transcriptAgentRuns,
  ])

  const handleReviewFileChanges = React.useCallback((context: ChatFileChangeSummaryActionContext) => {
    const turnId = context.turnId ?? context.run.turnId ?? null
    const files = reviewDiffFilesForCommand(context)
    debugChatSend('review-diff:click', {
      chatId: conversationId ?? null,
      projectPath,
      projectLabel: projectLabel ?? null,
      canOpenReviewDiff,
      disabledReason: canOpenReviewDiff
        ? null
        : !conversationId
          ? 'missing-conversation-id'
          : 'missing-project-path',
      runId: context.run.runId,
      turnId,
      selectedFilePath: context.selectedFilePath ?? null,
      fileCount: files.length,
      filePaths: files.map((file) => file.path).slice(0, 25),
      additions: context.additions,
      deletions: context.deletions,
    })
    if (!conversationId || !projectPath) return
    postChatCommand({
      type: 'open-review-diff',
      chatId: conversationId,
      projectPath,
      projectLabel: projectLabel ?? null,
      turnId,
      turnIndex: context.run.turnIndex,
      initialFilePath: context.selectedFilePath ?? null,
      files,
    })
  }, [
    canOpenReviewDiff,
    conversationId,
    postChatCommand,
    projectLabel,
    projectPath,
  ])

  const handleStopBackgroundTask = React.useCallback(async (task: { taskId: string }): Promise<BrowserShellChatBackgroundTaskStopResponse['status']> => {
    const chatApi = getRadiusCoreChatApi()
    if (!conversationId || !chatApi?.stopBackgroundTask) return 'unreachable'
    try {
      const response = await chatApi.stopBackgroundTask({ conversationId, taskId: task.taskId })
      return response?.status ?? 'unreachable'
    } catch {
      return 'unreachable'
    }
  }, [conversationId])
  const backgroundTaskEntries = React.useMemo<BackgroundTaskStripEntry[]>(
    () => backgroundTasks.map((task) => ({
      key: task.taskId,
      taskId: task.taskId,
      label: task.description,
      detail: task.lastActivity ?? task.kind,
      isSubagent: task.isSubagent,
    })),
    [backgroundTasks],
  )
  const handleAttachProject = React.useCallback(() => {
    sendChatSurfaceAttachProject(post)
    closeMenu()
  }, [closeMenu, post])

  const handleRemoveProject = React.useCallback(() => {
    setProjectAttachment({
      projectPath: null,
      projectLabel: null,
      workspaceKind: null,
      workspaceId: null,
      sourceProjectPath: null,
    })
    resetProjectBranches({ closeCreateBranch: true })
    sendChatSurfaceRemoveProject(post)
    closeMenu()
  }, [closeMenu, post, resetProjectBranches, setProjectAttachment])

  const handleSelectRecentProject = React.useCallback(
    (project: NewtabRecentProject) => {
      const workspaceOptions = toRecentProjectWorkspaceOptions(project)
      setProjectAttachment({
        projectPath: project.path,
        projectLabel: project.name,
        workspaceKind: workspaceOptions.kind ?? null,
        workspaceId: workspaceOptions.workspaceId ?? null,
        sourceProjectPath: workspaceOptions.sourceProjectPath ?? null,
      })
      sendChatSurfaceSelectRecentProject(post, {
        path: project.path,
        label: project.name,
        ...workspaceOptions,
      })
      closeMenu()
    },
    [closeMenu, post, setProjectAttachment],
  )

  const handleRequestArchiveRecentProject = React.useCallback(
    (project: NewtabRecentProject) => {
      closeMenu()
      setWorktreePendingArchive(project)
    },
    [closeMenu],
  )

  const handleConfirmArchiveRecentProject = React.useCallback(() => {
    if (!worktreePendingArchive) return
    sendChatSurfaceArchiveRecentProject(post, worktreePendingArchive.path)
    setWorktreePendingArchive(null)
  }, [post, worktreePendingArchive])

  const handleRestoreArchivedProject = React.useCallback(
    (project: NewtabArchivedProject) => {
      sendChatSurfaceRestoreArchivedProject(post, project.path)
    },
    [post],
  )

  const handleRequestDeleteArchivedProject = React.useCallback(
    (project: NewtabArchivedProject) => {
      closeMenu()
      setWorktreePendingDelete(project)
    },
    [closeMenu],
  )

  const handleConfirmDeleteArchivedProject = React.useCallback(() => {
    if (!worktreePendingDelete) return
    sendChatSurfaceDeleteArchivedProject(post, worktreePendingDelete.path)
    setWorktreePendingDelete(null)
  }, [post, worktreePendingDelete])

  const toggleBranchMenu = React.useCallback(() => {
    if (isSwitchingBranch) return
    refreshBranches()
    toggleMenu('branch')
  }, [isSwitchingBranch, refreshBranches, toggleMenu])

  const mentionTabs = React.useMemo<BrowserShellMentionTab[]>(() => {
    const activeTabId = context?.currentBrowserTab?.tabId
    return (context?.openBrowserTabs ?? []).map((tab, index) => ({
      tabId: tabIdToMentionNumber(tab.tabId, index + 1),
      title: tab.title?.trim() || tab.url || `Tab ${index + 1}`,
      url: tab.url || '',
      favicon: tab.favicon,
      active: tab.tabId === activeTabId,
    }))
  }, [context?.currentBrowserTab?.tabId, context?.openBrowserTabs])
  const mentionTabsRef = useLatestValue(mentionTabs)
  const mentionWorkspaceRoots = React.useMemo(() => {
    const path = composerProjectPath?.trim()
      || context?.identity.workspaceRootPath?.trim()
      || context?.identity.cwdPath?.trim()
    return path ? [{ path, label: projectAttachment.projectLabel ?? context?.identity.projectLabel }] : []
  }, [
    composerProjectPath,
    context?.identity.cwdPath,
    context?.identity.projectLabel,
    context?.identity.workspaceRootPath,
    projectAttachment.projectLabel,
  ])
  const mentionWorkspaceRootsRef = useLatestValue(mentionWorkspaceRoots)
  // Model-id-wins, matching the send path: the model prefix names the harness
  // this send will actually reach; runtime.provider can lag it.
  const runtimeProviderRef = useLatestValue(providerForRuntimeModel(runtime.model) ?? runtime.provider)
  const isStreamingRef = useLatestValue(isStreaming)
  // Assigned below once submitContent exists (the extensions memo only closes
  // over the ref); dispatches a provider slash command as its own turn.
  const runSlashCommandRef = React.useRef<(text: string) => void>(() => {})
  const handleMentionTabPreviewChange = React.useCallback((tabId: number | null) => {
    post('chat:command', { type: 'preview-tab', tabId })
  }, [post])
  const inputExtensions = React.useMemo(
    () => createBrowserShellChatInputExtensions({
      getMentionTabs: () => mentionTabsRef.current,
      getMentionWorkspaceRoots: () => mentionWorkspaceRootsRef.current,
      onMentionTabPreviewChange: handleMentionTabPreviewChange,
      slashCommandOptions: {
        getProvider: () => runtimeProviderRef.current,
        getIsStreaming: () => isStreamingRef.current,
        onRunSlashCommand: (text) => runSlashCommandRef.current(text),
      },
    }),
    [handleMentionTabPreviewChange, isStreamingRef, mentionTabsRef, mentionWorkspaceRootsRef, runtimeProviderRef],
  )

  const attachedPageContext = pageContextForChat(
    newtabTabSnapshot.chatPageContext ?? pageContextBootstrap.seed,
    resolvedChatId,
    dismissedPageContextId ?? (pageContextBootstrap.seed?.chatId === resolvedChatId
      ? pageContextBootstrap.dismissedPageContextId : null),
  )
  const dismissPageContext = React.useCallback((id: string) => {
    if (pageContextBootstrap.seed?.chatId === resolvedChatId) chatPageContextBootstrap.dismiss(id)
    setDismissedPageContextId(id)
  }, [pageContextBootstrap.seed?.chatId, resolvedChatId])
  const getMentionContexts = React.useCallback((): MentionContextDescriptor[] => {
    try {
      return withPageContextMention(extractMentionContextsFromJSON(editorRef.current?.getJSON()), attachedPageContext)
    } catch {
      return withPageContextMention([], attachedPageContext)
    }
  }, [attachedPageContext])

  // The seed is an unsent attachment owned by this surface. Consume it only
  // after its exact snapshot has been handed to send/queue, never on a blocked
  // submission or a provider command that deliberately excludes attachments.
  const consumePageContext = React.useCallback((mentions: readonly MentionContextDescriptor[]) => {
    if (attachedPageContext && mentions.some(mention => mention.kind === 'browser-tab' &&
      (mention.tabId ?? mention.id) === attachedPageContext.tabId)) {
      dismissPageContext(attachedPageContext.id)
    }
  }, [attachedPageContext, dismissPageContext])

  const restoreQueuedPageContext = React.useCallback((mentions: readonly MentionContextDescriptor[]) => {
    const seed = newtabTabSnapshot.chatPageContext ?? pageContextBootstrap.seed
    if (seed?.chatId !== resolvedChatId || !mentions.some(mention => mention.kind === 'browser-tab' &&
      (mention.tabId ?? mention.id) === seed.page.tabId)) return
    chatPageContextBootstrap.restore(seed.page.id)
    setDismissedPageContextId(null)
  }, [newtabTabSnapshot.chatPageContext, pageContextBootstrap.seed, resolvedChatId])

  const updateDraft = React.useCallback((value: string) => {
    draftHydratedRef.current = true
    setDraft(value)
    draftHtmlRef.current = undefined
    if (!resolvedChatId) return
    postChatCommand({ type: 'set-draft', chatId: resolvedChatId, value })
  }, [postChatCommand, resolvedChatId])

  const handleDraftContentChange = React.useCallback((content: { html: string }) => {
    const html = content.html.trim()
    const next = html && html !== '<p></p>' ? html : undefined
    if (draftHtmlRef.current !== next) noteComposerDraftChanged()
    draftHtmlRef.current = next
  }, [noteComposerDraftChanged])

  const handleAddSelectionToChat = React.useCallback((text: string) => {
    addQuoteAttachment(text)
    focusChatInput()
  }, [addQuoteAttachment, focusChatInput])

  const handleAskSelectionInSideChat = React.useCallback((text: string) => {
    const sideChatId = saveSideChatSelectionDraft(text)
    if (sideChatId) sendChatSurfaceOpenSideChat(post, sideChatId)
    else console.warn('[chat-page] could not save the selection for a side chat')
  }, [post])

  const endStartTransition = React.useCallback(() => {
    startTransitionCleanupRef.current?.()
    startTransitionCleanupRef.current = null
    firstMessageSourceTopRef.current = null
    setIsStartTransitioning(false)
    document.documentElement.removeAttribute('data-internal-chat-start-transition')
  }, [])

  const beginStartTransition = React.useCallback(() => {
    // Disarm any prior end triggers without ending the transition just begun.
    startTransitionCleanupRef.current?.()
    if (document.visibilityState === 'hidden' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      endStartTransition()
      return
    }
    firstMessageSourceTopRef.current = inputShellRef.current?.getBoundingClientRect().top ?? null
    const stopComposerMotion = startComposerMotion(inputShellRef.current)
    document.documentElement.setAttribute('data-internal-chat-start-transition', 'true')
    setIsStartTransitioning(true)

    let cancelled = false
    const finish = () => {
      if (!cancelled) endStartTransition()
    }
    // The greeting owns start-screen cleanup. The first message has a separate,
    // one-shot rise/fade that survives this flag being removed or host acceptance.
    let frameId: number | null = null
    const resolveFromLogoAnimation = (retry: boolean) => {
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        finish()
        return
      }
      const exits = document.getAnimations().filter((animation) => (
        (animation as CSSAnimation).animationName === 'internalChatStartGreetingExit'
      ))
      if (exits.length > 0) {
        void Promise.all(exits.map((exit) => exit.finished.then(
          () => true,
          () => false,
        ))).then((completionStates) => {
          if (cancelled) return
          if (completionStates.some(Boolean)) {
            finish()
            return
          }
          // A replaced greeting can cancel the animation; check its replacement once.
          frameId = window.requestAnimationFrame(() => resolveFromLogoAnimation(true))
        })
        return
      }
      if (retry) {
        finish()
        return
      }
      frameId = window.requestAnimationFrame(() => resolveFromLogoAnimation(true))
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') finish()
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    frameId = window.requestAnimationFrame(() => resolveFromLogoAnimation(false))
    const fallbackTimerId = window.setTimeout(finish, START_TRANSITION_FALLBACK_MS)
    startTransitionCleanupRef.current = () => {
      cancelled = true
      stopComposerMotion()
      if (frameId !== null) window.cancelAnimationFrame(frameId)
      window.clearTimeout(fallbackTimerId)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [endStartTransition])

  const runtimeForModelSelection = React.useCallback((
    selection?: ChatInputModelSelection,
  ): BrowserShellRuntimeSelection => {
    const nextRuntime = resolveBrowserShellRuntimeSelectionForModelSelection({
      runtime,
      selection,
    })

    if (
      nextRuntime.provider !== runtime.provider
      || nextRuntime.model !== runtime.model
      || nextRuntime.credentialSource !== runtime.credentialSource
    ) {
      debugHarnessSelection('internal-chat:content-runtime-override', {
        chatId: resolvedChatId,
        previousProvider: runtime.provider,
        previousModel: runtime.model,
        previousCredentialSource: runtime.credentialSource ?? null,
        nextProvider: nextRuntime.provider,
        nextModel: nextRuntime.model,
        nextCredentialSource: nextRuntime.credentialSource ?? null,
        selection,
      })
    }

    return nextRuntime
  }, [resolvedChatId, runtime])

  const submitContent = React.useCallback(async (
    content: ChatInputEditorContent,
    options: {
      mentionContexts?: MentionContextDescriptor[]
      attachments?: ChatAttachment[]
      imageAttachments?: ChatAttachment[]
      quoteAttachments?: ChatSurfaceQuoteAttachment[]
      htmlContent?: string
      resubmit?: {
        messageIndex: number
      }
      includeComposerAttachments?: boolean
      clearComposerOnSend?: boolean
      /** Set when re-dispatching a send the stale-resume card already vetted. */
      skipStaleResumeGate?: boolean
      /** Set when re-dispatching a send held until its provider connected. */
      skipAgentConnectGate?: boolean
      /**
       * The composer's draft version when a held send was made. If the draft
       * has changed by the time the send would clear the composer, the send is
       * dropped, or with `sendEvenIfDraftChanged` goes out without clearing.
       */
      heldDraftVersion?: number
      /** Set when the user explicitly released a held send (the stale-session warning). */
      sendEvenIfDraftChanged?: boolean
    } = {},
  ): Promise<boolean> => {
    // Read before any wait below: this is the draft the send is made from, and
    // the mentions and page card it carries.
    const draftVersionAtSubmit = options.heldDraftVersion ?? agentConnectGateRef.current?.draftVersion()
    const mentionContextsAtSubmit = options.mentionContexts ?? getMentionContexts()
    const submittedDraft = {
      text: content.plainText ?? content.text,
      html: editorHtmlFromContent(options.htmlContent ?? content.html, content.text),
    }
    debugChatSend('internal-page:submit-content', {
      chatId: resolvedChatId,
      isStreaming,
      textLength: content.text.length,
      htmlLength: content.html.length,
      isResubmit: Boolean(options.resubmit),
      resubmitMessageIndex: options.resubmit?.messageIndex ?? null,
      seededAttachmentCount: options.attachments?.length ?? options.imageAttachments?.length ?? 0,
      liveImageAttachmentCount: attachments.attachments.length,
      quoteAttachmentCount:
        (options.includeComposerAttachments === false ? 0 : quoteAttachments.length)
        + (options.quoteAttachments?.length ?? 0),
    })
    if (isStreaming && !options.resubmit && !firstChatSubmit.pendingClientMessageId) {
      warnChatSend('internal-page:submit-blocked', {
        chatId: resolvedChatId || null,
        isStreaming,
      })
      return false
    }
    // The URL/local-storage seed is a first-paint transport, not an execution
    // authority. Wait for profile/settings or conversation state before a send
    // can carry provider credentials or permission mode into the host.
    if (!runtimeSelectionAuthoritative) {
      return false
    }
    if (startSubmitPendingRef.current) {
      return false
    }

    // Pre-submit connect gate: a provider that is not connected cannot run
    // the turn, so hold the send (composer untouched) and offer to connect
    // instead of letting the provider answer with an auth error. The first
    // message of a new chat goes through here too.
    if (!options.skipAgentConnectGate && !firstChatSubmit.pendingClientMessageId) {
      const connectProvider = runtimeForModelSelection(content.modelSelection).provider
      if (await agentConnectGateRef.current?.gate({ content, options }, connectProvider)) {
        debugChatSend('internal-page:submit-held-agent-connect', {
          chatId: resolvedChatId || null,
          provider: connectProvider,
        })
        return false
      }
    }

    // Pre-submit stale-resume gate: hold the send (composer untouched) when
    // resuming this conversation would be expensive. Runs before any composer
    // mutation so Cancel is a no-op.
    if (!options.skipStaleResumeGate && !options.resubmit && resolvedChatId && !firstChatSubmit.pendingClientMessageId && content.text.trim()) {
      const staleGate = staleResumeGateRef.current
      const gateProvider = runtimeForModelSelection(content.modelSelection).provider
      // The warning can sit there while the composer stays editable; remember
      // which draft this send came from.
      const heldOptions = {
        ...options,
        heldDraftVersion: draftVersionAtSubmit,
        mentionContexts: mentionContextsAtSubmit,
      }
      if (staleGate && await staleGate.gate({ content, options: heldOptions }, resolvedChatId, gateProvider)) {
        debugChatSend('internal-page:submit-held-stale-resume', {
          chatId: resolvedChatId,
          provider: gateProvider,
        })
        return false
      }
    }

    // A held send waited on the checks above, and waits again on the
    // attachment reads below. Sending clears the composer, which is only right
    // while it still holds the draft the send was made from. A send released
    // automatically (its provider connected) is dropped once the draft has
    // changed; one the user released explicitly still goes out, and the
    // composer is left as it is.
    const heldDraftChanged = () => options.heldDraftVersion !== undefined
      && agentConnectGateRef.current?.draftVersion() !== options.heldDraftVersion
    const shouldClearComposer = () => options.clearComposerOnSend !== false && !heldDraftChanged()
    if (heldDraftChanged() && !options.sendEvenIfDraftChanged) return false

    const trimmed = content.text.trim()
    let liveAttachments: ChatAttachment[]
    try {
      liveAttachments = options.includeComposerAttachments === false
        ? []
        : await materializeImageAttachmentsForSend(attachments.attachments)
    } catch (error) {
      warnChatSend('internal-page:materialize-attachments-failed', {
        message: error instanceof Error ? error.message : String(error),
      })
      throw error
    }
    const seededAttachments = await persistImageAttachmentDataUrls(
      options.attachments ?? options.imageAttachments ?? [],
    )
    // Last wait before the composer is cleared for an existing chat. (A new
    // chat clears later, and only a draft that still matches what was sent.)
    if (heldDraftChanged() && !options.sendEvenIfDraftChanged) return false
    const imageAttachments = [...liveAttachments, ...seededAttachments]
    const imageAttachmentMetadata = stripTransientAttachmentData(imageAttachments)
    const attachmentNote = buildAttachmentNote(imageAttachmentMetadata)
    const quoteAttachmentsForSend = [
      ...(options.includeComposerAttachments === false ? [] : quoteAttachments),
      ...(options.quoteAttachments ?? []),
    ]
    const quoteContext = buildChatQuoteContext(quoteAttachmentsForSend)
    const combinedMessage = [trimmed, attachmentNote, quoteContext].filter(Boolean).join('\n\n')
    if (!combinedMessage) {
      warnChatSend('internal-page:submit-empty-after-normalize', {
        chatId: resolvedChatId,
        liveAttachmentCount: liveAttachments.length,
        seededAttachmentCount: seededAttachments.length,
      })
      return false
    }

    const mentionContexts = mentionContextsAtSubmit
    const tabAttachments = buildTabAttachments(mentionContexts)
    const pageReferences = pageReferencesFromTabAttachments(tabAttachments)
    const htmlContent = (options.htmlContent ?? content.html).trim() || undefined
    const displayText = trimmed || attachmentNote || (quoteContext ? 'Selected text' : 'Attachment')
    const sendRuntime = runtimeForModelSelection(content.modelSelection)
    if (!resolvedChatId || firstChatSubmit.pendingClientMessageId) {
      // Preparation above awaits attachment persistence; another submit may
      // have claimed the first-message slot while it was running.
      if (startSubmitPendingRef.current) return false
      setFirstSubmitRuntime(sendRuntime)
      if (isStartSurface) {
        beginStartTransition()
      }
      // Local echo: render the first bubble immediately. The start-chat command
      // carries the same clientMessageId into the host-owned queue, so routing
      // and delivery no longer boomerang through a page-drained pending seed.
      const submitPayload = {
        prompt: combinedMessage,
        displayText,
        runtime: {
          provider: sendRuntime.provider,
          model: sendRuntime.model,
          credentialSource: sendRuntime.credentialSource,
          intelligenceLevel: sendRuntime.intelligenceLevel,
          speed: sendRuntime.speed,
          permissionMode: sendRuntime.permissionMode,
          chatMode: sendRuntime.chatMode,
        },
        ...(mentionContexts.length ? { mentionContexts } : {}),
        ...(htmlContent ? { htmlContent } : {}),
        ...(imageAttachments.length ? { imageAttachments } : {}),
        ...(quoteAttachmentsForSend.length ? { quoteAttachments: quoteAttachmentsForSend } : {}),
        ...(tabAttachments.length ? { tabAttachments } : {}),
      }
      const clientMessageId = firstChatSubmit.clientMessageIdFor(submitPayload) ?? createClientMessageId()
      setStartSubmitError(null)
      setDismissedErrorMessage(null)
      startSubmitPendingRef.current = true
      setIsStartSubmitPending(true)
      setPendingUserMessages((current) => [
        ...current,
        {
          clientMessageId,
          displayText,
          htmlContent,
          createdAt: Date.now(),
          imageAttachments: imageAttachmentMetadata,
          quoteAttachments: quoteAttachmentsForSend,
          pageReferences,
          providerId: sendRuntime.provider,
          modelId: sendRuntime.model,
        },
      ])
      debugHarnessSelection('internal-chat:start-chat-runtime-sent', {
        provider: sendRuntime.provider,
        model: sendRuntime.model,
        credentialSource: sendRuntime.credentialSource ?? null,
        intelligenceLevel: sendRuntime.intelligenceLevel,
        speed: sendRuntime.speed,
        permissionMode: sendRuntime.permissionMode ?? null,
        chatMode: sendRuntime.chatMode ?? 'agent',
        textLength: combinedMessage.length,
      })
      try {
        const result = await firstChatSubmit.submit({ ...submitPayload, clientMessageId }, payload => post('newtab:start-chat', payload), (reply) => {
          startSubmitPendingRef.current = false
          setIsStartSubmitPending(false)
          if (reply.ok) {
            setAcceptedStartChatId(reply.chatId)
            setStartSubmitError(null)
            postChatCommand({ type: 'ready', chatId: reply.chatId,
              capabilities: CHAT_PAGE_READY_CAPABILITIES })
          } else {
            setStartSubmitError(reply.error)
            setPendingUserMessages(current => current.filter(message => message.clientMessageId !== clientMessageId))
            endStartTransition()
          }
        }, () => {
          // The outbox owns the full retry payload before clearing the editor.
          // Late receipts must not clear a new draft, even with identical text.
          if (!shouldClearComposer()) return
          if (matchesSubmittedChatDraft({
            text: draftLatestRef.current,
            html: editorHtmlFromContent(draftHtmlRef.current, draftLatestRef.current),
          }, submittedDraft)) {
            updateDraft('')
            clearEditorContent(editorRef.current)
          }
          if (options.includeComposerAttachments !== false) {
            attachments.clearAttachments(liveAttachments.flatMap(attachment => attachment.id ? [attachment.id] : []))
            const sentQuoteIds = new Set(quoteAttachmentsForSend.map(quote => quote.id))
            setQuoteAttachments(current => current.filter(quote => !sentQuoteIds.has(quote.id)))
            consumePageContext(mentionContexts)
          }
        })
        if (!result.ok) {
          setStartSubmitError(result.error)
          setPendingUserMessages(current => current.filter(message => message.clientMessageId !== clientMessageId))
          endStartTransition()
        }
        return result.ok
      } finally {
        startSubmitPendingRef.current = false
        setIsStartSubmitPending(false)
      }
    }

    const clientMessageId = createClientMessageId()
    debugChatSend('internal-page:submit-prepared', {
      chatId: resolvedChatId,
      clientMessageId,
      combinedTextLength: combinedMessage.length,
      displayTextLength: displayText.length,
      hasHtmlContent: Boolean(htmlContent),
      mentionContextCount: mentionContexts.length,
      imageAttachmentCount: imageAttachments.length,
      tabAttachmentCount: tabAttachments.length,
      provider: sendRuntime.provider,
      model: sendRuntime.model,
      credentialSource: sendRuntime.credentialSource ?? null,
      isResubmit: Boolean(options.resubmit),
      resubmitMessageIndex: options.resubmit?.messageIndex ?? null,
    })

    if (isStartSurface) {
      beginStartTransition()
    }
    if (options.resubmit) {
      debugChatSend('internal-page:resubmit-prepared', {
        chatId: resolvedChatId,
        clientMessageId,
        messageIndex: options.resubmit.messageIndex,
        confirmedMessageCount: confirmedMessages.length,
        confirmedUserCount: confirmedMessages.filter((message) => message.role === 'user').length,
      })
      setPendingUserMessages([])
    } else {
      setPendingUserMessages((current) => [
        ...current,
        {
          clientMessageId,
          displayText,
          htmlContent,
          createdAt: Date.now(),
          imageAttachments: imageAttachmentMetadata,
          quoteAttachments: quoteAttachmentsForSend,
          pageReferences,
          providerId: sendRuntime.provider,
          modelId: sendRuntime.model,
        },
      ])
    }
    const clearComposer = shouldClearComposer()
    if (clearComposer) {
      updateDraft('')
      clearEditorContent(editorRef.current)
      attachments.clearAttachments()
      clearQuoteAttachments()
    }
    requestChatTitle(combinedMessage)
    const commandResultPromise = options.resubmit
      ? chatCommandResultWaiter.wait(clientMessageId, { operation: 'resubmit', conversationId: resolvedChatId })
      : null
    try {
      postChatCommand({
        type: 'send',
        chatId: resolvedChatId,
        clientMessageId,
        runtime: runtimeCommandSnapshot(sendRuntime),
        text: combinedMessage,
        ...(htmlContent ? { htmlContent } : {}),
        ...(mentionContexts.length ? { mentionContexts } : {}),
        ...(imageAttachments.length ? { imageAttachments } : {}),
        ...(quoteAttachmentsForSend.length ? { quoteAttachments: quoteAttachmentsForSend } : {}),
        ...(tabAttachments.length ? { tabAttachments } : {}),
        ...(options.resubmit ? { resubmit: options.resubmit } : {}),
      })
    } catch (error) {
      if (!commandResultPromise) throw error
      chatCommandResultWaiter.settle({
        clientMessageId,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    if (commandResultPromise) {
      const commandResult = await commandResultPromise
      if (!commandResult.ok) {
        throw new Error(commandResult.error ?? 'Host rejected the edited message.')
      }
    }
    if (clearComposer && options.includeComposerAttachments !== false) {
      consumePageContext(mentionContexts)
    }
    return true
  }, [
    attachments,
    chatCommandResultWaiter,
    draftLatestRef,
    firstChatSubmit,
    clearQuoteAttachments,
    confirmedMessages,
    consumePageContext,
    getMentionContexts,
    beginStartTransition,
    endStartTransition,
    isStreaming,
    isStartSurface,
    postChatCommand,
    post,
    quoteAttachments,
    requestChatTitle,
    resolvedChatId,
    runtimeForModelSelection,
    runtimeSelectionAuthoritative,
    setFirstSubmitRuntime,
    updateDraft,
  ])

  // Latest-value assignment (same idiom as useLatestValue): the composer
  // extensions memo above closes over this ref, but submitContent is only in
  // scope here. A provider slash command (/compact) sends immediately as its
  // own turn — no composer text, no attachments, and no stale-resume gate
  // (compaction IS the gate's mitigation, re-prompting would loop).
  runSlashCommandRef.current = (text: string) => {
    void submitContent(
      { text, html: '' },
      {
        mentionContexts: [],
        includeComposerAttachments: false,
        clearComposerOnSend: false,
        skipStaleResumeGate: true,
      },
    )
  }

  const submitText = React.useCallback((
    value: string,
    options?: {
      htmlContent?: string
      mentionContexts?: MentionContextDescriptor[]
      attachments?: ChatAttachment[]
      imageAttachments?: ChatAttachment[]
      quoteAttachments?: ChatSurfaceQuoteAttachment[]
      resubmit?: {
        messageIndex: number
      }
      includeComposerAttachments?: boolean
      clearComposerOnSend?: boolean
    },
  ) => {
    return submitContent(
      { text: value, html: options?.htmlContent ?? '' },
      options,
    )
  }, [submitContent])

  const handleErrorRetry = React.useCallback(() => {
    if (startSubmitError) {
      if (startSubmitPendingRef.current) return
      // Reserve before posting: a local bridge may acknowledge synchronously.
      startSubmitPendingRef.current = true
      setIsStartSubmitPending(true)
      setStartSubmitError(null)
      setDismissedErrorMessage(null)
      void (async () => {
        try {
          await firstChatSubmit.retry(payload => post('newtab:start-chat', payload))
        } finally {
          startSubmitPendingRef.current = false
          setIsStartSubmitPending(false)
        }
      })()
      return
    }
    const recoveryInput = getCodexImageLimitRecoveryInput(runtime.provider, snapshot?.session?.errorMessage)
    if (recoveryInput) {
      if (!resolvedChatId || isStreaming || !runtimeSelectionAuthoritative || recoveryInFlightRef.current) return
      const clientMessageId = createClientMessageId()
      recoveryInFlightRef.current = clientMessageId
      setRecoveryRetryError(null)
      setDismissedErrorMessage(null)
      // An explicit receipt keeps repeated clicks from racing startup. This
      // appends a continuation and leaves both history and composer untouched.
      const result = chatCommandResultWaiter.wait(clientMessageId, {
        operation: 'context-recovery', conversationId: resolvedChatId,
      })
      try {
        postChatCommand({
          type: 'send', chatId: resolvedChatId, clientMessageId,
          runtime: runtimeCommandSnapshot(runtime), preserveDraft: true,
          text: recoveryInput.text,
          codexContextRecovery: recoveryInput.metadata.codexContextRecovery,
        })
      } catch (error) {
        chatCommandResultWaiter.settle({
          clientMessageId, ok: false,
          error: error instanceof Error ? error.message : String(error),
        })
      }
      void result.then((receipt) => {
        if (!receipt.ok) {
          setRecoveryRetryError({ chatId: resolvedChatId,
            message: receipt.error ?? 'The host did not accept conversation recovery.' })
        }
      }).finally(() => {
        if (recoveryInFlightRef.current === clientMessageId) recoveryInFlightRef.current = null
      })
      return
    }
    const retryEntry = findErrorRetryUserMessageEntry(userMessageEntries, confirmedMessages.length)
    if (!retryEntry) {
      setDismissedErrorMessage(null)
      return
    }

    const message = confirmedMessages[retryEntry.messageIndex]
    if (!message || message.role !== 'user') {
      setDismissedErrorMessage(null)
      return
    }

    const text = getChatMessageText(message).trim()
    const htmlContent = typeof message.metadata?.htmlContent === 'string'
      ? message.metadata.htmlContent
      : undefined
    if (!text) {
      setDismissedErrorMessage(null)
      return
    }

    void submitText(text, {
      ...(htmlContent ? { htmlContent } : {}),
      mentionContexts: [],
      includeComposerAttachments: false,
      clearComposerOnSend: false,
      resubmit: {
        messageIndex: retryEntry.messageIndex,
      },
    })
  }, [chatCommandResultWaiter, confirmedMessages, firstChatSubmit, isStreaming, post, postChatCommand,
    resolvedChatId, runtime, runtimeSelectionAuthoritative, snapshot?.session?.errorMessage,
    startSubmitError, submitText, userMessageEntries])

  const planReplyActiveConversation = React.useMemo(() => ({
    browserTabId: typeof browserTabId === 'number' ? browserTabId : -1,
    scopeId,
    conversation: {
      id: conversationId ?? 'new-chat',
      label: snapshot?.conversation?.label ?? snapshot?.route.label ?? 'New Chat',
      createdAt: snapshot?.conversation?.createdAt ?? 0,
      lastUsedAt: snapshot?.conversation?.lastUsedAt ?? 0,
      ...(snapshot?.conversation?.lastMessageAt
        ? { lastMessageAt: snapshot.conversation.lastMessageAt }
        : {}),
    },
  }), [
    browserTabId,
    conversationId,
    scopeId,
    snapshot?.conversation?.createdAt,
    snapshot?.conversation?.label,
    snapshot?.conversation?.lastMessageAt,
    snapshot?.conversation?.lastUsedAt,
    snapshot?.route.label,
  ])
  const planReplyHostActions = React.useMemo(() => ({
    setRuntimeSelection: (
      chatIdForRuntime: string,
      runtimePatch: Partial<BrowserShellRuntimeSelection>,
    ) => {
      if (!chatIdForRuntime) return
      applyOptimisticRuntimePatch(runtimePatch, 'plan-reply')
      postChatCommand({
        type: 'select-runtime',
        chatId: chatIdForRuntime,
        runtime: runtimePatch,
      })
    },
    setPendingSeedForBrowserTab: (_browserTabId: number, prompt: string | null | undefined) => {
      if (!prompt) return
      void submitText(prompt)
    },
  }), [applyOptimisticRuntimePatch, postChatCommand, submitText])
  const { activePlanReply, handlePlanReply } = usePlanReplyFlow({
    activeConversation: planReplyActiveConversation,
    agentRuns: surfaceAgentRuns,
    userMessageEntries,
    isStreaming,
    runtimeChatMode: runtime.chatMode,
    lastTurnEnd: snapshot?.session?.lastTurnEnd ?? null,
    hostActions: planReplyHostActions,
  })
  const activePlanProposalId = activePlanReply?.proposal.proposalId ?? null
  React.useEffect(() => {
    if (!activePlanProposalId || hostVisibilityState?.active !== true) return
    post('chat:command', {
      type: 'focus-chat-action',
      browserTabId: hostVisibilityState.browserTabId,
      actionKind: 'plan',
      actionId: activePlanProposalId,
    } satisfies ChatPageCommand)
  }, [activePlanProposalId, hostVisibilityState?.active, hostVisibilityState?.browserTabId, post])

  // Ship a queued message to the host-owned queue. Combines attachment notes
  // into the send text the same way submitContent does, and echoes the raw
  // inputText so the snapshot chip can edit-restore.
  const postQueueCommand = React.useCallback((
    queued: Omit<QueuedComposerMessage, 'id' | 'text'>,
  ): boolean => {
    if (!resolvedChatId) return false
    const imageAttachmentMetadata = stripTransientAttachmentData(queued.imageAttachments)
    const attachmentNote = buildAttachmentNote(imageAttachmentMetadata)
    const quoteContext = buildChatQuoteContext(queued.quoteAttachments)
    const combinedMessage = [queued.inputText, attachmentNote, quoteContext]
      .filter(Boolean)
      .join('\n\n')
    if (!combinedMessage) return false
    const tabAttachments = buildTabAttachments(queued.mentionContexts)
    postChatCommand({
      type: 'queue',
      chatId: resolvedChatId,
      clientMessageId: createClientMessageId(),
      // Only stamp a runtime for an explicit per-message model pick. The host
      // snapshots its session runtime at enqueue anyway; presence here is the
      // marker that lets edit restore the pick and steer re-stamp it.
      ...(queued.modelSelection
        ? { runtime: runtimeCommandSnapshot(runtimeForModelSelection(queued.modelSelection)) }
        : {}),
      text: combinedMessage,
      inputText: queued.inputText,
      ...(queued.html.trim() ? { htmlContent: queued.html } : {}),
      ...(queued.mentionContexts.length ? { mentionContexts: queued.mentionContexts } : {}),
      ...(queued.imageAttachments.length ? { imageAttachments: queued.imageAttachments } : {}),
      ...(queued.quoteAttachments.length ? { quoteAttachments: queued.quoteAttachments } : {}),
      ...(tabAttachments.length ? { tabAttachments } : {}),
    })
    return true
  }, [postChatCommand, resolvedChatId, runtimeForModelSelection])

  const queueContent = React.useCallback(async (content: ChatInputEditorContent) => {
    const inputText = content.text.trim()

    const mentionContexts = getMentionContexts()
    let imageAttachments: ChatAttachment[]
    try {
      imageAttachments = await materializeImageAttachmentsForSend(attachments.attachments)
    } catch (error) {
      warnChatSend('internal-page:queue-materialize-attachments-failed', {
        message: error instanceof Error ? error.message : String(error),
      })
      return
    }

    const queuedQuoteAttachments = [...quoteAttachments]
    if (!inputText && imageAttachments.length === 0 && queuedQuoteAttachments.length === 0) return

    if (hostOwnsQueue && postQueueCommand({
      inputText,
      html: content.html,
      ...(content.modelSelection ? { modelSelection: content.modelSelection } : {}),
      mentionContexts,
      imageAttachments,
      quoteAttachments: queuedQuoteAttachments,
    })) {
      consumePageContext(mentionContexts)
      updateDraft('')
      clearEditorContent(editorRef.current)
      attachments.clearAttachments()
      clearQuoteAttachments()
      return
    }

    const imageAttachmentMetadata = stripTransientAttachmentData(imageAttachments)
    const attachmentNote = buildAttachmentNote(imageAttachmentMetadata)
    const displayText = inputText || attachmentNote || 'Selected text'
    const queuedId = `queued-${Date.now()}-${++queuedMessageIdRef.current}`
    setQueuedMessages((current) => [
      ...current,
      {
        id: queuedId,
        text: displayText,
        inputText,
        html: content.html,
        ...(content.modelSelection ? { modelSelection: content.modelSelection } : {}),
        mentionContexts,
        imageAttachments,
        quoteAttachments: queuedQuoteAttachments,
      },
    ])
    consumePageContext(mentionContexts)
    updateDraft('')
    clearEditorContent(editorRef.current)
    attachments.clearAttachments()
    clearQuoteAttachments()
  }, [
    attachments,
    clearQuoteAttachments,
    getMentionContexts,
    hostOwnsQueue,
    consumePageContext,
    postQueueCommand,
    quoteAttachments,
    updateDraft,
  ])

  const requestStaleResumeAdvice = React.useCallback(async (request: BrowserShellChatResumeAdviceRequest) => {
    const chatApi = getRadiusCoreChatApi()
    if (!chatApi?.resumeAdvice) return { warn: false }
    return await chatApi.resumeAdvice(request)
  }, [])
  const dismissStaleResumeWarning = React.useCallback(async (request: BrowserShellChatResumeWarningDismissRequest) => {
    await getRadiusCoreChatApi()?.dismissResumeWarning?.(request)
  }, [])
  const proceedHeldStaleSubmit = React.useCallback((held: StaleHeldSubmit) => {
    // The user chose to send this from the warning, so it goes out whatever
    // happened to the composer since. `submitContent` leaves the composer
    // alone if the draft has moved on by the time it would clear it.
    void submitContent(held.content, {
      ...held.options,
      skipStaleResumeGate: true,
      sendEvenIfDraftChanged: true,
    }).catch(() => undefined)
  }, [submitContent])
  const summarizeThenSendHeldSubmit = React.useCallback((held: StaleHeldSubmit, summarizeCommand: string) => {
    if (!held.content.text.trim()) {
      proceedHeldStaleSubmit(held)
      return
    }
    if (hostOwnsQueue && resolvedChatId) {
      // Sequencing rides the host-owned queue: post the compact command ahead
      // of the held message; the store drains in order, waiting for the
      // compact turn to settle before delivering the message.
      const compactPosted = postQueueCommand({
        inputText: summarizeCommand,
        html: '',
        ...(held.content.modelSelection ? { modelSelection: held.content.modelSelection } : {}),
        mentionContexts: [],
        imageAttachments: [],
        quoteAttachments: [],
      })
      if (compactPosted) {
        void queueContent(held.content)
        return
      }
    }
    // Legacy page-local queue: park the message behind a drain hold, run the
    // compact command as its own turn, and let the drain effect deliver the
    // message when compaction ends.
    drainingQueuedMessageRef.current = STALE_RESUME_COMPACT_HOLD
    const releaseHold = () => {
      if (drainingQueuedMessageRef.current === STALE_RESUME_COMPACT_HOLD) {
        drainingQueuedMessageRef.current = null
      }
    }
    void queueContent(held.content)
      .then(() => submitContent(
        {
          text: summarizeCommand,
          html: '',
          ...(held.content.modelSelection ? { modelSelection: held.content.modelSelection } : {}),
        },
        { skipStaleResumeGate: true, includeComposerAttachments: false, clearComposerOnSend: false },
      ))
      .then((sent) => {
        if (!sent) releaseHold()
      })
      .catch(releaseHold)
  }, [hostOwnsQueue, postQueueCommand, proceedHeldStaleSubmit, queueContent, resolvedChatId, submitContent])
  const staleResumeGate = useStaleResumeGate<StaleHeldSubmit>({
    requestAdvice: requestStaleResumeAdvice,
    dismissWarning: dismissStaleResumeWarning,
    onProceed: proceedHeldStaleSubmit,
    onSummarizeFirst: summarizeThenSendHeldSubmit,
  })
  staleResumeGateRef.current = staleResumeGate

  const connectAgentHarness = React.useCallback(async (
    provider: string,
  ): Promise<BrowserShellAgentHarnessConnectResponse> => {
    const chatApi = getRadiusCoreChatApi()
    if (!chatApi?.connectAuth) return { status: 'needs-settings' }
    return await chatApi.connectAuth({ provider })
  }, [])
  const checkProjectPathRef = useLatestRef(projectPath)
  const checkAgentHarness = React.useCallback(async (
    provider: string,
  ): Promise<BrowserShellAgentHarnessConnectResponse> => {
    const chatApi = getRadiusCoreChatApi()
    if (!chatApi?.connectAuth) return { status: 'not-connected' }
    // The folder lets the main process answer for a project on another Mac,
    // whose chats run there and bring their own sign-in.
    const folder = checkProjectPathRef.current
    return await chatApi.connectAuth({ provider, mode: 'check', ...(folder ? { projectPath: folder } : {}) })
  }, [checkProjectPathRef])
  const openAgentSettings = React.useCallback(() => {
    void window.browserShell.openSettings({ section: 'chat' })
  }, [])
  const proceedConnectHeldSubmit = React.useCallback((held: ConnectHeldSubmit) => {
    void submitContent(held.content, {
      ...held.options,
      skipAgentConnectGate: true,
      heldDraftVersion: agentConnectGateRef.current?.draftVersion(),
    }).catch(() => undefined)
  }, [submitContent])
  const visibleErrorMessageRef = useLatestRef(visibleError?.message ?? null)
  const dismissErrorForConnectBanner = React.useCallback(() => {
    // The banner takes the place of an error left by an earlier attempt.
    const message = visibleErrorMessageRef.current
    if (message) setDismissedErrorMessage(message)
  }, [visibleErrorMessageRef])
  const agentConnectGate = useAgentConnectGate<ConnectHeldSubmit>({
    connectionStatus: providerConnectionStatus,
    scopeKey: resolvedChatId || 'new-chat',
    connect: connectAgentHarness,
    check: checkAgentHarness,
    openSettings: openAgentSettings,
    onProceed: proceedConnectHeldSubmit,
    onHold: dismissErrorForConnectBanner,
  })
  agentConnectGateRef.current = agentConnectGate
  // Attachments are part of the draft a held send was made from.
  const composerAttachmentsKey = `${attachments.attachments.map(item => item.id).join(',')}|${quoteAttachments.map(item => item.id).join(',')}`
  React.useEffect(() => {
    noteComposerDraftChanged()
  }, [composerAttachmentsKey, noteComposerDraftChanged])

  const steerContent = React.useCallback(async (content: ChatInputEditorContent) => {
    const trimmed = content.text.trim()
    if (!resolvedChatId) return

    if (isStreaming && !canSteerActiveTurn) {
      // Turn is settling — queue instead of steering so it drains as the next turn.
      await queueContent(content)
      return
    }

    let liveAttachments: ChatAttachment[]
    try {
      liveAttachments = await materializeImageAttachmentsForSend(attachments.attachments)
    } catch (error) {
      warnChatSend('internal-page:steer-materialize-attachments-failed', {
        message: error instanceof Error ? error.message : String(error),
      })
      return
    }
    const imageAttachmentMetadata = stripTransientAttachmentData(liveAttachments)
    const attachmentNote = buildAttachmentNote(imageAttachmentMetadata)
    const quoteContext = buildChatQuoteContext(quoteAttachments)
    const combinedMessage = [trimmed, attachmentNote, quoteContext].filter(Boolean).join('\n\n')
    if (!combinedMessage) return

    const mentionContexts = getMentionContexts()
    const tabAttachments = buildTabAttachments(mentionContexts)
    if (chatSteerBlockReason({
      attachments: liveAttachments,
      mentionContexts,
      tabAttachments,
    })) {
      // Explicit context requires normal-turn preparation; files are prepared
      // by the steer service without changing the active turn's permissions.
      await queueContent(content)
      return
    }
    const clientMessageId = createClientMessageId()
    const sendRuntime = runtimeForModelSelection(content.modelSelection)
    // Optimistically render the steer bubble inline in the active turn so it
    // shows the instant you steer — parity with the send path. Without this the
    // bubble only appears after the host injects it and streams the notice back,
    // by which time Pi's post-steer "Thinking" shimmer is already on screen
    // above where the bubble belongs (the reported initial flash). Reconciled
    // away by clientMessageId once the injected message arrives.
    setPendingUserMessages((current) => [
      ...current,
      {
        clientMessageId,
        displayText: trimmed || attachmentNote || 'Selected text',
        htmlContent: content.html.trim() ? content.html : undefined,
        createdAt: Date.now(),
        imageAttachments: imageAttachmentMetadata,
        quoteAttachments: [...quoteAttachments],
        pageReferences: pageReferencesFromTabAttachments(tabAttachments),
        providerId: sendRuntime.provider,
        modelId: sendRuntime.model,
        delivery: 'steer',
        turnId: snapshot?.session?.activeTurnId ?? undefined,
        turnIndex: snapshot?.session?.activeTurnIndex ?? undefined,
      },
    ])
    postChatCommand({
      type: 'steer',
      chatId: resolvedChatId,
      clientMessageId,
      runtime: runtimeCommandSnapshot(sendRuntime),
      text: combinedMessage,
      ...(content.html.trim() ? { htmlContent: content.html } : {}),
      ...(mentionContexts.length ? { mentionContexts } : {}),
      ...(liveAttachments.length ? { imageAttachments: liveAttachments } : {}),
      ...(quoteAttachments.length ? { quoteAttachments: [...quoteAttachments] } : {}),
      ...(tabAttachments.length ? { tabAttachments } : {}),
    })
    updateDraft('')
    clearEditorContent(editorRef.current)
    attachments.clearAttachments()
    clearQuoteAttachments()
  }, [
    attachments,
    canSteerActiveTurn,
    clearQuoteAttachments,
    getMentionContexts,
    isStreaming,
    postChatCommand,
    queueContent,
    quoteAttachments,
    resolvedChatId,
    runtimeForModelSelection,
    snapshot?.session?.activeTurnId,
    snapshot?.session?.activeTurnIndex,
    updateDraft,
  ])

  React.useEffect(() => {
    const seed = snapshot?.composer?.pendingSeed
    const key = seed && resolvedChatId ? `${resolvedChatId}:${seed.prompt}:${seed.htmlContent ?? ''}` : null
    if (!seed || !key || dispatchedSeedRef.current === key || isStreaming) return
    dispatchedSeedRef.current = key
    void submitText(seed.prompt, {
      htmlContent: seed.htmlContent,
      mentionContexts: seed.mentionContexts,
      imageAttachments: seed.imageAttachments,
    }).then((sent) => {
      if (!sent && dispatchedSeedRef.current === key) {
        dispatchedSeedRef.current = null
      }
    }).catch(() => {
      if (dispatchedSeedRef.current === key) {
        dispatchedSeedRef.current = null
      }
    })
  }, [isStreaming, resolvedChatId, snapshot?.composer?.pendingSeed, submitText])

  const restoreQueuedMessageAfterFailedDrain = React.useCallback((message: QueuedComposerMessage) => {
    if (drainingQueuedMessageRef.current === message.id) {
      drainingQueuedMessageRef.current = null
    }
    setQueuedMessages((current) => {
      if (current.some((queuedMessage) => queuedMessage.id === message.id)) return current
      return [message, ...current]
    })
  }, [])

  React.useEffect(() => {
    // Host-owned queue mode: the host store drains; this legacy local drain
    // only serves older hosts that don't project composer.queuedMessages.
    if (hostOwnsQueue) return
    if (isStreaming) {
      drainingQueuedMessageRef.current = null
      return
    }

    if (queuedMessages.length === 0) return
    const next = queuedMessages[0]
    if (!next || drainingQueuedMessageRef.current) return
    drainingQueuedMessageRef.current = next.id
    // Anti-wedge watchdog: the draining ref normally clears when the turn
    // starts streaming. If the posted command dies in transit (a host bridge
    // gap) no turn ever starts, the ref stays set, and the whole queue stalls
    // permanently. Clear the ref (never restore the chip — a false positive
    // on a slow turn start must not double-send) so later queued messages can
    // still drain.
    window.setTimeout(() => {
      if (drainingQueuedMessageRef.current !== next.id) return
      drainingQueuedMessageRef.current = null
      warnChatSend('internal-page:queued-drain-watchdog-cleared', {
        chatId: resolvedChatId,
        queuedMessageId: next.id,
        textLength: next.inputText.length,
      })
    }, QUEUED_DRAIN_WATCHDOG_MS)
    setQueuedMessages((current) => current[0]?.id === next.id ? current.slice(1) : current)
    void submitContent(
      {
        text: next.inputText,
        html: next.html,
        ...(next.modelSelection ? { modelSelection: next.modelSelection } : {}),
      },
      {
        mentionContexts: next.mentionContexts,
        imageAttachments: next.imageAttachments,
        quoteAttachments: next.quoteAttachments,
        includeComposerAttachments: false,
        // Queued messages continue an active conversation; the just-finished
        // turn makes it fresh, so the stale-resume gate never applies.
        skipStaleResumeGate: true,
      },
    )
      .then((sent) => {
        if (sent) return
        restoreQueuedMessageAfterFailedDrain(next)
      })
      .catch(() => {
        restoreQueuedMessageAfterFailedDrain(next)
      })
  }, [hostOwnsQueue, isStreaming, queuedMessages, resolvedChatId, restoreQueuedMessageAfterFailedDrain, submitContent])

  // --- Boot-shell composer handoff -----------------------------------------
  // While this chunk was loading, the boot shell (boot.ts) kept a focused
  // plain-DOM textarea on screen buffering keystrokes. Once the TipTap editor
  // mounts
  // we adopt the buffered text + caret + submit intent, focus the editor, and
  // only then tear the shell down — all in one synchronous block, so no
  // keystroke can land between the two inputs.
  const prelaunchHandoffStartedRef = React.useRef(false)
  const [prelaunchSubmit, setPrelaunchSubmit] = React.useState<{ text: string; html: string } | null>(null)

  const completePrelaunchComposerHandoff = React.useCallback(() => {
    if (prelaunchHandoffStartedRef.current) return
    prelaunchHandoffStartedRef.current = true

    const finish = () => {
      const snapshot = readPrelaunchComposerSnapshot()
      const editor = editorRef.current as BrowserShellRichEditorHandle | null
      const bufferedText = snapshot?.text ?? ''
      const ownsInput = snapshot?.focused === true && pageFocus.canFocus()
        && !omnibarFocusLeaseRef.current.isActive()
      if (bufferedText) {
        // What the user typed into the (visually empty) boot input wins over
        // any restored draft — that empty input is what they were looking at.
        const html = editorHtmlFromText(bufferedText)
        editor?.commands?.setContent?.(html || bufferedText, { emitUpdate: true })
        const selectionStart = snapshot?.selectionStart ?? bufferedText.length
        const selectionEnd = snapshot?.selectionEnd ?? bufferedText.length
        const caretInsideSingleParagraph =
          selectionStart === selectionEnd
          && selectionStart < bufferedText.length
          && !bufferedText.includes('\n')
        if (caretInsideSingleParagraph) {
          // Plain single-paragraph text maps 1:1 into ProseMirror (+1 for the
          // paragraph open token). Multi-paragraph carets fall back to 'end'.
          if (ownsInput) focusPageEditor(editor, selectionStart + 1)
        } else {
          if (ownsInput) focusPageEditor(editor, 'end')
        }
      } else {
        // Take focus synchronously before the shell (and its focused
        // textarea) unmounts. A background page finishing hydration must
        // never queue focus that can steal input back from the selected tab.
        if (ownsInput) focusPageEditor(editor, 'end')
      }
      if (ownsInput) focusChatInputRef.current()
      if (snapshot?.submitRequested && bufferedText.trim()) {
        // Enter was pressed pre-hydration; replay the send once the host
        // bridge is up (effect below).
        setPrelaunchSubmit({ text: bufferedText, html: editorHtmlFromText(bufferedText) })
      }
      dismissPrelaunchBootShell()
    }

    // queueMicrotask: run after the mount commit's effects (draft restore)
    // so a stored draft can never overwrite the adopted text afterwards.
    if (isPrelaunchComposerComposing()) {
      // Mid-IME composition: let it settle in the textarea first so composed
      // characters are not truncated.
      oncePrelaunchCompositionSettled(() => window.queueMicrotask(finish))
      return
    }
    window.queueMicrotask(finish)
  }, [focusChatInputRef])

  React.useEffect(() => {
    if (!prelaunchSubmit) return
    // Wait for both the bridge and authoritative runtime state. The boot seed
    // keeps the first frame stable but must never authorize a turn.
    if (!info || !runtimeSelectionAuthoritative) return
    setPrelaunchSubmit(null)
    void submitContent({ text: prelaunchSubmit.text, html: prelaunchSubmit.html }).catch(() => {})
  }, [info, prelaunchSubmit, runtimeSelectionAuthoritative, submitContent])

  const handleEditorReady = React.useCallback((ref: React.MutableRefObject<unknown>) => {
    const editor = ref.current as BrowserShellChatEditorHandle | null
    editorRef.current = editor
    unbindPageFocusRef.current?.()
    const unbind = pageFocus.bind(focusChatInput)
    unbindPageFocusRef.current = unbind
    completePrelaunchComposerHandoff()
    if (!isTerminalOpen) pageFocus.flush()
    return () => {
      if (unbindPageFocusRef.current === unbind) {
        unbind()
        unbindPageFocusRef.current = null
      }
      if (editorRef.current === editor) {
        editorRef.current = null
        pendingChatInputFocusRef.current = false
      }
    }
  }, [completePrelaunchComposerHandoff, focusChatInput, isTerminalOpen])

  const handleComposerBlur = React.useCallback(() => {
    exitBrowserShellComposerSuggestions(editorRef.current)
  }, [])

  const handleModelChange = React.useCallback((nextModel: string, selection?: ChatInputModelSelection) => {
    const inferredProvider = providerForRuntimeModel(nextModel)
    const nextProvider = selection?.provider && isRuntimeProvider(selection.provider)
      ? selection.provider
      : inferredProvider && isRuntimeProvider(inferredProvider)
        ? inferredProvider
        : runtime.provider
    const runtimePatch = {
      provider: nextProvider,
      model: nextModel,
      credentialSource: selection?.credentialSource,
      intelligenceLevel: clampRuntimeIntelligenceLevelForRuntimeModel(nextModel, runtime.intelligenceLevel),
      speed: clampRuntimeSpeedForRuntimeModel(nextModel, runtime.speed),
    }
    debugHarnessSelection('internal-chat:model-selected', {
      chatId: resolvedChatId,
      previousProvider: runtime.provider,
      previousModel: runtime.model,
      nextProvider,
      nextModel,
      selectionProvider: selection?.provider ?? null,
      inferredProvider: inferredProvider ?? null,
      credentialSource: selection?.credentialSource ?? null,
    })
    applyOptimisticRuntimePatch(runtimePatch, 'model')
    if (!resolvedChatId) return
    postChatCommand({
      type: 'select-runtime',
      chatId: resolvedChatId,
      runtime: runtimePatch,
      userPick: true,
    })
  }, [
    applyOptimisticRuntimePatch,
    postChatCommand,
    resolvedChatId,
    runtime.intelligenceLevel,
    runtime.model,
    runtime.provider,
    runtime.speed,
  ])

  const handleDefaultModelChange = React.useCallback((nextModel: string) => {
    const trimmedModel = nextModel.trim()
    if (!trimmedModel) return
    postChatCommand({ type: 'set-default-chat-model', model: trimmedModel })
  }, [postChatCommand])

  const handleIntelligenceChange = React.useCallback((nextLevel: string) => {
    if (!isPiCodexIntelligenceLevel(nextLevel)) return
    const runtimePatch = {
      intelligenceLevel: clampRuntimeIntelligenceLevelForRuntimeModel(runtime.model, nextLevel),
    }
    applyOptimisticRuntimePatch(runtimePatch, 'intelligence')
    // Thinking is a page/conversation choice, even before the first message.
    // Writing the shared default here changes other untouched split panes.
    // Unbound start pages carry their local override into the first send.
    if (!resolvedChatId) return
    postChatCommand({
      type: 'select-runtime',
      chatId: resolvedChatId,
      runtime: runtimePatch,
      userPick: true,
    })
  }, [applyOptimisticRuntimePatch, postChatCommand, resolvedChatId, runtime.model])

  const handleSpeedChange = React.useCallback((nextSpeed: string) => {
    if (!isPiCodexSpeed(nextSpeed)) return
    const runtimePatch = {
      speed: clampRuntimeSpeedForRuntimeModel(runtime.model, nextSpeed),
    }
    applyOptimisticRuntimePatch(runtimePatch, 'speed')
    if (!resolvedChatId) return
    postChatCommand({
      type: 'select-runtime',
      chatId: resolvedChatId,
      runtime: runtimePatch,
      userPick: true,
    })
  }, [applyOptimisticRuntimePatch, postChatCommand, resolvedChatId, runtime.model])

  const handlePermissionModeChange = React.useCallback((nextPermissionMode: string) => {
    if (!isBrowserShellPermissionMode(nextPermissionMode)) return
    const runtimePatch = { permissionMode: nextPermissionMode }
    applyOptimisticRuntimePatch(runtimePatch, 'permissions')
    if (shouldUpdateSharedRuntimeDefaults) {
      stageNextTabRuntimeDefaults(runtimePatch)
      postChatCommand({
        type: 'set-default-chat-permissions',
        permissionMode: nextPermissionMode,
      })
    }
    // Keep a pre-bound blank conversation aligned with the default it changed.
    if (!resolvedChatId) return
    postChatCommand({
      type: 'select-runtime',
      chatId: resolvedChatId,
      runtime: runtimePatch,
    })
  }, [applyOptimisticRuntimePatch, postChatCommand, resolvedChatId, shouldUpdateSharedRuntimeDefaults, stageNextTabRuntimeDefaults])

  const handleChatModeChange = React.useCallback((nextMode: string) => {
    if (nextMode !== 'agent' && nextMode !== 'plan') return
    debugHarnessSelection('internal-chat:chat-mode-selected', {
      chatId: resolvedChatId,
      provider: runtime.provider,
      model: runtime.model,
      previousChatMode: runtime.chatMode ?? 'agent',
      nextChatMode: nextMode,
    })
    applyOptimisticRuntimePatch({ chatMode: nextMode }, 'chat-mode')
    if (!resolvedChatId) return
    postChatCommand({ type: 'select-runtime', chatId: resolvedChatId, runtime: { chatMode: nextMode } })
  }, [applyOptimisticRuntimePatch, postChatCommand, resolvedChatId, runtime.chatMode, runtime.model, runtime.provider])

  const handleOpenAttachment = React.useCallback(async (id: string) => {
    const focusRevision = pageFocus.capture()
    const attachmentText = await attachments.readAttachmentText(id)
    if (!attachmentText) return

    const existingText = draft.trim()
    const nextDraft = existingText ? `${existingText}\n\n${attachmentText}` : attachmentText
    updateDraft(nextDraft)
    attachments.removeAttachment(id)

    const restoredHtml = editorHtmlFromText(nextDraft)
    window.requestAnimationFrame(() => {
      const editor = editorRef.current as BrowserShellRichEditorHandle | null
      editor?.commands?.setContent?.(restoredHtml || nextDraft, { emitUpdate: true })
      if (pageFocus.canFocus(focusRevision) && !omnibarFocusLeaseRef.current.isActive()) focusPageEditor(editor, 'end')
    })
  }, [attachments, draft, updateDraft])

  const baseAttachmentFeature = React.useMemo(
    () => buildChatInputAttachmentFeature(attachments, {
      enabled: capabilities.images !== false,
      onOpen: handleOpenAttachment,
    }),
    [attachments, capabilities.images, handleOpenAttachment],
  )
  const attachmentFeature = React.useMemo(
    () => withPageContextAttachment(
      mergeQuoteAttachmentsIntoFeature(baseAttachmentFeature, quoteAttachments, removeQuoteAttachment),
      attachedPageContext,
      (id: string) => {
        // Removing the page card changes what a held message would send.
        noteComposerDraftChanged()
        dismissPageContext(id)
      },
    ),
    [attachedPageContext, baseAttachmentFeature, dismissPageContext, noteComposerDraftChanged, quoteAttachments, removeQuoteAttachment],
  )
  useDocumentPasteWithin(inputShellRef, attachments.handlePaste)

  const chatModeOptions = React.useMemo(
    () => chatModeOptionsForProvider(runtime.provider),
    [runtime.provider],
  )
  const modesFeature = React.useMemo(
    () => ({
      value: runtime.chatMode ?? 'agent',
      options: chatModeOptions,
      onChange: handleChatModeChange,
      presentation: 'plan-toggle' as const,
      settingsLabel: 'Chat Settings',
      openDirection: 'up' as const,
    }),
    [chatModeOptions, handleChatModeChange, runtime.chatMode],
  )
  const composerKeybindings = useComposerKeybindings()
  const modelFavorites = useChatModelFavorites()
  const modelsFeature = React.useMemo(
    () => runtimeIdentityReady ? ({
      value: modelPickerIdForRuntimeModel(runtimeModelForProvider(runtime.provider, runtime.model)),
      defaultModel: modelPickerIdForRuntimeModel(newtabGlobalSnapshot.defaultRuntimeSelection.model),
      options: gatedModelOptions,
      groups: gatedModelGroups,
      onChange: handleModelChange,
      onDefaultModelChange: handleDefaultModelChange,
      favorites: modelFavorites,
      keybindings: composerKeybindings,
      onOpenSettings: () => window.browserShell.openSettings({ section: 'chat' }),
      // Same sign-in and banner a held message gets, not a trip to Settings.
      onConnectProvider: (provider: string) => agentConnectGateRef.current?.requestConnect(provider),
      settingsLabel: 'Harnesses',
      openDirection: 'up' as const,
    }) : false,
    [
      gatedModelGroups,
      gatedModelOptions,
      handleDefaultModelChange,
      modelFavorites,
      composerKeybindings,
      handleModelChange,
      newtabGlobalSnapshot.defaultRuntimeSelection.model,
      runtime.model,
      runtime.provider,
      runtimeIdentityReady,
    ],
  )
  const intelligenceFeature = React.useMemo(
    () => showIntelligence && runtimeIdentityReady ? ({
      value: runtime.intelligenceLevel,
      options: intelligenceOptions,
      defaultValue: clampRuntimeIntelligenceLevelForRuntimeModel(runtime.model),
      onChange: handleIntelligenceChange,
    }) : false,
    [handleIntelligenceChange, intelligenceOptions, runtime.intelligenceLevel, runtime.model, runtimeIdentityReady, showIntelligence],
  )
  const speedFeature = React.useMemo(
    () => showSpeed && runtimeIdentityReady ? ({
      value: runtime.speed,
      options: speedOptions,
      onChange: handleSpeedChange,
    }) : false,
    [handleSpeedChange, runtime.speed, runtimeIdentityReady, showSpeed, speedOptions],
  )
  const permissionsFeature = React.useMemo(
    () => runtimeIdentityReady ? ({
      value: clampPermissionModeForRuntimeProvider(runtime.provider, runtime.permissionMode ?? 'default'),
      options: permissionOptionsForRuntimeProvider(runtime.provider),
      onChange: handlePermissionModeChange,
      openDirection: 'up' as const,
      // Keep the active approval policy visible in the composer toolbar.
      hideText: false,
      shortText: false,
    }) : false,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [handlePermissionModeChange, runtime.permissionMode, runtime.provider, runtimeCatalogsVersion, runtimeIdentityReady],
  )
  const projectContextFeature = React.useMemo(
    () => ({
      picker: {
        icon: <Plus className="size-4" />,
        onClick: () => fileInputRef.current?.click(),
        ariaLabel: 'Add context',
        title: 'Add context',
        disabled: capabilities.images === false,
      },
    }),
    [capabilities.images],
  )
  const editorFeature = React.useMemo(
    () => ({
      workspacePath: context?.identity.cwdPath,
      extensions: inputExtensions,
      onLongTextPaste: capabilities.images !== false ? attachments.addPastedText : undefined,
      onContentChange: handleDraftContentChange,
      onEditorReady: handleEditorReady,
      onFocus: cancelTerminalFocus,
      onSendWithContent: (content: ChatInputEditorContent) => {
        void submitContent(content)
      },
      onQueueWithContent: (content: ChatInputEditorContent) => {
        void queueContent(content)
      },
      onSteerWithContent: (content: ChatInputEditorContent) => {
        void steerContent(content)
      },
      isSendBlocked: (editor: BrowserShellTabMentionEditorHandle | null) => {
        if (!editor?.state) return false
        const mentionState = browserTabMentionPluginKey.getState(editor.state)
        if (mentionState?.active === true) return true
        return isBrowserShellSkillSuggestionSendBlocked(editor)
      },
      onBlur: handleComposerBlur,
    }),
    [
      context?.identity.cwdPath,
      attachments.addPastedText,
      capabilities.images,
      cancelTerminalFocus,
      handleComposerBlur,
      handleDraftContentChange,
      handleEditorReady,
      inputExtensions,
      queueContent,
      steerContent,
      submitContent,
    ],
  )
  const queueFeature = React.useMemo(() => {
    if (hostOwnsQueue) {
      // Host-owned queue: chips project the host store; every mutation is a
      // command. Edits restore the host's sanitized composer snapshot into
      // this surface's local draft and attachment state. The full prepared
      // send remains host-side for queue draining and steering.
      return {
        messages: (hostQueuedMessages ?? [])
          .filter(message => !pendingUserMessages.some(pending => pending.queuedMessageId === message.id))
          .map((message) => ({
            id: message.id,
            text: message.text,
            steerBlockedReason: message.steerBlockedReason,
            steerError: message.steerError,
          })),
        onDelete: (id: string) => {
          if (!resolvedChatId) return
          postChatCommand({ type: 'queue-remove', chatId: resolvedChatId, queuedMessageId: id })
        },
        onEdit: (id: string) => {
          const queued = hostQueuedMessages?.[hostQueuedMessages.length - 1]
          if (!queued || queued.id !== id || !resolvedChatId) return
          postChatCommand({ type: 'queue-remove', chatId: resolvedChatId, queuedMessageId: id })
          const nextDraft = [queued.inputText, draft]
            .flatMap((part) => {
              const trimmed = part.trim()
              return trimmed ? [trimmed] : []
            })
            .join('\n\n')
          const restoredHtml = joinEditorHtmlFragments(
            editorHtmlFromContent(queued.html, queued.inputText),
            draft.trim() ? editorHtmlFromContent(draftHtmlRef.current, draft) : '',
          )
          updateDraft(nextDraft)
          restoreQueuedPageContext(queued.mentionContexts ?? [])
          if (queued.imageAttachments.length > 0) {
            void attachments.restoreAttachments(queued.imageAttachments)
          }
          setQuoteAttachments((current) => [...current, ...queued.quoteAttachments])
          if (queued.runtime) {
            // The message was queued with an explicit model pick — restore it
            // to the picker so the edited resend keeps the chosen model.
            handleModelChange(queued.runtime.model, {
              model: queued.runtime.model,
              provider: queued.runtime.provider,
              ...(queued.runtime.credentialSource
                ? { credentialSource: queued.runtime.credentialSource }
                : {}),
            })
          }
          const focusRevision = pageFocus.capture()
          window.requestAnimationFrame(() => {
            const editor = editorRef.current as BrowserShellRichEditorHandle | null
            editor?.commands?.setContent?.(restoredHtml || nextDraft, { emitUpdate: true })
            if (pageFocus.canFocus(focusRevision) && !omnibarFocusLeaseRef.current.isActive()) focusPageEditor(editor, 'end')
          })
        },
        onSteer: (id: string) => {
          const queued = hostQueuedMessages?.find((message) => message.id === id)
          if (!queued || !resolvedChatId) return
          if (isStreaming && !canSteerActiveTurn) {
            // Turn is settling — leave it queued to drain as the next turn.
            return
          }
          const clientMessageId = `queue-steer-${id}`
          if (isStreaming) setPendingUserMessages(current => current.some(message => message.clientMessageId === clientMessageId)
            ? current
            : [...current, {
                clientMessageId,
                queuedMessageId: id,
                displayText: queued.text,
                htmlContent: queued.html,
                createdAt: Date.now(),
                imageAttachments: queued.imageAttachments,
                quoteAttachments: queued.quoteAttachments,
                providerId: queued.runtime?.provider,
                modelId: queued.runtime?.model,
                delivery: 'steer',
                turnId: snapshot?.session?.activeTurnId ?? undefined,
                turnIndex: snapshot?.session?.activeTurnIndex ?? undefined,
              }])
          postChatCommand({
            type: 'queue-steer',
            chatId: resolvedChatId,
            queuedMessageId: id,
          })
        },
        onTurnOffQueueing: () => {
          if (!resolvedChatId) return
          postChatCommand({ type: 'queue-clear', chatId: resolvedChatId })
        },
      }
    }
    return {
      messages: queuedMessages.map((message) => ({
        id: message.id,
        text: message.text,
        steerBlockedReason: chatSteerBlockReason({ imageAttachments: message.imageAttachments, mentionContexts: message.mentionContexts }) ?? undefined,
      })),
      onDelete: (id: string) => setQueuedMessages((current) => current.filter((message) => message.id !== id)),
      onEdit: (id: string) => {
        const queued = queuedMessages[queuedMessages.length - 1]
        if (!queued || queued.id !== id) return
        setQueuedMessages((current) => current.filter((message) => message.id !== id))
        const nextDraft = [queued.inputText, draft]
          .flatMap((part) => {
            const trimmed = part.trim()
            return trimmed ? [trimmed] : []
          })
          .join('\n\n')
        const restoredHtml = joinEditorHtmlFragments(
          editorHtmlFromContent(queued.html, queued.inputText),
          draft.trim() ? editorHtmlFromContent(draftHtmlRef.current, draft) : '',
        )
        updateDraft(nextDraft)
        restoreQueuedPageContext(queued.mentionContexts)
        if (queued.imageAttachments.length > 0) {
          void attachments.restoreAttachments(queued.imageAttachments)
        }
        setQuoteAttachments((current) => [...current, ...queued.quoteAttachments])
        if (queued.modelSelection) {
          handleModelChange(queued.modelSelection.model, queued.modelSelection)
        }
        const focusRevision = pageFocus.capture()
        window.requestAnimationFrame(() => {
          const editor = editorRef.current as BrowserShellRichEditorHandle | null
          editor?.commands?.setContent?.(restoredHtml || nextDraft, { emitUpdate: true })
          if (pageFocus.canFocus(focusRevision) && !omnibarFocusLeaseRef.current.isActive()) focusPageEditor(editor, 'end')
        })
      },
      onSteer: (id: string) => {
        const queued = queuedMessages.find((message) => message.id === id)
        if (!queued) return
        if (isStreaming && !canSteerActiveTurn) {
          // Turn is settling — leave it queued to drain as the next turn.
          return
        }
        setQueuedMessages((current) => current.filter((message) => message.id !== id))
        if (!isStreaming) {
          void submitContent(
            {
              text: queued.inputText,
              html: queued.html,
              ...(queued.modelSelection ? { modelSelection: queued.modelSelection } : {}),
            },
            {
              mentionContexts: queued.mentionContexts,
              imageAttachments: queued.imageAttachments,
              quoteAttachments: queued.quoteAttachments,
              includeComposerAttachments: false,
              skipStaleResumeGate: true,
            },
          ).catch(() => {})
          return
        }
        if (!resolvedChatId) return
        const imageAttachmentMetadata = stripTransientAttachmentData(queued.imageAttachments)
        const attachmentNote = buildAttachmentNote(imageAttachmentMetadata)
        const quoteContext = buildChatQuoteContext(queued.quoteAttachments)
        const combinedMessage = [queued.inputText, attachmentNote, quoteContext].filter(Boolean).join('\n\n')
        const tabAttachments = buildTabAttachments(queued.mentionContexts)
        const clientMessageId = createClientMessageId()
        const sendRuntime = runtimeForModelSelection(queued.modelSelection)
        postChatCommand({
          type: 'steer',
          chatId: resolvedChatId,
          clientMessageId,
          runtime: runtimeCommandSnapshot(sendRuntime),
          text: combinedMessage,
          ...(queued.html.trim() ? { htmlContent: queued.html } : {}),
          ...(queued.mentionContexts.length ? { mentionContexts: queued.mentionContexts } : {}),
          ...(queued.imageAttachments.length ? { imageAttachments: queued.imageAttachments } : {}),
          quoteAttachments: queued.quoteAttachments,
          ...(tabAttachments.length ? { tabAttachments } : {}),
        })
      },
      onTurnOffQueueing: () => setQueuedMessages([]),
    }
  }, [
    attachments,
    canSteerActiveTurn,
    draft,
    restoreQueuedPageContext,
    handleModelChange,
    hostOwnsQueue,
    hostQueuedMessages,
    isStreaming,
    postChatCommand,
    queuedMessages,
    pendingUserMessages,
    snapshot?.session?.activeTurnId,
    snapshot?.session?.activeTurnIndex,
    resolvedChatId,
    runtimeForModelSelection,
    submitContent,
    updateDraft,
  ])

  const composerController = React.useMemo<ChatComposerController>(() => ({
    questionContent: pendingPermissionSurface.pendingPermissionItem?.permissionRequest?.kind === 'question'
      ? <QuestionPromptCard key={pendingPermissionSurface.pendingPermissionItem.permissionRequest.permissionId} item={pendingPermissionSurface.pendingPermissionItem} />
      : pendingPermissionSurface.pendingPermissionItem?.permissionRequest
        ? <PermissionApprovalCard key={pendingPermissionSurface.pendingPermissionItem.permissionRequest.permissionId} item={pendingPermissionSurface.pendingPermissionItem} />
        : asyncQuestion.content,
    activityContent: planProgressState.activePlan || backgroundTaskEntries.length > 0
      ? (
          <PlanProgressActivity plan={planProgressState.activePlan}>
            {backgroundTaskEntries.length > 0 ? (
              <div className="px-2 pb-1">
                <BackgroundTasksStrip
                  tasks={backgroundTaskEntries}
                  onStopTask={handleStopBackgroundTask}
                />
              </div>
            ) : null}
          </PlanProgressActivity>
        )
      : null,
    input: draft,
    setInput: updateDraft,
    isStreaming,
    enterDuringTurn: newtabGlobalSnapshot.enterDuringTurn,
    onStop: isStartingChat && !surfaceTurns.isStreaming && !snapshot?.session?.activeTurnId ? undefined : () => {
      if (!resolvedChatId) return
      postChatCommand({ type: 'cancel', chatId: resolvedChatId })
    },
    sendDisabled: attachments.hasPendingAttachments || isStartSubmitPending || isStartingChat || isWorktreeUnavailable,
    projectContext: projectContextFeature,
    permissions: permissionsFeature,
    providers: modesFeature,
    models: modelsFeature,
    intelligence: intelligenceFeature,
    speed: speedFeature,
    contextUsage: false,
    attachments: attachmentFeature,
    queue: queueFeature,
    promptHistory: {
      scopeKey: `chat-page:${resolvedChatId ?? 'new-chat'}`,
      entries: promptHistoryEntries,
    },
    preSendNotice: staleResumeGate.notice,
    connectBanner: <AgentConnectBanner banner={agentConnectGate.banner} />,
    editor: editorFeature,
    shortcuts: undefined,
    focusHint: COMPOSER_FOCUS_HINT,
    showBranchDropdown: false,
    branchLifecycleStatus: isWorktreeCreating
      ? 'loading'
      : isWorktreeFailed
        ? 'failed'
        : undefined,
    branchCopyToastContextKey: snapshot?.conversation?.browserTabId ?? resolvedChatId ?? 'new-chat',
    branchFallbackName: composerBranchName,
    branchProjectGit: branchDropdownProjectGit,
    branchProjectPath: isWorktreeUnavailable ? null : composerProjectPath,
  }), [
    attachmentFeature,
    attachments.hasPendingAttachments,
    backgroundTaskEntries,
    branchDropdownProjectGit,
    composerProjectPath,
    composerBranchName,
    draft,
    editorFeature,
    intelligenceFeature,
    isWorktreeCreating,
    isWorktreeFailed,
    isWorktreeUnavailable,
    isStreaming,
    isStartSubmitPending,
    isStartingChat,
    surfaceTurns.isStreaming,
    snapshot?.session?.activeTurnId,
    handleStopBackgroundTask,
    modelsFeature,
    modesFeature,
    newtabGlobalSnapshot.enterDuringTurn,
    permissionsFeature,
    planProgressState.activePlan,
    pendingPermissionSurface.pendingPermissionItem,
    asyncQuestion.content,
    postChatCommand,
    projectContextFeature,
    promptHistoryEntries,
    queueFeature,
    resolvedChatId,
    snapshot?.conversation?.browserTabId,
    speedFeature,
    staleResumeGate.notice,
    agentConnectGate.banner,
    updateDraft,
  ])
  const visibleComposerController = React.useMemo<ChatComposerController>(
    () => shouldUseStartComposerController
      ? startComposerDropdownController(composerController)
      : composerController,
    [composerController, shouldUseStartComposerController],
  )

  const startComposerProjectControls = shouldRenderStartComposerControls ? (
    <>
      <div className="newtab-controls chat-input-project-strip">
        <div className="newtab-menu-anchor">
          <button
            ref={projectTriggerRef}
            type="button"
            className="newtab-bottom-control newtab-project-control"
            disabled={isWorktreeCreating}
            onPointerDown={logProjectTriggerEvent}
            onMouseDown={logProjectTriggerEvent}
            onClick={(event) => {
              logProjectTriggerEvent(event)
              toggleMenu('project')
            }}
            aria-expanded={activeMenu === 'project'}
            aria-haspopup="menu"
            title={projectTriggerLabel}
          >
            <WorkspaceIcon
              fallback={hasAttachedProject ? 'folder' : 'folder-plus'}
              size={14}
              strokeWidth={1.8}
              workspace={projectAttachmentWorkspace}
            />
            <span className="newtab-control-label">{projectTriggerLabel}</span>
            <ChevronDown size={14} strokeWidth={1.8} />
          </button>
          <ProjectDropdown
            key={activeMenu === 'greeting-project' ? 'greeting-project' : 'project'}
            placement={activeMenu === 'greeting-project' ? 'below' : 'above'}
            isOpen={activeMenu === 'project' || activeMenu === 'greeting-project'}
            triggerRef={activeMenu === 'greeting-project' ? greetingProjectTriggerRef : projectTriggerRef}
            recentProjects={recentProjects}
            archivedProjects={archivedProjects}
            attachedProjectPath={composerProjectPath}
            attachedProjectLabel={composerProjectLabel}
            menuId={activeMenu === 'greeting-project' ? 'greeting-project' : 'project'}
            portalOwnerId={portalOwnerId}
            onRequestArchiveRecentProject={handleRequestArchiveRecentProject}
            onRestoreArchivedProject={handleRestoreArchivedProject}
            onRequestDeleteArchivedProject={handleRequestDeleteArchivedProject}
            onSelectRecentProject={handleSelectRecentProject}
            onPickProject={handleAttachProject}
            onClearAttachedProject={handleRemoveProject}
            onDismiss={closeMenu}
          />
        </div>

        {showBranchControl ? (
          <div className="newtab-menu-anchor">
            <Tooltip
              title={branchTriggerLabel}
              anchorRef={branchTriggerRef}
              placement="above"
              wrapLongTitle
            >
              <button
                ref={branchTriggerRef}
                type="button"
                className="newtab-bottom-control newtab-branch-control"
                onClick={toggleBranchMenu}
                aria-expanded={activeMenu === 'branch'}
                aria-haspopup="menu"
                aria-busy={(isBranchControlLoading || isSwitchingBranch) || undefined}
                data-worktree-status={isWorktreeUnavailable ? worktreeStatus : undefined}
                disabled={isBranchControlDisabled}
              >
                <GitBranch size={15} strokeWidth={1.8} />
                <span>{branchTriggerLabel}</span>
                {isBranchControlLoading || isSwitchingBranch ? (
                  <LoaderCircle
                    className="newtab-branch-control-spinner"
                    size={14}
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                ) : isWorktreeFailed ? null : (
                  <ChevronDown size={14} strokeWidth={1.8} />
                )}
              </button>
            </Tooltip>
            <ProjectGitBranchMenuPortal
              isOpen={activeMenu === 'branch'}
              triggerRef={branchTriggerRef}
              branches={branchOptions}
              classPrefix="newtab-branch"
              currentBranch={composerBranchName ?? ''}
              pendingBranchName={pendingBranchName}
              menuId="branch"
              placement="above"
              portalOwnerId={portalOwnerId}
              onSelect={selectBranch}
              onCreateBranch={openCreateBranch}
              onClose={closeMenu}
              onRetry={refreshBranches}
            />
          </div>
        ) : null}
      </div>

      {branchError && !createBranchOpen && !blockedCheckout ? (
        <div className="newtab-branch-error" role="status">
          {branchError}
        </div>
      ) : null}

      {createBranchOpen ? (
        <ProjectGitCreateBranchModal
          branchNames={branchNames}
          classPrefix="newtab-branch"
          value={newBranchName}
          error={branchError}
          isCreating={isCreatingBranch}
          onChange={setNewBranchName}
          onClose={closeCreateBranch}
          onSubmit={submitCreateBranch}
        />
      ) : null}

      {blockedCheckout && !isCommitModalOpen ? (
        <ProjectGitBlockedCheckoutModal
          branchName={blockedCheckout.branchName}
          classPrefix="newtab-branch"
          error={blockedCheckout.error}
          onClose={closeBlockedCheckout}
          onCommitAndSwitch={openCommitFlow}
        />
      ) : null}

      {blockedCheckout && isCommitModalOpen ? (
        <ProjectGitCommitCheckoutModal
          branchName={blockedCheckout.branchName}
          classPrefix="newtab-branch"
          error={blockedCheckout.error}
          isCommitting={isCommitting}
          commitError={commitError}
          onClose={closeBlockedCheckout}
          onCommit={commitAndSwitchBranch}
        />
      ) : null}

      {worktreePendingArchive ? (
        <ArchiveWorktreeConfirmationModal
          worktreeName={worktreePendingArchive.name}
          onCancel={() => setWorktreePendingArchive(null)}
          onConfirm={handleConfirmArchiveRecentProject}
        />
      ) : null}

      {worktreePendingDelete ? (
        <DeleteArchivedWorktreeConfirmationModal
          worktreeName={worktreePendingDelete.name}
          onCancel={() => setWorktreePendingDelete(null)}
          onConfirm={handleConfirmDeleteArchivedProject}
        />
      ) : null}
    </>
  ) : null

  const worktreeFailureMessage = isWorktreeFailed ? (
    <WorktreeCreationFailure
      key={`${projectAttachment.workspaceId}:${worktreeError}`}
      name={projectTriggerLabel}
      error={worktreeError}
      workspaceId={projectAttachment.workspaceId ?? ''}
      onAction={(payload) => post('chat:worktree-failure-action', payload)}
    />
  ) : null

  const handleSetDefaultBrowserClick = React.useCallback(() => {
    logDefaultBrowserPromptDebug('[internal-chat:default-browser] set-default-click', {
      bridgeReady: Boolean(info),
      internalPageUrl: info?.url ?? null,
      promptState: defaultBrowserPromptState,
    })
    setDefaultBrowserPromptState('pending')
    sendNewtabSetDefaultBrowser(post)
  }, [defaultBrowserPromptState, info, post])

  const composerInputContent = activePlanReply && !asyncQuestion.pending && !pendingPermissionSurface.pendingPermissionItem
    ? (
        <PlanReplyCard
          key={activePlanReply.item.key}
          markdown={activePlanReply.markdown}
          proposal={activePlanReply.proposal}
        />
      )
    : (
        <div ref={cardRef}>
          {isStartSurface && (defaultBrowserPromptState === 'visible' || defaultBrowserPromptState === 'pending') &&
          !isTerminalOpen &&
          !isStartTransitioning ? (
            <section className="newtab-default-browser-prompt" aria-label="Default browser suggestion">
              <div className="newtab-default-browser-copy">
                <span className="newtab-default-browser-copy-full">Radius works best as your default browser</span>
                <span className="newtab-default-browser-copy-compact">Make Radius your default</span>
              </div>
              <div className="newtab-default-browser-actions">
                <button
                  type="button"
                  className="newtab-default-browser-secondary"
                  onClick={handleSetDefaultBrowserClick}
                  disabled={defaultBrowserPromptState === 'pending'}
                >
                  Try for 7 days
                </button>
                <button
                  type="button"
                  className="newtab-default-browser-primary"
                  onClick={handleSetDefaultBrowserClick}
                  disabled={defaultBrowserPromptState === 'pending'}
                >
                  Set default
                </button>
                <button
                  type="button"
                  className="newtab-default-browser-dismiss"
                  onClick={() => setDefaultBrowserPromptState('dismissed')}
                  aria-label="Dismiss default browser suggestion"
                >
                  <X size={16} strokeWidth={1.8} />
                </button>
              </div>
            </section>
          ) : null}
          {worktreeFailureMessage}
          {startComposerProjectControls}
          <ChatComposerCore controller={visibleComposerController} />
        </div>
      )

  const userMessageAdapters = React.useMemo<UserMessageAdapters>(() => ({
    onProviderChange: (provider: string) => modelsForProvider(provider as never),
    onResubmitMessage: async (payload) => {
      const resubmitAttachments = resolveResubmitAttachments(payload)
      debugChatSend('internal-page:resubmit-requested', {
        chatId: resolvedChatId,
        messageIndex: payload.messageIndex,
        action: payload.action,
        combinedTextLength: payload.combinedMessage.length,
        mentionContextCount: payload.body.mentionContexts?.length ?? 0,
        attachmentCount: resubmitAttachments?.length ?? 0,
      })
      const submitted = await submitText(payload.combinedMessage, {
        htmlContent: payload.metadata?.htmlContent,
        attachments: resubmitAttachments,
        quoteAttachments: payload.metadata?.quoteAttachments,
        mentionContexts: payload.body.mentionContexts as MentionContextDescriptor[] | undefined,
        includeComposerAttachments: false,
        clearComposerOnSend: false,
        resubmit: {
          messageIndex: payload.messageIndex,
        },
      })
      if (!submitted) {
        throw new Error('Failed to resubmit edited message')
      }
    },
    resolveAttachmentUrl: (attachment) => {
      if (attachment.id && messageAttachmentPreviewUrls.has(attachment.id)) {
        return messageAttachmentPreviewUrls.get(attachment.id) ?? TRANSPARENT_IMAGE_PLACEHOLDER
      }
      return attachment.absolutePath ?? TRANSPARENT_IMAGE_PLACEHOLDER
    },
  }), [messageAttachmentPreviewUrls, resolvedChatId, submitText])

  const renderUserMessage = React.useCallback(
    (
      entry: UserMessageEntry,
      args: Parameters<typeof BrowserShellUserMessage>[0]['args'],
    ) => (
      <BrowserShellUserMessage
        entry={entry}
        args={args}
        runtime={runtime}
        modelOptions={gatedModelOptions}
        providerConnectionStatus={providerConnectionStatus}
        refreshConnectionStatus={() => {}}
        workspacePath={context?.identity.cwdPath}
        adapters={userMessageAdapters}
      />
    ),
    [
      context?.identity.cwdPath,
      gatedModelOptions,
      providerConnectionStatus,
      runtime,
      userMessageAdapters,
    ],
  )

  const renderAgentItem = React.useCallback(
    (item: AgentEventItem, isLast: boolean) => (
      <AgentItemRenderer item={item} isStreaming={isLast} />
    ),
    [],
  )


  const shouldRenderStartOverlay = isStartSurface || isStartTransitioning
  // Boot-shell hydration path: the app mounts behind the boot shell's still
  // frame, so the start screen must render settled — no logo float-in — or
  // the entrance animation replays over an already-settled page. The ref
  // clears once this hydration start overlay unmounts, so a genuine in-app
  // return to the start surface animates as before.
  const suppressStartEntranceRef = React.useRef(!isPrelaunchBootShellDismissed())
  React.useEffect(() => {
    if (!shouldRenderStartOverlay) suppressStartEntranceRef.current = false
  }, [shouldRenderStartOverlay])
  const startScreenSettled = suppressStartEntranceRef.current && !isStartTransitioning
  const startScreenContent = shouldRenderStartOverlay ? (
    <div
      className={
        isStartTransitioning
          ? 'internal-chat-start-screen internal-chat-start-screen--exiting'
          : startScreenSettled
            ? 'internal-chat-start-screen internal-chat-start-screen--settled'
            : 'internal-chat-start-screen'
      }
    >
      <div className="internal-chat-start-greeting">
        {!hasAttachedProject && <RadiusLogoMark className="internal-chat-start-logo" />}
        <h1>{hasAttachedProject ? <>What should we build in <button
          ref={greetingProjectTriggerRef}
          type="button"
          onClick={() => toggleMenu('greeting-project')}
          aria-expanded={activeMenu === 'greeting-project'}
          aria-haspopup="menu"
          disabled={isWorktreeCreating}
        >{projectTriggerLabel}</button>?</> : 'What can I help you with?'}</h1>
      </div>
    </div>
  ) : null

  const messagesContent = (
    <AsyncQuestionProvider value={asyncQuestion.controls}>
    <CitationSourceProvider sources={citationSources}>
      <ChatScrollableTranscript<UserMessageEntry>
        userMessageEntries={userMessageEntries}
        agentRunEntries={visibleTranscriptAgentRuns}
        modelChangeEvents={modelChangeEvents}
        renderUserMessage={renderUserMessage}
        renderAgentItem={renderAgentItem}
        isStreaming={transcriptIsStreaming}
        isAwaitingAgentEvent={
          isStreaming
          && (
            transcriptAgentRuns.length === 0
            || transcriptAgentRuns[transcriptAgentRuns.length - 1].items.length === 0
          )
        }
        sessionLifecycle={isStartTransitioning ? {
          phase: 'submitted',
          activeTurnIndex: userMessageEntries[0]?.turnIndex ?? 0,
        } : undefined}
        visualStyle="inline-start"
        stickyUserMessage={false}
        onReviewFileChanges={canOpenReviewDiff ? handleReviewFileChanges : undefined}
        suppressAgentRunCopyButton={Boolean(activePlanReply)}
        suppressEmptyState
        scrollToBottomOnMount={transcriptFollowsBottom}
        containOffscreenTurnGroups={false}
        virtualizeTurnGroups={transcriptVirtualization}
      />
    </CitationSourceProvider>
    </AsyncQuestionProvider>
  )
  const surfaceMessagesContent = (
    <>
      {isResolvingExistingChat ? <InternalPageLoading kind="chat" /> : messagesContent}
      {startScreenContent}
    </>
  )

  const fileInput = (
    <input
      ref={fileInputRef}
      type="file"
      aria-label="Attach files"
      accept={ACCEPTED_BROWSER_SHELL_ATTACHMENT_TYPES}
      multiple
      className="hidden"
      onChange={(event) => {
        attachments.addFiles(event.currentTarget.files ?? [], 'file-picker')
        event.currentTarget.value = ''
      }}
    />
  )

  const chatLayoutStyle = React.useMemo(
    () => buildChatSurfaceAccentStyle(profileColorHex),
    [profileColorHex],
  )

  if (state?.exists === false && showMissingChat) {
    return (
      <main className="flex h-full min-h-0 items-center justify-center bg-[var(--chat-canvas,var(--theme-bg-primary,#fff))] text-sm text-neutral-500">
        Chat not found
      </main>
    )
  }

  return (
    <ChatSurfaceCore
      controller={{
        className: isStartSurface
          ? 'internal-chat-surface internal-chat-surface--start'
          : 'internal-chat-surface',
        style: chatLayoutStyle,
        presentation: 'fullscreen',
        bottomDockHeight: shouldReserveTerminalDockSpace ? terminalHeightPx : 0,
        bottomDockOpen: shouldReserveTerminalDockSpace,
        bottomDockResizing: shouldReserveTerminalDockSpace && isTerminalResizing,
        bottomDock: canRenderTerminalDock ? (
          // Lazy chunk: mounts a tick after hydration (invisible — the dock
          // renders closed) and keeps xterm out of the main chat-app chunk.
          <React.Suspense fallback={null}>
          <ProjectTerminalDock
            ref={terminalDockRef}
            allowHomeDirectory
            browserTabId={typeof browserTabId === 'number' ? browserTabId : undefined}
            conversationId={terminalConversationId}
            focusRequestId={terminalFocusRequestId}
            height={terminalHeightPx}
            isOpen={isTerminalOpen}
            onClose={closeTerminalAndFocusChatInput}
            onHeightChange={setTerminalHeightPx}
            onResizeStateChange={setIsTerminalResizing}
            onOpenTerminalInSplit={(terminalInstanceId, options) => {
              sendChatSurfaceOpenUrlInSplit(
                post,
                buildRadiusCoreTerminalPopoutPageUrl({
                  scopeId: terminalScopeId,
                  conversationId: terminalConversationId,
                  terminalInstanceId,
                  projectPath,
                  projectLabel,
                  allowHomeDirectory: true,
                  terminalTabs: options?.terminalTabs,
                  transferTerminalTabs: options?.transferTerminalTabs,
                }),
              )
            }}
            onTerminalFocusChange={handleTerminalFocusChange}
            projectLabel={projectLabel}
            projectPath={projectPath}
            scopeId={terminalScopeId}
          />
          </React.Suspense>
        ) : null,
        compactInputGap: Boolean(activePlanReply),
        messagesContent: surfaceMessagesContent,
        textSelectionActions: {
          onAddToChat: handleAddSelectionToChat,
          onAskInSideChat: handleAskSelectionInSideChat,
        },
        permissionBanner: null,
        authFallbackBanner: null,
        errorBanner: startSubmitError ? (
          <FirstChatSubmitErrorBanner
            error={visibleError?.message ?? null}
            onRetry={handleErrorRetry}
            onDismiss={() => setDismissedErrorMessage(startSubmitError)}
          />
        ) : (
          <BrowserShellChatErrorBanner
            error={visibleError}
            onRetry={handleErrorRetry}
            onDismiss={() => setDismissedErrorMessage(visibleError?.message ?? null)}
          />
        ),
        inputShellRef,
        isDragOver: attachments.isDragOver,
        dragHandlers: capabilities.images === false
          ? undefined
          : {
              onDragEnterCapture: attachments.handleDragEnter,
              onDragOverCapture: attachments.handleDragOver,
              onDragLeaveCapture: attachments.handleDragLeave,
              onDropCapture: attachments.handleDrop,
            },
        fileInput,
        fadeOutContent: false,
        inputContent: composerInputContent,
        subagents: { runs: transcriptAgentRuns, read: readInternalPageSubagents },
        toolHost: {
          conversationId: resolvedChatId ?? undefined,
          onVisualizationFollowUp: async prompt => {
            if (isStreaming) throw new Error('Wait for the current response to finish before sending a follow-up.')
            const accepted = await submitContent({ text: prompt, html: '' }, { includeComposerAttachments: false, clearComposerOnSend: false })
            if (!accepted) throw new Error('The follow-up was not sent. Check the chat status and try again.')
          },
          isStreaming,
          browserTabs: context?.openBrowserTabs,
          workspacePath: projectPath ?? context?.identity.cwdPath,
          onPlanReply: handlePlanReply,
          onOpenLink: handleOpenLink,
        },
      }}
    />
  )
}

const emptySubagentRuns: AgentRunEntry[] = []

function SubagentInternalPage({ route }: { route: SubagentPageRoute }) {
  const { post } = useContentViewPage(CHAT_PAGE, {
    'theme:changed': applyInternalPageAppearance,
    'profiles:updated': ({ offTheRecord }) => applyInternalPagePrivateState(offTheRecord === true),
  })
  const openLink = React.useCallback((target: ChatLinkNavigationTarget) => {
    const api = getRadiusCoreChatApi()
    const command: ChatPageCommand = { type: 'open-link', target }
    if (api) api.sendCommand(command)
    else post('chat:command', command)
  }, [post])
  React.useEffect(() => { document.title = route.threadId ? `Subagent — ${route.name}` : 'Subagents' }, [route.name, route.threadId])
  return <BrowserShellToolHostProvider conversationId={route.conversationId} isStreaming={false} onOpenLink={openLink}>
    <SubagentWorkspace conversationId={route.conversationId} runs={emptySubagentRuns} read={readInternalPageSubagents}
      isStreaming={false} page={route}
      renderDetail={detail => <SubagentChatSurface key={`${route.conversationId}:${detail.threadId}`}
        conversationId={route.conversationId} detail={detail} send={sendInternalPageSubagentMessage} />}
      onOpen={(threadId, name) => openLink({ kind: 'internal-split', url: buildSubagentPageUrl(route.conversationId, threadId, name) })}
      onBack={() => { window.location.href = buildSubagentPageUrl(route.conversationId, null) }} />
  </BrowserShellToolHostProvider>
}

function ChatPageRoot() {
  const [chatId, setChatId] = React.useState(() => parseChatPageUrl(window.location.href))
  const [subagentRoute, setSubagentRoute] = React.useState(() => parseSubagentPageUrl(window.location.href))
  const [surfaceId, setSurfaceId] = React.useState(() => {
    try {
      return new URL(window.location.href).searchParams.get('surfaceId')?.trim() || null
    } catch {
      return null
    }
  })
  const [isBenchmarkMode, setIsBenchmarkMode] = React.useState(() => isChatRenderBenchmarkMode())

  React.useEffect(() => {
    const handleRouteReplaced = (event: Event) => {
      const detail = (event as CustomEvent<{ chatId?: string | null; url?: string }>).detail
      const rawUrl = detail?.url ?? window.location.href
      setSubagentRoute(parseSubagentPageUrl(rawUrl))
      setIsBenchmarkMode(isChatRenderBenchmarkMode(rawUrl))
      const nextChatId = detail?.chatId?.trim() || parseChatPageUrl(rawUrl)
      setChatId(nextChatId)
      try {
        setSurfaceId(new URL(rawUrl).searchParams.get('surfaceId')?.trim() || null)
      } catch {
        setSurfaceId(null)
      }
    }

    window.addEventListener(CHAT_ROUTE_REPLACED_EVENT, handleRouteReplaced)
    window.addEventListener('popstate', handleRouteReplaced)
    return () => {
      window.removeEventListener(CHAT_ROUTE_REPLACED_EVENT, handleRouteReplaced)
      window.removeEventListener('popstate', handleRouteReplaced)
    }
  }, [])

  React.useLayoutEffect(() => {
    document.documentElement.dataset.page = 'chat'
    if (surfaceId) document.documentElement.dataset.chatSurfaceId = surfaceId
    else delete document.documentElement.dataset.chatSurfaceId
  }, [surfaceId])

  if (isBenchmarkMode) {
    return (
      <React.Suspense fallback={null}>
        <ChatRenderBenchmarkPage />
      </React.Suspense>
    )
  }

  if (subagentRoute) return <SubagentInternalPage key={`${subagentRoute.conversationId}:${subagentRoute.threadId}`} route={subagentRoute} />
  return <ChatInternalPage chatId={chatId} surfaceId={surfaceId} />
}

const appElement = document.getElementById('app')
if (!appElement) {
  throw new Error('Missing #app root for chat internal page')
}

createRoot(appElement).render(
  <React.StrictMode>
    <BrowserShortcutsProvider>
      <SentryErrorBoundary boundaryName="internal-page-chat">
        <ChatPageRoot />
      </SentryErrorBoundary>
    </BrowserShortcutsProvider>
  </React.StrictMode>,
)

// Warm the lazily split chunks once the page is idle so the first user
// action that needs them (opening the terminal dock) never waits on a fetch.
// The benchmark page is intentionally not warmed — it is dev/CI-only.
const warmDeferredChatChunks = () => {
  void import('@renderer/features/terminal/project-terminal-dock')
}
if (typeof window.requestIdleCallback === 'function') {
  window.requestIdleCallback(() => warmDeferredChatChunks(), { timeout: 2000 })
} else {
  window.setTimeout(warmDeferredChatChunks, 1000)
}
