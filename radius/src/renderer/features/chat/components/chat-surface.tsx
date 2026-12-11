import { useComposerKeybindings } from '@renderer/features/chat/runtime/use-composer-keybindings'
import { useChatModelFavorites } from '@renderer/features/chat/runtime/use-chat-model-favorites'
import { useAsyncQuestionFlow } from './use-async-question-flow'
import { AgentBrowserPip } from '@renderer/features/browser-harness/agent-browser-pip'
import { CloudVmPip } from '@renderer/features/cloud-vm/cloud-vm-pip'
import * as React from 'react'
import {
  getBrowserFocusIntent,
  isCurrentBrowserFocusIntent,
  requestBrowserFocus,
  subscribeBrowserFocusIntent,
} from '@renderer/features/navigation/lib/browser-focus-intent'
import { Plus } from 'lucide-react'

import type {
  BrowserChatPageAttachmentSnapshot,
  ChatAttachment,
  ChatMessage,
  MentionContextDescriptor,
} from '@inspector/contracts'
import type {
  ChatInputModelSelection,
  ChatInputPromptHistoryEntry,
  PageReferenceLike,
} from '@inspector/chat-ui'
import type { BrowserShellChatEditorHandle } from '@renderer/features/chat/host/types'

// Tree-shaking via the chat-ui public surface (root barrel + per-area
// subpaths). The heavy transitive deps (syntax highlighter, diffs) only
// load when the importing module actually pulls a tool view.
import {
  ChatInput,
  ChatScrollableTranscript,
  type ChatFileChangeSummaryActionContext,
  type ChatInputQueuedMessage,
  type ChatScrollableTranscriptUserMessageRenderArgs,
} from '@inspector/chat-ui'
import { AsyncQuestionProvider, PermissionApprovalCard, PlanReplyCard, QuestionPromptCard, type ToolHostContextValue } from '@inspector/chat-ui/tools'
import {
  BackgroundTasksStrip,
  type BackgroundTaskStripEntry,
} from '@inspector/chat-ui/agent-items'

import {
  useChatConversations,
  type ActiveConversationIdentity,
} from '@renderer/features/chat/context/chat-conversations-context'
import {
  useBrowserShellChatHost,
  useChatHostActions,
} from '@renderer/features/chat/host/browser-shell-chat-host'
import { useBrowserShellChatSession } from '@renderer/features/chat/host/hooks/use-browser-shell-chat-session'
import { useAgentAuthStatuses } from '@renderer/features/chat/host/hooks/use-agent-auth-statuses'
import { useChatAuthFallback } from '@renderer/features/chat/host/hooks/use-chat-auth-fallback'
import { useChatErrorRetry } from '@renderer/features/chat/host/hooks/use-chat-error-retry'
import { useChatSend, type PreparedChatSend } from '@renderer/features/chat/host/hooks/use-chat-send'
import {
  deliverConnectHeldSend,
  heldSendOwnsDraft,
  useAgentConnectGate,
  type AgentConnectGate,
} from '@renderer/features/chat/hooks/use-agent-connect-gate'
import {
  useStaleResumeGate,
  type StaleResumeGate,
} from '@renderer/features/chat/hooks/use-stale-resume-gate'
import {
  createChatBackgroundTasksRegistry,
  useChatBackgroundTasks,
} from '@renderer/features/chat/hooks/use-chat-background-tasks'
import { BrowserShellStreamingSessionService } from '@renderer/features/chat/host/browser-shell-streaming-session'
import { browserShellQueuedMessagesStore } from '@renderer/features/chat/host/browser-shell-queued-messages-store'
import { chatSteerBlockReason } from '@renderer/features/chat/host/chat-steer-policy'
import { useDraftInput } from '@renderer/features/chat/host/hooks/use-draft-input'
import {
  createChatSurfaceQuoteAttachment,
  mergeQuoteAttachmentsIntoFeature,
  type ChatSurfaceQuoteAttachment,
} from '@renderer/features/chat/host/chat-surface-quote-attachments'
import { useEnsureRuntimeProvider } from '@renderer/features/chat/host/hooks/use-ensure-runtime-provider'
import { useFaviconStreamingTransition } from '@renderer/features/chat/host/hooks/use-favicon-streaming-transition'
import { usePendingSeedDispatch } from '@renderer/features/chat/host/hooks/use-pending-seed-dispatch'
import { useUserMessageAdapters } from '@renderer/features/chat/host/hooks/use-user-message-adapters'
import { debugHarnessSelection } from '@renderer/features/chat/debug/harness-selection-debug-log'
import { maybeGenerateConversationTitle } from '@renderer/features/chat/services/chat-title-service'
import { createBrowserShellChatInputExtensions } from '@renderer/features/chat/input/browser-shell-chat-input-extensions'
import { exitBrowserShellComposerSuggestions } from '@renderer/features/chat/input/browser-shell-editor-suggestions'
import { type BrowserShellMentionTab } from '@renderer/features/chat/input/browser-shell-mention-tabs'
import { isBrowserShellSkillSuggestionSendBlocked } from '@renderer/features/chat/input/browser-shell-skill-suggestion'
import { browserTabMentionPluginKey } from '@renderer/features/chat/input/browser-shell-tab-mention-suggestion'
import {
  chatModeOptionsForProvider,
  clampPermissionModeForRuntimeProvider,
  clampRuntimeIntelligenceLevelForRuntimeModel,
  clampRuntimeSpeedForRuntimeModel,
  intelligenceOptionsForRuntimeModel,
  isRuntimeProvider,
  modelGroupsForRuntimeModel,
  modelGroupsWithProviderConnectionStatus,
  modelOptionsWithProviderConnectionStatus,
  modelsForRuntimeModel,
  providerForRuntimeModel,
  runtimeModelForProvider,
  modelPickerIdForRuntimeModel,
  shouldShowIntelligenceControlForRuntimeModel,
  speedOptionsForRuntimeModel,
  useRuntimeProviderCatalogsVersion,
} from '@renderer/features/chat/runtime/browser-shell-runtime-providers'
import {
  ACCEPTED_BROWSER_SHELL_ATTACHMENT_TYPES,
  buildChatInputAttachmentFeature,
  useBrowserShellImageAttachments,
  useBrowserShellMessageAttachmentPreviews,
} from '@renderer/features/chat/input/browser-shell-image-attachments'
import {
  browserTabIdFromPageAttachmentId,
  isPageAttachmentId,
  useBrowserShellPageAttachment,
} from '@renderer/features/chat/input/browser-shell-page-attachment'
import {
  buildMentionedTabAttachmentItems,
  isMentionedTabAttachmentId,
  removeMentionedTabFromEditor,
} from '@renderer/features/chat/input/browser-shell-mentioned-tab-attachments'
import { mergeAttachmentItems } from '@renderer/features/chat/input/merge-attachment-items'
import { useDocumentPasteWithin } from '@renderer/shared/hooks/use-document-paste-within'
import { useLatestRef } from '@renderer/shared/hooks/use-latest-ref'
import {
  useTabsBar,
  useTabsFrameActions,
} from '@renderer/features/tabs/context/tabs-context-state'
import { setProjectGitDiffTabStatsFromFiles } from '@renderer/features/tabs/state/project-git-diff-tab-stats-store'
import {
  DEFAULT_CHAT_CHROME_TITLE,
  getBrowserTabChromeTitle,
} from '@renderer/features/tabs/lib/browser-tab-title'
import { useCurrentProfile } from '@renderer/features/profiles/hooks/use-current-profile'
import { resolveProfileColor } from '@shared/profiles/palette'
import {
  buildRadiusCoreProjectGitDiffPageUrl,
  buildRadiusCoreTerminalPopoutPageUrl,
} from '@shared/internal-pages/urls'
import { isChatPageUrl, parseChatPageUrl } from '@shared/chat/chat-url'
import {
  isPiCodexIntelligenceLevel,
  isPiCodexSpeed,
} from '@shared/pi/codex-runtime-settings'
import {
  getPiRuntimeModelOption,
} from '@shared/pi/codex-models'
import { isBrowserShellPermissionMode } from '@shared/chat/agent-permission-settings'
import {
  resolveBrowserShellRuntimeSelection,
  resolveInitialRuntimeSelection,
} from '@renderer/features/chat/runtime/browser-shell-runtime-selection'
import { rendererChatRuntimeService } from '@renderer/features/chat/host/renderer-chat-runtime-service'
import type { BrowserShellRuntimeSelection } from '@shared/chat/contracts'
import { useSettingsPreferencesSnapshot } from '@renderer/features/settings/hooks/use-settings-preferences-snapshot'
import { resolveChatReviewDiffTarget } from '@shared/chat/review-diff-target'
import type { ProjectTerminalSplitOptions } from '@renderer/features/terminal/project-terminal-dock'
import { useChatProjectTerminalDock } from '@renderer/features/chat/hooks/use-chat-project-terminal-dock'
import { derivePlanProgressState } from '@renderer/features/chat/plan-progress/plan-progress-model'
import { PlanProgressActivity } from '@renderer/features/chat/plan-progress/plan-progress-pill'

// The terminal dock (xterm + addons + framer-motion) renders closed until the
// user opens it, so it loads as its own lazy chunk instead of weighing down
// every chat surface's initial bundle (notably the radius-core chat page, where
// parse time is the newtab's first-paint budget). Usages wrap it in
// <React.Suspense fallback={null}> — invisible while closed.
const ProjectTerminalDock = React.lazy(async () => ({
  default: (await import('@renderer/features/terminal/project-terminal-dock')).ProjectTerminalDock,
}))
import { debugChatReviewDiff, warnChatReviewDiff } from '@renderer/features/chat/debug/chat-review-diff-debug-log'
import { postReviewDiffTurnFilesToSplit } from '@renderer/features/tabs/internal-pages/post-review-diff-turn-files'

import { AgentItemRenderer } from './agent-item-renderer'
import { CitationSourceProvider } from './citation-source-context'
import { useConversationSources } from './use-conversation-sources'
import { AgentConnectBanner } from './agent-connect-banner'
import { AuthFallbackBanner } from './auth-fallback-banner'
import { BrowserShellToolHostProvider } from './browser-shell-tool-host-provider'
import { SubagentWorkspace, type SubagentWorkspaceProps } from '@inspector/chat-ui/tools'
import { buildSubagentPageUrl } from '@shared/chat/chat-url'
import type { BrowserActivityFaviconTab } from './browser-activity-favicon'
import { ChatLinkNavigationBoundary } from './chat-link-navigation-boundary'
import { ChatBranchDropdown, type ChatBranchProjectGitClient } from './chat-branch-dropdown'
import { ChatMachineDropdown } from './chat-machine-dropdown'
import { ChatTextSelectionToolbar } from './chat-text-selection-toolbar'
import { BrowserShellUserMessage } from './browser-shell-user-message'
import { BrowserShellChatErrorBanner } from './chat-error-banner'
import { ChatSurfaceLayout } from './chat-surface-layout'
import {
  buildChatSurfaceAccentStyle,
  buildChatInputPromptHistoryEntries,
  buildModelChangeEvents,
  buildPendingPermissionSurface,
  buildUserMessageEntryRecords,
  buildProviderConnectionStatus,
  canSteerActiveAgentRuns,
  type UserMessageEntryRecord,
} from './chat-surface.helpers'
import { usePlanReplyFlow } from './use-plan-reply-flow'
import { useSyntheticMarkdownStreamDebug } from './synthetic-markdown-stream-debug'
import type { ChatLinkNavigationTarget } from '@shared/chat/link-navigation'

type BrowserShellTabMentionEditorHandle = BrowserShellChatEditorHandle & {
  state?: Parameters<typeof browserTabMentionPluginKey.getState>[0]
}

type BrowserShellRichEditorHandle = BrowserShellChatEditorHandle & {
  view?: { dom?: HTMLElement; focus?: () => void }
  commands?: {
    setContent?: (content: string, options?: { emitUpdate?: boolean }) => boolean
    focus?: (position?: 'start' | 'end' | number) => boolean
  }
}

function clearSubmittedComposerEditorContent(
  editorRef: React.RefObject<BrowserShellChatEditorHandle | null>,
): void {
  const editor = editorRef.current as BrowserShellRichEditorHandle | null
  exitBrowserShellComposerSuggestions(editor)
  editor?.commands?.setContent?.('', { emitUpdate: false })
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
    .map((block) => block.trim())
    .filter(Boolean)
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

function getPreparedImageAttachments(prepared: PreparedChatSend): ChatAttachment[] {
  return prepared.body.attachments
    ?? prepared.metadata?.attachments
    ?? prepared.body.imageAttachments
    ?? prepared.metadata?.imageAttachments
    ?? []
}

function isMentionableBrowserTabUrl(rawUrl: string | undefined): boolean {
  const url = rawUrl?.trim()
  return Boolean(url)
}

const MAX_ATTACHED_CHAT_PAGE_MESSAGES = 40

function browserTabIdFromPageReference(reference: PageReferenceLike): number | null {
  const match = /^tab:(\d+)$/.exec(reference.id)
  if (!match) return null
  const tabId = Number(match[1])
  return Number.isFinite(tabId) ? tabId : null
}

function textFromChatMessage(message: ChatMessage): string {
  return message.parts
    .flatMap((part) => {
      if (!part || typeof part !== 'object') return []
      const record = part as { type?: unknown; text?: unknown }
      return record.type === 'text' && typeof record.text === 'string' ? [record.text] : []
    })
    .join('\n')
    .trim()
}

function sanitizeAttachedChatMessage(message: ChatMessage): ChatMessage | null {
  if (message.role !== 'user' && message.role !== 'assistant') return null
  const text = textFromChatMessage(message)
  if (!text) return null
  return {
    id: message.id,
    role: message.role,
    parts: [{ type: 'text', text }],
    ...(message.metadata?.createdAt ? { metadata: { createdAt: message.metadata.createdAt } } : {}),
    ...(message.createdAt ? { createdAt: message.createdAt } : {}),
  }
}

function queuedMessageReferencesCurrentTab(
  prepared: PreparedChatSend,
  browserTabId: number | null | undefined,
): boolean {
  if (browserTabId == null) return false

  const bareTabId = String(browserTabId)
  const tokenTabId = `tab:${bareTabId}`
  const rawPageReferences = prepared.metadata?.pageReferences
  if (
    Array.isArray(rawPageReferences) &&
    rawPageReferences.some((reference) => {
      if (!reference || typeof reference !== 'object') return false
      const record = reference as { id?: unknown; tabId?: unknown }
      return record.id === tokenTabId ||
        record.id === bareTabId ||
        record.tabId === tokenTabId ||
        record.tabId === bareTabId
    })
  ) {
    return true
  }

  if (
    prepared.body.attachedPages?.some((page) =>
      page.tabId === tokenTabId ||
      page.tabId === bareTabId ||
      page.id === tokenTabId ||
      page.id === bareTabId,
    )
  ) {
    return true
  }

  return Boolean(
    prepared.body.tabAttachments?.some((attachment) => {
      const ids = [
        attachment.tabId,
        ...attachment.tabIds,
      ].filter((id): id is string => typeof id === 'string')
      return ids.includes(bareTabId) || ids.includes(tokenTabId)
    }),
  )
}

import { BROWSER_SHELL_CHAT_PERMISSION_OPTIONS, permissionOptionsForRuntimeProvider } from '@renderer/features/chat/runtime/permission-options'

export { BROWSER_SHELL_CHAT_PERMISSION_OPTIONS }

const BACKGROUND_CHAT_RENDER_WINDOW_TURNS = 8
const BACKGROUND_CHAT_AGENT_PLACEHOLDER_MIN_HEIGHT = '10rem'
// Foreground (visible) chats also cap how many turn groups are mounted at once.
// A long transcript otherwise mounts every turn's DOM/markdown/tool payloads,
// which drives the renderer's V8 pointer-compression cage to exhaustion and
// crashes the window. Older turns stay reachable via a "show earlier" control
// (lazy-load) and remain on disk in the session JSONL.
const FOREGROUND_CHAT_RENDER_WINDOW_TURNS = 30
const FOREGROUND_CHAT_SHOW_EARLIER_BATCH_TURNS = 20
const VISIBLE_CHAT_INITIAL_AGENT_TAIL_TURNS = 12
const VISIBLE_CHAT_DEFERRED_AGENT_BATCH_SIZE = 4
const VISIBLE_CHAT_DEFERRED_AGENT_BATCH_DELAY_MS = 80

function isDebugRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function debugString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

function summarizeAgentRunForReviewDebug(run: unknown): Record<string, unknown> | null {
  if (!isDebugRecord(run)) return null
  const items = Array.isArray(run.items) ? run.items : []
  const itemKinds: string[] = []
  const toolStatuses: string[] = []
  let assistantTextSegments = 0
  let finalAssistantTextSegments = 0
  let toolItems = 0
  let fileLikeToolItems = 0

  const visitItem = (item: unknown): void => {
    if (!isDebugRecord(item)) return
    const kind = debugString(item.kind) ?? 'unknown'
    if (itemKinds.length < 20) itemKinds.push(kind)

    if (kind === 'assistant') {
      const text = debugString(item.text)
      if (text) assistantTextSegments += 1
      if (item.isFinal === true && text) finalAssistantTextSegments += 1
    }

    if (kind === 'tool') {
      toolItems += 1
      const toolName = debugString(item.toolName)
      const label = debugString(item.label)
      const status = debugString(item.status)
      if (status && toolStatuses.length < 20) toolStatuses.push(status)
      if (/(edit|write|patch|replace|file)/i.test(`${toolName ?? ''} ${label ?? ''}`)) {
        fileLikeToolItems += 1
      }
    }

    if (Array.isArray(item.items)) {
      item.items.forEach(visitItem)
    }
  }

  items.forEach(visitItem)

  return {
    runId: debugString(run.runId),
    turnId: debugString(run.turnId),
    itemCount: items.length,
    itemKinds,
    assistantTextSegments,
    finalAssistantTextSegments,
    toolItems,
    fileLikeToolItems,
    toolStatuses,
  }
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
  return React.useSyncExternalStore(subscribeDocumentVisible, getDocumentVisible, () => true)
}

interface ChatSurfaceProps {
  className?: string
  conversationIdentity?: ActiveConversationIdentity | null
  fadeOutContent?: boolean
  presentation?: 'default' | 'fullscreen'
  scrollToBottomOnMount?: boolean
  showBranchControls?: boolean
  surfaceId?: string
}

export function ChatSurface({
  className,
  conversationIdentity,
  fadeOutContent = false,
  presentation = 'default',
  scrollToBottomOnMount = true,
  showBranchControls = true,
  surfaceId,
}: ChatSurfaceProps) {
  return (
    <ShellChatSurfaceAdapter
      className={className}
      conversationIdentity={conversationIdentity}
      fadeOutContent={fadeOutContent}
      presentation={presentation}
      scrollToBottomOnMount={scrollToBottomOnMount}
      showBranchControls={showBranchControls}
      surfaceId={surfaceId}
    />
  )
}

export function ShellChatSurfaceAdapter({
  className,
  conversationIdentity,
  fadeOutContent = false,
  presentation = 'default',
  scrollToBottomOnMount = true,
  showBranchControls = true,
  surfaceId,
}: ChatSurfaceProps) {
  const { activeConversation } = useChatConversations()
  const resolvedConversation = conversationIdentity ?? activeConversation

  if (!resolvedConversation) {
    return null
  }

  return (
    <ShellChatSurfaceControllerHost
      controller={{
        activeConversation: resolvedConversation,
        className,
        fadeOutContent,
        presentation,
        scrollToBottomOnMount,
        showBranchControls,
        surfaceId,
      }}
    />
  )
}

interface ShellChatSurfaceController {
  activeConversation: ActiveConversationIdentity
  className?: string
  fadeOutContent: boolean
  presentation: 'default' | 'fullscreen'
  scrollToBottomOnMount: boolean
  showBranchControls: boolean
  surfaceId?: string
}

const readBrowserShellSubagents: SubagentWorkspaceProps['read'] = request => window.browserShell.chatSubagentsGet(request)

const browserShellBackgroundTasksRegistry = createChatBackgroundTasksRegistry({
  getTasks: (conversationId) => window.browserShell.chatBackgroundTasksGet({ conversationId }),
  subscribe: (listener) => window.browserShell.onChatBackgroundTasksChanged(listener),
})

export function ChatSurfaceCore({
  controller,
}: {
  controller: ChatSurfaceController
}) {
  const messagesContent = controller.textSelectionActions
    ? (
        <ChatTextSelectionToolbar
          onAddToChat={controller.textSelectionActions.onAddToChat}
          onAskInSideChat={controller.textSelectionActions.onAskInSideChat}
        >
          {controller.messagesContent}
        </ChatTextSelectionToolbar>
      )
    : controller.messagesContent

  const surface = (<ChatSurfaceLayout
        className={controller.className}
        style={controller.style}
        presentation={controller.presentation}
        bottomDockHeight={controller.bottomDockHeight}
        bottomDockOpen={controller.bottomDockOpen}
        bottomDockResizing={controller.bottomDockResizing}
        bottomDock={controller.bottomDock}
        compactInputGap={controller.compactInputGap}
        messagesContent={(
          <ChatLinkNavigationBoundary>
            {messagesContent}
          </ChatLinkNavigationBoundary>
        )}
        permissionBanner={controller.permissionBanner}
        transcriptOverlay={(
          <>
            <AgentBrowserPip conversationId={controller.toolHost.conversationId} />
            <CloudVmPip conversationId={controller.toolHost.conversationId} />
          </>
        )}
        authFallbackBanner={controller.authFallbackBanner}
        errorBanner={controller.errorBanner}
        inputShellRef={controller.inputShellRef}
        isDragOver={controller.isDragOver}
        dragHandlers={controller.dragHandlers}
        fileInput={controller.fileInput}
        fadeOutContent={controller.fadeOutContent}
        inputContent={controller.inputContent}
      />
  )

  return (
    <BrowserShellToolHostProvider
      conversationId={controller.toolHost.conversationId}
      onVisualizationFollowUp={controller.toolHost.onVisualizationFollowUp}
      isStreaming={controller.toolHost.isStreaming}
      browserTabs={controller.toolHost.browserTabs}
      workspacePath={controller.toolHost.workspacePath}
      onPlanReply={controller.toolHost.onPlanReply}
      onOpenLink={controller.toolHost.onOpenLink}
    >
      {controller.subagents ? (
        // Keep the parent surface mounted when the first receipt assigns its
        // conversation. Adding/keying this wrapper then replays the message
        // and Thinking entrances and replaces the user's editor.
        <SubagentWorkspace
          conversationId={controller.toolHost.conversationId ?? null} runs={controller.subagents.runs}
          read={controller.subagents.read} isStreaming={controller.toolHost.isStreaming}
          onOpen={(threadId, name) => {
            const { conversationId, onOpenLink } = controller.toolHost
            if (!conversationId || !onOpenLink) throw new Error('The chat tab is unavailable.')
            return onOpenLink({ kind: 'internal-split', url: buildSubagentPageUrl(conversationId, threadId, name) })
          }}>
          {surface}
        </SubagentWorkspace>
      ) : surface}
    </BrowserShellToolHostProvider>
  )
}

interface ChatSurfaceDragHandlers {
  onDragEnterCapture?: React.DragEventHandler<HTMLDivElement>
  onDragOverCapture?: React.DragEventHandler<HTMLDivElement>
  onDragLeaveCapture?: React.DragEventHandler<HTMLDivElement>
  onDropCapture?: React.DragEventHandler<HTMLDivElement>
}

export interface ChatSurfaceController {
  className?: string
  style: React.CSSProperties
  presentation: 'default' | 'fullscreen'
  bottomDockHeight: number
  bottomDockOpen: boolean
  bottomDockResizing: boolean
  bottomDock: React.ReactNode
  compactInputGap: boolean
  messagesContent: React.ReactNode
  textSelectionActions?: {
    onAddToChat: (text: string) => void
    onAskInSideChat?: (text: string) => void
  }
  permissionBanner: React.ReactNode
  authFallbackBanner: React.ReactNode
  errorBanner: React.ReactNode
  inputShellRef: React.Ref<HTMLDivElement>
  isDragOver: boolean
  dragHandlers?: ChatSurfaceDragHandlers
  fileInput: React.ReactNode
  fadeOutContent: boolean
  inputContent: React.ReactNode
  subagents?: Pick<SubagentWorkspaceProps, 'runs' | 'read'>
  toolHost: {
    conversationId?: string
    onVisualizationFollowUp?: (prompt: string) => void | Promise<unknown>
    isStreaming: boolean
    browserTabs?: readonly BrowserActivityFaviconTab[]
    workspacePath?: string
    onPlanReply?: ToolHostContextValue['onPlanReply']
    onOpenLink?: (target: ChatLinkNavigationTarget) => void | Promise<unknown>
  }
}

function ShellChatSurfaceControllerHost({
  controller,
}: {
  controller: ShellChatSurfaceController
}) {
  const {
    activeConversation,
    className,
    fadeOutContent,
    presentation,
    scrollToBottomOnMount,
    showBranchControls,
    surfaceId,
  } = controller
  const host = useBrowserShellChatHost()
  const hostActions = useChatHostActions()
  const pendingSeed = host.pendingSeedByBrowserTabId[activeConversation.browserTabId] ?? null
  const pendingSeedMentionContexts = host.pendingSeedMentionContextsByBrowserTabId[activeConversation.browserTabId] ?? []
  const pendingSeedHtmlContent = host.pendingSeedHtmlContentByBrowserTabId[activeConversation.browserTabId]
  const pendingSeedImageAttachments = host.pendingSeedImageAttachmentsByBrowserTabId[activeConversation.browserTabId] ?? []
  const resolvedSurfaceId = surfaceId ?? `chat-page:${activeConversation.browserTabId}`
  const session = useBrowserShellChatSession(activeConversation, resolvedSurfaceId)
  const { isStreaming, error, messages, agentRuns } = session
  const { setConversationFaviconStatus } = host
  const chatContext = session.chatContext
  if (!chatContext) {
    throw new Error('Chat session is missing browser-shell context')
  }
  const runtime = chatContext.runtime
  const capabilities = chatContext.capabilities
  // These memos read the module-level catalog registry, which settings
  // preference pushes mutate after first render — the version dep is what
  // recomputes them when host catalogs arrive without runtime.model changing.
  const runtimeCatalogsVersion = useRuntimeProviderCatalogsVersion()
  const modelOptions = modelsForRuntimeModel(runtime.model)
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
  const showIntelligence = shouldShowIntelligenceControlForRuntimeModel(runtime.model)
  const speedOptions = React.useMemo(
    () => speedOptionsForRuntimeModel(runtime.model),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runtime.model, runtimeCatalogsVersion],
  )
  const showSpeed = speedOptions.some((option) => option.id === 'fast')
  const currentProfile = useCurrentProfile()
  const profileColor = React.useMemo(
    () => resolveProfileColor(currentProfile),
    [currentProfile],
  )
  const chatSurfaceStyle = React.useMemo(
    () => buildChatSurfaceAccentStyle(profileColor.hex),
    [profileColor.hex],
  )
  const [quoteAttachmentsBySurfaceId, setQuoteAttachmentsBySurfaceId] = React.useState<
    Record<string, ChatSurfaceQuoteAttachment[]>
  >({})
  const quoteAttachments = quoteAttachmentsBySurfaceId[resolvedSurfaceId] ?? []

  const removeQuoteAttachment = React.useCallback((id: string) => {
    setQuoteAttachmentsBySurfaceId((current) => ({
      ...current,
      [resolvedSurfaceId]: (current[resolvedSurfaceId] ?? [])
        .filter((attachment) => attachment.id !== id),
    }))
  }, [resolvedSurfaceId])

  const clearQuoteAttachments = React.useCallback(() => {
    setQuoteAttachmentsBySurfaceId((current) => ({
      ...current,
      [resolvedSurfaceId]: [],
    }))
  }, [resolvedSurfaceId])

  const restoreQuoteAttachments = React.useCallback((attachments: readonly ChatSurfaceQuoteAttachment[]) => {
    setQuoteAttachmentsBySurfaceId((current) => ({
      ...current,
      [resolvedSurfaceId]: [...(current[resolvedSurfaceId] ?? []), ...attachments],
    }))
  }, [resolvedSurfaceId])

  const addQuoteAttachment = React.useCallback((text: string) => {
    const attachment = createChatSurfaceQuoteAttachment(text)
    if (!attachment) return
    setQuoteAttachmentsBySurfaceId((current) => ({
      ...current,
      [resolvedSurfaceId]: [...(current[resolvedSurfaceId] ?? []), attachment],
    }))
  }, [resolvedSurfaceId])

  const inputShellRef = React.useRef<HTMLDivElement | null>(null)
  const fileInputRef = React.useRef<HTMLInputElement | null>(null)
  const editorRef = React.useRef<BrowserShellChatEditorHandle | null>(null)
  const pendingChatInputFocusCleanupRef = React.useRef<(() => void) | null>(null)
  const [isTerminalResizing, setIsTerminalResizing] = React.useState(false)
  const isDocumentVisible = useDocumentVisible()
  const activeConversationId = activeConversation.conversation.id
  const backgroundTasks = useChatBackgroundTasks(
    activeConversationId,
    browserShellBackgroundTasksRegistry,
  )
  const handleStopBackgroundTask = React.useCallback(async (task: { taskId: string }) => {
    try {
      const response = await window.browserShell.chatBackgroundTaskStop({
        conversationId: activeConversationId,
        taskId: task.taskId,
      })
      return response?.status ?? ('unreachable' as const)
    } catch {
      return 'unreachable' as const
    }
  }, [activeConversationId])
  const backgroundTaskEntries = React.useMemo<BackgroundTaskStripEntry[]>(
    () => backgroundTasks.map((task) => ({
      key: task.taskId,
      taskId: task.taskId,
      label: task.description,
      isSubagent: task.isSubagent,
    })),
    [backgroundTasks],
  )
  const backgroundTasksContent = backgroundTaskEntries.length > 0 ? (
    <div className="px-2 pb-1">
      <BackgroundTasksStrip
        tasks={backgroundTaskEntries}
        onStopTask={handleStopBackgroundTask}
      />
    </div>
  ) : null
  // How many extra earlier turns the user has chosen to reveal beyond the
  // foreground render window. Reset whenever the active conversation changes.
  const [revealedEarlierTurnsState, setRevealedEarlierTurnsState] = React.useState(() => ({
    conversationId: activeConversationId,
    value: 0,
  }))
  let revealedEarlierTurns = revealedEarlierTurnsState.value
  if (revealedEarlierTurnsState.conversationId !== activeConversationId) {
    setRevealedEarlierTurnsState({ conversationId: activeConversationId, value: 0 })
    revealedEarlierTurns = 0
  }
  const expandHydration = session.expandHydration
  const showEarlierTurns = React.useCallback(() => {
    // Pull in any earlier turns the bounded initial hydration left on disk
    // (no-op once fully hydrated), then reveal more of the mounted window.
    expandHydration?.()
    setRevealedEarlierTurnsState((state) => ({
      conversationId: activeConversationId,
      value: (state.conversationId === activeConversationId ? state.value : 0) +
        FOREGROUND_CHAT_SHOW_EARLIER_BATCH_TURNS,
    }))
  }, [activeConversationId, expandHydration])
  const focusChatInput = React.useCallback(() => {
    pendingChatInputFocusCleanupRef.current?.()
    const intent = requestBrowserFocus(activeConversation.browserTabId, 'chat-composer')
    let cancelled = false
    let unsubscribeFocus: (() => void) | undefined

    const cleanup = () => {
      cancelled = true
      unsubscribeFocus?.()
      window.removeEventListener('focus', focusInput)
      if (pendingChatInputFocusCleanupRef.current === cleanup) {
        pendingChatInputFocusCleanupRef.current = null
      }
    }

    const cancelFocus = () => {
      cancelled = true
      cleanup()
    }

    pendingChatInputFocusCleanupRef.current = cleanup
    unsubscribeFocus = subscribeBrowserFocusIntent(cancelFocus)

    function focusInput() {
      if (cancelled || !isCurrentBrowserFocusIntent(intent) || !document.hasFocus()) return
      const editor = editorRef.current as BrowserShellRichEditorHandle | null
      const proseMirror = editor?.view?.dom ?? inputShellRef.current?.querySelector<HTMLElement>('.ProseMirror')
      editor?.view?.focus?.()
      proseMirror?.focus({ preventScroll: true })
      if (proseMirror && document.activeElement === proseMirror) cleanup()
    }
    window.addEventListener('focus', focusInput)
    const hostFocusPromise = window.browserShell.focusBrowserShellHost()
    void hostFocusPromise.then((focused) => {
      if (focused) focusInput()
      else cancelFocus()
    }, cancelFocus)
  }, [activeConversation.browserTabId])

  React.useEffect(() => () => {
    pendingChatInputFocusCleanupRef.current?.()
    pendingChatInputFocusCleanupRef.current = null
  }, [])

  const handleAddSelectionToChat = React.useCallback((text: string) => {
    addQuoteAttachment(text)
    focusChatInput()
  }, [addQuoteAttachment, focusChatInput])

  // Ensure unknown persisted providers normalize to the bundled runtime before any
  // other hook reads runtime.provider downstream.
  useEnsureRuntimeProvider(activeConversation, host)

  useFaviconStreamingTransition({
    conversationId: activeConversation.conversation.id,
    isStreaming,
    setStatus: setConversationFaviconStatus,
  })

  // Citation sources for `[src:N]` chip hydration. Polled lazily; the
  // context yields an empty array when no tab attachments have been
  // resolved for this conversation yet (so the agent-item-renderer
  // simply falls through to the chat-ui markdown pipeline).
  const citationSources = useConversationSources(activeConversation.conversation.id)

  // Auth-fallback banner state. The agent-auth subscription clears the
  // fallback once Radius reconnects (see onChange below).
  const [authFallback, dismissAuthFallback] = useChatAuthFallback(
    activeConversation.conversation.id,
    runtime.provider,
  )
  const clearErrorRef = useLatestRef(session.clearError)
  const { statuses: agentAuthStatuses, refresh: refreshAgentAuthStatuses } = useAgentAuthStatuses({
    onChange: React.useCallback((next) => {
      if (!next[runtime.provider]?.connected) return
      dismissAuthFallback()
      clearErrorRef.current()
    }, [clearErrorRef, dismissAuthFallback, runtime.provider]),
  })
  const handleAuthFallbackDismiss = React.useCallback(() => {
    dismissAuthFallback()
    clearErrorRef.current()
  }, [clearErrorRef, dismissAuthFallback])

  const attachments = useBrowserShellImageAttachments()
  const {
    isDragOver,
    addFiles,
    handleDragEnter,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handlePaste,
  } = attachments
  const messageAttachmentPreviewUrls = useBrowserShellMessageAttachmentPreviews(messages)

  const providerConnectionStatus = React.useMemo(
    () => buildProviderConnectionStatus(agentAuthStatuses),
    [agentAuthStatuses],
  )
  const gatedModelGroups = React.useMemo(
    () => modelGroupsWithProviderConnectionStatus(modelGroups, providerConnectionStatus),
    [modelGroups, providerConnectionStatus],
  )
  const gatedModelOptions = React.useMemo(
    () => modelOptionsWithProviderConnectionStatus(modelOptions, runtime.provider, providerConnectionStatus),
    [modelOptions, providerConnectionStatus, runtime.provider],
  )

  const userMessageEntryRecordsRef = React.useRef<readonly UserMessageEntryRecord[]>([])
  const userMessageEntries = React.useMemo(() => {
    // Entries align to the authoritative run turns (turnId-keyed) so steer
    // messages anchor to their run instead of desyncing a message counter.
    const nextRecords = buildUserMessageEntryRecords(messages, userMessageEntryRecordsRef.current, agentRuns)
    userMessageEntryRecordsRef.current = nextRecords
    return nextRecords.map((record) => record.entry)
  }, [messages, agentRuns])
  const promptHistoryEntries = React.useMemo(
    () => buildChatInputPromptHistoryEntries(userMessageEntries),
    [userMessageEntries],
  )
  const resolveModelLabel = React.useCallback((modelId: string) => {
    return getPiRuntimeModelOption(modelId)?.label ?? modelId
  }, [])
  const modelChangeEvents = React.useMemo(
    () => buildModelChangeEvents(userMessageEntries, resolveModelLabel),
    [resolveModelLabel, userMessageEntries],
  )
  const pendingPermissionSurface = React.useMemo(
    () => isDocumentVisible
      ? buildPendingPermissionSurface(agentRuns)
      : {
          pendingPermissionItem: null,
          transcriptAgentRuns: agentRuns,
        },
    [agentRuns, isDocumentVisible],
  )
  const { steerMessage: steerQuestionAnswer } = session
  const sendAsyncQuestionAnswer = React.useCallback(async (text: string, expectedTurnId: string) => {
    if (!await steerQuestionAnswer({ text }, { expectedTurnId })) {
      throw new Error('This question is no longer accepting answers.')
    }
  }, [steerQuestionAnswer])
  const asyncQuestion = useAsyncQuestionFlow({
    conversationId: activeConversation.conversation.id,
    isStreaming,
    activeTurnId: session.activeTurnId,
    agentRuns,
    onSend: sendAsyncQuestionAnswer,
  })
  const transcriptAgentRuns = pendingPermissionSurface.transcriptAgentRuns
  const { activePlanReply, handlePlanReply } = usePlanReplyFlow({
    activeConversation,
    agentRuns,
    userMessageEntries,
    isStreaming,
    runtimeChatMode: runtime.chatMode,
    lastTurnEnd: session.lastTurnEnd,
    hostActions,
  })
  useDocumentPasteWithin(inputShellRef, handlePaste)

  const handleErrorRetry = useChatErrorRetry(session, messages)

  const userMessageAdapters = useUserMessageAdapters({
    session,
    modelOptions,
    messageAttachmentPreviewUrls,
  })

  const renderUserMessage = React.useCallback(
    (
      entry: (typeof userMessageEntries)[number],
      args: ChatScrollableTranscriptUserMessageRenderArgs,
    ) => (
      <BrowserShellUserMessage
        entry={entry}
        args={args}
        runtime={runtime}
        modelOptions={gatedModelOptions}
        providerConnectionStatus={providerConnectionStatus}
        refreshConnectionStatus={refreshAgentAuthStatuses}
        workspacePath={chatContext.identity.cwdPath}
        adapters={userMessageAdapters}
      />
    ),
    [
      chatContext.identity.cwdPath,
      gatedModelOptions,
      providerConnectionStatus,
      refreshAgentAuthStatuses,
      runtime,
      userMessageAdapters,
    ],
  )

  // Cross-module contract with `ChatScrollableTranscript`'s `AgentMessageContent`:
  // the `isLast` flag passed in here is already
  //   `isStreaming && isLastAgentRun && originalIdx === itemCount - 1`
  // (see `AgentMessageContent` in `packages/chat-ui/src/shells/ChatScrollableTranscript.tsx`),
  // so `isStreaming={isLast}` is equivalent to `isStreaming && isLast` and the
  // outer chat-streaming flag does NOT need to be a dep of this callback. Keep
  // the deps array empty so memo identity is stable across streaming ticks; if
  // the transcript ever stops gating `isLast` on streaming, restore the
  // `isStreaming &&` here AND add `isStreaming` to the dep list.
  const renderAgentItem = React.useCallback(
    (item: Parameters<typeof AgentItemRenderer>[0]['item'], isLast: boolean) => (
      <AgentItemRenderer item={item} isStreaming={isLast} />
    ),
    [],
  )

  const layoutPresentation = 'fullscreen' as const
  const visualStyle = 'inline-start' as const
  const chatLayoutStyle = chatSurfaceStyle
  const handleTerminalClosed = React.useCallback(() => {
    setIsTerminalResizing(false)
    focusChatInput()
  }, [focusChatInput])
  const {
    cancelTerminalFocus,
    closeTerminal,
    handleTerminalFocusChange,
    isTerminalOpen,
    setTerminalHeightPx,
    terminalFocusRequestId,
    terminalHeightPx,
  } = useChatProjectTerminalDock({
    activeBrowserTabId: activeConversation.browserTabId,
    conversationId: activeConversation.conversation.id,
    isFullscreen: true,
    onTerminalClosed: handleTerminalClosed,
    projectPath: chatContext.identity.projectPath,
    scopeId: activeConversation.scopeId,
  })
  const handleCloseTerminal = React.useCallback(() => {
    setIsTerminalResizing(false)
    closeTerminal()
  }, [closeTerminal])
  const { getWebContentsById, openChatLink } = useTabsFrameActions()
  const handleOpenLink = React.useCallback(async (target: ChatLinkNavigationTarget) => {
    const tabId = await openChatLink({
      sourceTabId: activeConversation.browserTabId,
      target,
    })
    return tabId
  }, [activeConversation.browserTabId, openChatLink])
  const reviewDiffTarget = React.useMemo(() => resolveChatReviewDiffTarget({
    identity: {
      projectPath: chatContext.identity.projectPath,
      projectLabel: chatContext.identity.projectLabel,
      cwdPath: chatContext.identity.cwdPath,
      workspaceRootPath: chatContext.identity.workspaceRootPath,
      sourceProjectPath: chatContext.identity.sourceProjectPath,
      persistenceRootPath: chatContext.identity.persistenceRootPath,
    },
    currentBrowserTabUrl: chatContext.currentBrowserTab?.url,
  }), [
    chatContext.currentBrowserTab?.url,
    chatContext.identity.cwdPath,
    chatContext.identity.persistenceRootPath,
    chatContext.identity.projectLabel,
    chatContext.identity.projectPath,
    chatContext.identity.sourceProjectPath,
    chatContext.identity.workspaceRootPath,
  ])
  const canOpenReviewDiff = reviewDiffTarget !== null
  React.useEffect(() => {
    debugChatReviewDiff('review:target-resolved', {
      canOpenReviewDiff,
      targetProjectPath: reviewDiffTarget?.projectPath ?? null,
      targetProjectLabel: reviewDiffTarget?.projectLabel ?? null,
      targetSource: reviewDiffTarget?.source ?? null,
      activeConversationId: activeConversation.conversation.id,
      activeBrowserTabId: activeConversation.browserTabId,
      currentBrowserTabUrl: chatContext.currentBrowserTab?.url ?? null,
      identityProjectPath: chatContext.identity.projectPath ?? null,
      identityCwdPath: chatContext.identity.cwdPath ?? null,
      identityWorkspaceRootPath: chatContext.identity.workspaceRootPath ?? null,
      identitySourceProjectPath: chatContext.identity.sourceProjectPath ?? null,
      identityPersistenceRootPath: chatContext.identity.persistenceRootPath ?? null,
    })
  }, [
    activeConversation.browserTabId,
    activeConversation.conversation.id,
    canOpenReviewDiff,
    chatContext.currentBrowserTab?.url,
    chatContext.identity.cwdPath,
    chatContext.identity.persistenceRootPath,
    chatContext.identity.projectPath,
    chatContext.identity.sourceProjectPath,
    chatContext.identity.workspaceRootPath,
    reviewDiffTarget,
  ])
  const handleReviewFileChanges = React.useCallback((context: ChatFileChangeSummaryActionContext) => {
    const turnId = context.turnId ?? context.run.turnId ?? null
    debugChatReviewDiff('review:click', {
      hasTarget: Boolean(reviewDiffTarget),
      targetProjectPath: reviewDiffTarget?.projectPath ?? null,
      targetProjectLabel: reviewDiffTarget?.projectLabel ?? null,
      targetSource: reviewDiffTarget?.source ?? null,
      turnId,
      contextTurnId: context.turnId ?? null,
      runTurnId: context.run.turnId ?? null,
      runId: context.run.runId,
      fileCount: context.files.length,
      selectedFilePath: context.selectedFilePath ?? null,
      filePaths: context.files.map((file) => file.path).slice(0, 25),
      additions: context.additions,
      deletions: context.deletions,
    })
    if (!reviewDiffTarget) {
      warnChatReviewDiff('review:missing-target', {
        turnId,
        currentBrowserTabUrl: chatContext.currentBrowserTab?.url ?? null,
        identityProjectPath: chatContext.identity.projectPath ?? null,
        identityCwdPath: chatContext.identity.cwdPath ?? null,
        identityWorkspaceRootPath: chatContext.identity.workspaceRootPath ?? null,
        identitySourceProjectPath: chatContext.identity.sourceProjectPath ?? null,
        identityPersistenceRootPath: chatContext.identity.persistenceRootPath ?? null,
      })
      return
    }
    if (!turnId && context.files.length === 0) {
      warnChatReviewDiff('review:missing-turn-id', {
        targetProjectPath: reviewDiffTarget.projectPath,
        targetSource: reviewDiffTarget.source,
        runId: context.run.runId,
        fileCount: context.files.length,
      })
      return
    }
    const diffUrl = buildRadiusCoreProjectGitDiffPageUrl({
      projectPath: reviewDiffTarget.projectPath,
      projectLabel: reviewDiffTarget.projectLabel,
      initialFilePath: context.selectedFilePath,
      conversationId: activeConversation.conversation.id,
      turnId,
      turnIndex: context.run.turnIndex,
      turnFiles: context.files,
    })
    debugChatReviewDiff('review:open-split', {
      diffUrl,
      turnId,
      targetProjectPath: reviewDiffTarget.projectPath,
      targetSource: reviewDiffTarget.source,
      selectedFilePath: context.selectedFilePath ?? null,
    })
    void handleOpenLink({ kind: 'internal-split', url: diffUrl })
      .then(async (tabId) => {
        debugChatReviewDiff('review:open-split-result', {
          tabId,
          ok: tabId !== null,
          turnId,
          targetProjectPath: reviewDiffTarget.projectPath,
        })
        if (tabId === null) return
        setProjectGitDiffTabStatsFromFiles(tabId, context.files)
        if (!new URL(diffUrl).searchParams.has('turnFiles')) {
          await postReviewDiffTurnFilesToSplit(tabId, {
            projectPath: reviewDiffTarget.projectPath,
            conversationId: activeConversation.conversation.id,
            turnId,
            files: context.files,
          }, getWebContentsById)
        }
      })
      .catch((error) => {
        warnChatReviewDiff('review:open-split-error', {
          turnId,
          targetProjectPath: reviewDiffTarget.projectPath,
          message: error instanceof Error ? error.message : String(error),
        })
      })
  }, [
    chatContext.currentBrowserTab?.url,
    chatContext.identity.cwdPath,
    chatContext.identity.persistenceRootPath,
    chatContext.identity.projectPath,
    chatContext.identity.sourceProjectPath,
    chatContext.identity.workspaceRootPath,
    reviewDiffTarget,
    activeConversation.conversation.id,
    getWebContentsById,
    handleOpenLink,
  ])
  const buildTerminalPopoutUrl = React.useCallback((
    terminalInstanceId: string,
    options?: ProjectTerminalSplitOptions,
  ) => (
    buildRadiusCoreTerminalPopoutPageUrl({
      scopeId: activeConversation.scopeId,
      conversationId: activeConversation.conversation.id,
      terminalInstanceId,
      projectPath: chatContext.identity.projectPath,
      projectLabel: chatContext.identity.projectLabel,
      allowHomeDirectory: true,
      terminalTabs: options?.terminalTabs,
      transferTerminalTabs: options?.transferTerminalTabs,
    })
  ), [
    activeConversation.conversation.id,
    activeConversation.scopeId,
    chatContext.identity.projectLabel,
    chatContext.identity.projectPath,
  ])

  const handleOpenTerminalInSplit = React.useCallback((
    terminalInstanceId: string,
    options?: ProjectTerminalSplitOptions,
  ) => {
    void handleOpenLink({
      kind: 'internal-split',
      url: buildTerminalPopoutUrl(terminalInstanceId, options),
    })
  }, [
    buildTerminalPopoutUrl,
    handleOpenLink,
  ])

  const syntheticMarkdownStream = useSyntheticMarkdownStreamDebug({
    presentation: layoutPresentation,
    runtime,
  })

  const displayedUserMessageEntries = syntheticMarkdownStream.userMessageEntries ?? userMessageEntries
  const displayedAgentRuns = syntheticMarkdownStream.agentRuns ?? transcriptAgentRuns
  const isSyntheticMarkdownStreaming = Boolean(syntheticMarkdownStream.agentRuns)
  const displayedIsStreaming = isSyntheticMarkdownStreaming ? syntheticMarkdownStream.isStreaming : isStreaming
  const transcriptIsStreaming = isDocumentVisible ? displayedIsStreaming : false
  const activePlanTurn = displayedIsStreaming && (!pendingPermissionSurface.pendingPermissionItem || pendingPermissionSurface.pendingPermissionItem.permissionRequest?.kind === 'question')
    ? {
        turnId: session.activeTurnId,
        turnIndex: session.activeTurnIndex,
      }
    : null
  const planProgressState = React.useMemo(
    () => derivePlanProgressState(
      displayedAgentRuns,
      activePlanTurn?.turnIndex ?? null,
      activePlanTurn?.turnId ?? null,
      session.planProgress,
    ),
    [activePlanTurn?.turnId, activePlanTurn?.turnIndex, displayedAgentRuns, session.planProgress],
  )
  const displayedTranscriptAgentRuns = planProgressState.transcriptAgentRuns
  const composerActivityContent = planProgressState.activePlan || backgroundTasksContent
    ? (
        <PlanProgressActivity plan={planProgressState.activePlan}>
          {backgroundTasksContent}
        </PlanProgressActivity>
      )
    : null
  const latestDisplayedAgentRun = displayedAgentRuns[displayedAgentRuns.length - 1]
  const previousReviewSurfaceDebugKeyRef = React.useRef<string | null>(null)
  React.useEffect(() => {
    const latestRunSummary = summarizeAgentRunForReviewDebug(latestDisplayedAgentRun)
    const state = {
      activeConversationId: activeConversation.conversation.id,
      activeBrowserTabId: activeConversation.browserTabId,
      isDocumentVisible,
      mode: 'fullscreen',
      presentation: layoutPresentation,
      isStreaming,
      displayedIsStreaming,
      transcriptIsStreaming,
      isSyntheticMarkdownStreaming,
      canOpenReviewDiff,
      hasReviewHandler: canOpenReviewDiff,
      targetProjectPath: reviewDiffTarget?.projectPath ?? null,
      targetProjectLabel: reviewDiffTarget?.projectLabel ?? null,
      targetSource: reviewDiffTarget?.source ?? null,
      userMessageCount: displayedUserMessageEntries.length,
      displayedAgentRunCount: displayedAgentRuns.length,
      transcriptAgentRunCount: transcriptAgentRuns.length,
      latestRun: latestRunSummary,
    }
    const key = JSON.stringify(state)
    if (previousReviewSurfaceDebugKeyRef.current === key) return
    previousReviewSurfaceDebugKeyRef.current = key
    debugChatReviewDiff('surface:review-state', state)
  })
  const transcriptRenderWindow = ((): { maxTurnGroups: number; label?: string; onShowEarlier?: () => void } | undefined => {
    const total = displayedUserMessageEntries.length
    if (!isDocumentVisible) {
      // Background chats keep their tight window (cheap + already proven).
      return total > BACKGROUND_CHAT_RENDER_WINDOW_TURNS
        ? {
            maxTurnGroups: BACKGROUND_CHAT_RENDER_WINDOW_TURNS,
            label: `${total - BACKGROUND_CHAT_RENDER_WINDOW_TURNS} older turns not mounted while this chat is in the background.`,
          }
        : undefined
    }
    // Foreground chats cap mounted turns to bound DOM/V8 memory; older turns are
    // revealed on demand (lazy-load) and never lost (full history stays on disk).
    const foregroundWindow = FOREGROUND_CHAT_RENDER_WINDOW_TURNS + revealedEarlierTurns
    if (total <= foregroundWindow) return undefined
    const hidden = total - foregroundWindow
    return {
      maxTurnGroups: foregroundWindow,
      label: `Show ${hidden} earlier ${hidden === 1 ? 'turn' : 'turns'}`,
      onShowEarlier: showEarlierTurns,
    }
  })()
  const deferHistoricalAgentContent = isDocumentVisible && displayedUserMessageEntries.length > VISIBLE_CHAT_INITIAL_AGENT_TAIL_TURNS
    ? {
        initialTailTurnGroups: VISIBLE_CHAT_INITIAL_AGENT_TAIL_TURNS,
        batchSize: VISIBLE_CHAT_DEFERRED_AGENT_BATCH_SIZE,
        batchDelayMs: VISIBLE_CHAT_DEFERRED_AGENT_BATCH_DELAY_MS,
      }
    : undefined
  const suspendAgentContent = isDocumentVisible
    ? undefined
    : { placeholderMinHeight: BACKGROUND_CHAT_AGENT_PLACEHOLDER_MIN_HEIGHT }

  const messagesContent = (
    <AsyncQuestionProvider value={asyncQuestion.controls}>
    <CitationSourceProvider sources={citationSources}>
      <ChatScrollableTranscript<(typeof userMessageEntries)[number]>
        userMessageEntries={displayedUserMessageEntries}
        agentRunEntries={displayedTranscriptAgentRuns}
        modelChangeEvents={syntheticMarkdownStream.userMessageEntries ? [] : modelChangeEvents}
        renderUserMessage={renderUserMessage}
        renderAgentItem={renderAgentItem}
        isStreaming={transcriptIsStreaming}
        isAwaitingAgentEvent={
          isDocumentVisible
          &&
          !isSyntheticMarkdownStreaming
          && isStreaming
          && (
            transcriptAgentRuns.length === 0
            || transcriptAgentRuns[transcriptAgentRuns.length - 1].items.length === 0
          )
        }
        sessionLifecycle={session.lifecycle}
        visualStyle={visualStyle}
        stickyUserMessage={false}
        onReviewFileChanges={canOpenReviewDiff ? handleReviewFileChanges : undefined}
        suppressAgentRunCopyButton={Boolean(activePlanReply) || fadeOutContent}
        suppressEmptyState
        scrollToBottomOnMount={isDocumentVisible && scrollToBottomOnMount}
        renderWindow={transcriptRenderWindow}
        deferHistoricalAgentContent={deferHistoricalAgentContent}
        suspendAgentContent={suspendAgentContent}
      />
    </CitationSourceProvider>
    </AsyncQuestionProvider>
  )

  const fileInput = (
    <input
      ref={fileInputRef}
      type="file"
      accept={ACCEPTED_BROWSER_SHELL_ATTACHMENT_TYPES}
      multiple
      className="hidden"
      onChange={(event) => {
        addFiles(event.currentTarget.files ?? [], 'file-picker')
        event.currentTarget.value = ''
      }}
    />
  )

  return (
    <ChatSurfaceCore
      controller={{
        className,
        style: chatLayoutStyle,
        presentation: layoutPresentation,
        bottomDockHeight: isTerminalOpen ? terminalHeightPx : 0,
        bottomDockOpen: isTerminalOpen,
        bottomDockResizing: isTerminalOpen && isTerminalResizing,
        bottomDock: (
          <React.Suspense fallback={null}>
            <ProjectTerminalDock
              allowHomeDirectory
              browserTabId={activeConversation.browserTabId}
              conversationId={activeConversation.conversation.id}
              focusRequestId={terminalFocusRequestId}
              height={terminalHeightPx}
              isOpen={isTerminalOpen}
              onClose={handleCloseTerminal}
              onHeightChange={setTerminalHeightPx}
              onOpenTerminalInSplit={handleOpenTerminalInSplit}
              onResizeStateChange={setIsTerminalResizing}
              onTerminalFocusChange={handleTerminalFocusChange}
              projectLabel={chatContext.identity.projectLabel ?? (chatContext.identity.projectPath ? undefined : 'Home')}
              projectPath={chatContext.identity.projectPath}
              scopeId={activeConversation.scopeId}
            />
          </React.Suspense>
        ),
        compactInputGap: Boolean(activePlanReply),
        messagesContent,
        textSelectionActions: {
          onAddToChat: handleAddSelectionToChat,
        },
        permissionBanner: null,
        authFallbackBanner: (
          <AuthFallbackBanner
            payload={authFallback}
            onDismiss={handleAuthFallbackDismiss}
            onOpenSettings={() => window.browserShell.openSettings({ section: 'chat' })}
          />
        ),
        errorBanner: authFallback
          ? null
          : (
              <BrowserShellChatErrorBanner
                error={error ?? null}
                onRetry={handleErrorRetry}
                onDismiss={session.clearError}
              />
            ),
        inputShellRef,
        isDragOver,
        dragHandlers: capabilities.images
          ? {
              onDragEnterCapture: handleDragEnter,
              onDragOverCapture: handleDragOver,
              onDragLeaveCapture: handleDragLeave,
              onDropCapture: handleDrop,
            }
          : undefined,
        fileInput,
        fadeOutContent,
        inputContent: activePlanReply && !asyncQuestion.pending && !pendingPermissionSurface.pendingPermissionItem
          ? (
              <PlanReplyCard
                key={activePlanReply.item.key}
                markdown={activePlanReply.markdown}
                proposal={activePlanReply.proposal}
              />
            )
          : (
              <ShellChatComposerControllerHost
                activeConversation={activeConversation}
                activityContent={composerActivityContent}
                questionContent={pendingPermissionSurface.pendingPermissionItem?.permissionRequest?.kind === 'question'
                  ? <QuestionPromptCard key={pendingPermissionSurface.pendingPermissionItem.permissionRequest.permissionId} item={pendingPermissionSurface.pendingPermissionItem} />
                  : pendingPermissionSurface.pendingPermissionItem?.permissionRequest
                    ? <PermissionApprovalCard key={pendingPermissionSurface.pendingPermissionItem.permissionRequest.permissionId} item={pendingPermissionSurface.pendingPermissionItem} />
                    : asyncQuestion.content}
                attachments={attachments}
                capabilities={capabilities}
                chatContext={chatContext}
                editorRef={editorRef}
                fileInputRef={fileInputRef}
                intelligenceOptions={intelligenceOptions}
                modelGroups={gatedModelGroups}
                modelOptions={gatedModelOptions}
                onComposerFocus={cancelTerminalFocus}
                pendingSeed={pendingSeed}
                pendingSeedMentionContexts={pendingSeedMentionContexts}
                pendingSeedHtmlContent={pendingSeedHtmlContent}
                pendingSeedImageAttachments={pendingSeedImageAttachments}
                promptHistoryEntries={promptHistoryEntries}
                quoteAttachments={quoteAttachments}
                onClearQuoteAttachments={clearQuoteAttachments}
                onRemoveQuoteAttachment={removeQuoteAttachment}
                onRestoreQuoteAttachments={restoreQuoteAttachments}
                runtime={runtime}
                session={session}
                showBranchDropdown={showBranchControls && presentation === 'fullscreen'
                  && userMessageEntries.length === 0 && transcriptAgentRuns.length === 0 && !isStreaming}
                showIntelligence={showIntelligence}
                showSpeed={showSpeed}
                speedOptions={speedOptions}
                surfaceId={resolvedSurfaceId}
              />
            ),
        subagents: { runs: transcriptAgentRuns, read: readBrowserShellSubagents },
        toolHost: {
          conversationId: activeConversation.conversation.id,
          onVisualizationFollowUp: async prompt => {
            if (isStreaming) throw new Error('Wait for the current response to finish before sending a follow-up.')
            await session.sendMessageWithPreflight({ text: prompt })
          },
          isStreaming,
          browserTabs: host.browserTabs,
          workspacePath: chatContext.identity.projectPath || chatContext.identity.cwdPath,
          onPlanReply: handlePlanReply,
          onOpenLink: handleOpenLink,
        },
      }}
    />
  )
}

type BrowserShellChatSession = ReturnType<typeof useBrowserShellChatSession>
type ChatInputProps = React.ComponentProps<typeof ChatInput>

interface ShellChatComposerControllerHostProps {
  activeConversation: ActiveConversationIdentity
  activityContent?: React.ReactNode
  questionContent?: React.ReactNode
  attachments: ReturnType<typeof useBrowserShellImageAttachments>
  capabilities: BrowserShellChatSession['chatContext']['capabilities']
  chatContext: BrowserShellChatSession['chatContext']
  editorRef: React.RefObject<BrowserShellChatEditorHandle | null>
  fileInputRef: React.RefObject<HTMLInputElement | null>
  intelligenceOptions: ReturnType<typeof intelligenceOptionsForRuntimeModel>
  modelGroups: ReturnType<typeof modelGroupsForRuntimeModel>
  modelOptions: ReturnType<typeof modelsForRuntimeModel>
  onComposerFocus: () => void
  onEditorReady?: () => void
  pendingSeed: string | null
  pendingSeedMentionContexts: MentionContextDescriptor[]
  pendingSeedHtmlContent?: string
  pendingSeedImageAttachments: ChatAttachment[]
  promptHistoryEntries: readonly ChatInputPromptHistoryEntry[]
  quoteAttachments: readonly ChatSurfaceQuoteAttachment[]
  onClearQuoteAttachments: () => void
  onRemoveQuoteAttachment: (id: string) => void
  onRestoreQuoteAttachments: (attachments: readonly ChatSurfaceQuoteAttachment[]) => void
  runtime: BrowserShellChatSession['chatContext']['runtime']
  session: BrowserShellChatSession
  showBranchDropdown: boolean
  showIntelligence: boolean
  showSpeed: boolean
  speedOptions: ReturnType<typeof speedOptionsForRuntimeModel>
  surfaceId: string
}

export interface ChatComposerController {
  activityContent?: React.ReactNode
  questionContent?: React.ReactNode
  input: string
  setInput: ChatInputProps['onChange']
  placeholder?: string
  isStreaming: boolean
  enterDuringTurn?: ChatInputProps['enterDuringTurn']
  onStop: ChatInputProps['onStop']
  sendDisabled: boolean
  projectContext: ChatInputProps['projectContext']
  permissions: ChatInputProps['permissions']
  providers: ChatInputProps['providers']
  models: ChatInputProps['models']
  intelligence: ChatInputProps['intelligence']
  speed: ChatInputProps['speed']
  contextUsage: ChatInputProps['contextUsage']
  attachments: ChatInputProps['attachments']
  queue: ChatInputProps['queue']
  promptHistory: ChatInputProps['promptHistory']
  preSendNotice?: ChatInputProps['preSendNotice']
  /** Shown above the composer while a send is held for a provider sign-in. */
  connectBanner?: React.ReactNode
  shellClassName?: ChatInputProps['shellClassName']
  editor: ChatInputProps['editor']
  shortcuts: ChatInputProps['shortcuts']
  focusHint?: ChatInputProps['focusHint']
  showBranchDropdown: boolean
  branchCopyToastContextKey?: string | number | null
  branchFallbackName?: string | null
  branchLifecycleStatus?: 'loading' | 'failed'
  branchProjectGit?: ChatBranchProjectGitClient
  branchProjectPath?: string | null
  machineConversationId?: string | null
  machineHasMessages?: boolean
  onRequestMachineSwitch?: (prompt: string) => void
  onMachineBusyChange?: (busy: boolean) => void
}

export interface ChatComposerCoreProps {
  controller: ChatComposerController
}

/** A model, effort or speed the user chose here seeds the next new chat in the same project. */
function recordComposerRuntimePick(
  conversationId: string,
  runtime: BrowserShellRuntimeSelection,
  patch: Partial<BrowserShellRuntimeSelection>,
): void {
  rendererChatRuntimeService.recordRuntimePick(
    { conversationId },
    resolveBrowserShellRuntimeSelection({ patch: { ...runtime, ...patch } }),
  )
}

function ShellChatComposerControllerHost({
  activeConversation,
  activityContent,
  questionContent,
  attachments,
  capabilities,
  chatContext,
  editorRef,
  fileInputRef,
  intelligenceOptions,
  modelGroups,
  modelOptions,
  onComposerFocus,
  onEditorReady,
  pendingSeed,
  pendingSeedMentionContexts,
  pendingSeedHtmlContent,
  pendingSeedImageAttachments,
  promptHistoryEntries,
  quoteAttachments,
  onClearQuoteAttachments,
  onRemoveQuoteAttachment,
  onRestoreQuoteAttachments,
  runtime,
  session,
  showBranchDropdown,
  showIntelligence,
  showSpeed,
  speedOptions,
  surfaceId,
}: ShellChatComposerControllerHostProps) {
  // The composer only invokes chat-host actions; subscribing to the action
  // bag avoids unnecessary re-renders when unrelated chat-host state churns.
  const hostActions = useChatHostActions()
  const settingsPreferencesSnapshot = useSettingsPreferencesSnapshot()
  const declaredChatDefaults = settingsPreferencesSnapshot.declaredChatDefaults
  const enterDuringTurn = settingsPreferencesSnapshot.enterDuringTurn
  const runtimeCatalogsVersion = useRuntimeProviderCatalogsVersion()
  const defaultChatModel = React.useMemo(
    () => modelPickerIdForRuntimeModel(resolveInitialRuntimeSelection(declaredChatDefaults).model),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [declaredChatDefaults, runtimeCatalogsVersion],
  )
  const {
    createConversationInScope,
    clearPendingSeedForBrowserTab,
    conversationsByScopeId,
    findConversationForTab,
    getSelectedConversationForTab,
    removeConversation,
    updateConversationInputState,
    updateConversationLabel,
  } = useChatConversations()
  const {
    input,
    inputHtmlValue,
    setInput,
    setInputContent,
    commitInput,
    commitInputContent,
    flushInput,
  } = useDraftInput(activeConversation, updateConversationInputState, surfaceId)
  const {
    attachments: imageAttachments,
    clearAttachments,
    restoreAttachments,
  } = attachments
  const isStreaming = session.isStreaming
  const canSteerActiveTurn = isStreaming && canSteerActiveAgentRuns(session.agentRuns, session.activeTurnId)
  const staleResumeGateRef = React.useRef<StaleResumeGate<PreparedChatSend> | null>(null)
  const agentConnectGateRef = React.useRef<AgentConnectGate<PreparedChatSend> | null>(null)
  // The composer's draft changed: text edited, attachment added or removed,
  // page card removed. A send held by either gate was made from the draft as
  // it was, so it is given up; the user sends again from what is there now.
  const noteComposerDraftChanged = React.useCallback(() => {
    agentConnectGateRef.current?.draftChanged()
    staleResumeGateRef.current?.cancel()
  }, [])
  // A gate-held send can wait on sign-in or on the stale-session warning while
  // the composer stays editable; each carries the draft version it started from.
  const composerDraftVersion = React.useCallback(() => agentConnectGateRef.current?.draftVersion(), [])
  const heldSendStillOwnsDraft = React.useCallback(
    (held: PreparedChatSend) => heldSendOwnsDraft(held.draftVersion, composerDraftVersion()),
    [composerDraftVersion],
  )
  const prewarmRef = React.useRef<{ key: string; requestedAtMs: number } | null>(null)
  // Queued messages live in a module store keyed per conversation: they
  // survive tab/conversation switches and unmounts, and the store's
  // background drainer keeps sending them while no composer is mounted for
  // their conversation.
  const getQueuedMessagesSnapshot = React.useCallback(
    () => browserShellQueuedMessagesStore.getQueue(
      activeConversation.scopeId,
      activeConversation.conversation.id,
    ),
    [activeConversation.conversation.id, activeConversation.scopeId],
  )
  const queuedMessages = React.useSyncExternalStore(
    browserShellQueuedMessagesStore.subscribe,
    getQueuedMessagesSnapshot,
  )
  const promptHistoryFeature = React.useMemo(
    () => ({
      scopeKey: `${surfaceId}:${activeConversation.scopeId}:${activeConversation.conversation.id}`,
      entries: promptHistoryEntries,
    }),
    [
      activeConversation.conversation.id,
      activeConversation.scopeId,
      promptHistoryEntries,
      surfaceId,
    ],
  )

  // Register presence while mounted: the store owns all draining; a returning
  // composer only lifts retry suspensions so stuck messages try again.
  React.useEffect(() => {
    return browserShellQueuedMessagesStore.registerComposer(
      activeConversation.scopeId,
      activeConversation.conversation.id,
    )
  }, [activeConversation.conversation.id, activeConversation.scopeId])

  const handleModelChange = React.useCallback(
    (nextModel: string, selection?: ChatInputModelSelection) => {
      const inferredProvider = providerForRuntimeModel(nextModel)
      const nextProvider = selection?.provider && isRuntimeProvider(selection.provider)
        ? selection.provider
        : inferredProvider && isRuntimeProvider(inferredProvider)
          ? inferredProvider
        : runtime.provider
      debugHarnessSelection('chat-surface:model-selected', {
        surfaceId,
        conversationId: activeConversation.conversation.id,
        previousProvider: runtime.provider,
        previousModel: runtime.model,
        nextProvider,
        nextModel,
        selectionProvider: selection?.provider ?? null,
        inferredProvider: inferredProvider ?? null,
        credentialSource: selection?.credentialSource ?? null,
      })
      const patch = {
        provider: nextProvider,
        model: nextModel,
        credentialSource: selection?.credentialSource,
        intelligenceLevel: clampRuntimeIntelligenceLevelForRuntimeModel(nextModel, runtime.intelligenceLevel),
        speed: clampRuntimeSpeedForRuntimeModel(nextModel, runtime.speed),
      }
      hostActions.setRuntimeSelection(activeConversation.conversation.id, patch)
      recordComposerRuntimePick(activeConversation.conversation.id, runtime, patch)
    },
    [
      activeConversation.conversation.id,
      hostActions,
      surfaceId,
      runtime,
    ],
  )

  const handleDefaultModelChange = React.useCallback((nextModel: string) => {
    const trimmedModel = nextModel.trim()
    if (!trimmedModel) return
    void window.browserShell.setDefaultChatModel(trimmedModel).catch((error) => {
      console.warn('[chat-surface] failed to set default chat model', error)
    })
  }, [])

  const handleIntelligenceChange = React.useCallback(
    (nextLevel: string) => {
      if (!isPiCodexIntelligenceLevel(nextLevel)) return
      const patch = {
        intelligenceLevel: clampRuntimeIntelligenceLevelForRuntimeModel(runtime.model, nextLevel),
      }
      hostActions.setRuntimeSelection(activeConversation.conversation.id, patch)
      recordComposerRuntimePick(activeConversation.conversation.id, runtime, patch)
    },
    [activeConversation.conversation.id, hostActions, runtime],
  )

  const handleChatModeChange = React.useCallback(
    (nextMode: string) => {
      if (nextMode !== 'agent' && nextMode !== 'plan') return
      debugHarnessSelection('chat-surface:chat-mode-selected', {
        surfaceId,
        conversationId: activeConversation.conversation.id,
        provider: runtime.provider,
        model: runtime.model,
        previousChatMode: runtime.chatMode ?? 'agent',
        nextChatMode: nextMode,
      })
      hostActions.setRuntimeSelection(activeConversation.conversation.id, { chatMode: nextMode })
    },
    [
      activeConversation.conversation.id,
      hostActions,
      surfaceId,
      runtime.chatMode,
      runtime.model,
      runtime.provider,
    ],
  )

  const handleSpeedChange = React.useCallback(
    (nextSpeed: string) => {
      if (!isPiCodexSpeed(nextSpeed)) return
      const patch = { speed: clampRuntimeSpeedForRuntimeModel(runtime.model, nextSpeed) }
      hostActions.setRuntimeSelection(activeConversation.conversation.id, patch)
      recordComposerRuntimePick(activeConversation.conversation.id, runtime, patch)
    },
    [activeConversation.conversation.id, hostActions, runtime],
  )

  const handlePermissionModeChange = React.useCallback(
    (nextPermissionMode: string) => {
      if (!isBrowserShellPermissionMode(nextPermissionMode)) return
      hostActions.setRuntimeSelection(activeConversation.conversation.id, {
        permissionMode: nextPermissionMode,
      })
    },
    [
      activeConversation.conversation.id,
      hostActions,
    ],
  )

  // Intelligence/speed arrive already clamped to runtime.model: getRuntimeSelection
  // clamps on read (browser-shell-chat-host.tsx) and the reducer clamps on write
  // (browser-shell-chat-host-reducer.ts:setRuntimeSelection). A mirroring effect
  // here would only ever write back identical values, so it is omitted.

  const prewarmChat = React.useCallback(() => {
    if (runtime.provider !== 'pi') return
    const cwd = chatContext.identity.projectPath || chatContext.identity.cwdPath
    const prewarmKey = [
      activeConversation.conversation.id,
      chatContext.identity.sessionId,
      cwd ?? '',
      runtime.model,
      runtime.intelligenceLevel,
      runtime.speed,
      runtime.chatMode ?? 'agent',
    ].join('|')
    const now = Date.now()
    if (prewarmRef.current?.key === prewarmKey && now - prewarmRef.current.requestedAtMs < 10_000) return
    prewarmRef.current = { key: prewarmKey, requestedAtMs: now }
    void window.browserShell.chatPrewarm({
      conversationId: activeConversation.conversation.id,
      sessionId: chatContext.identity.sessionId,
      chatTitle: activeConversation.conversation.label,
      identity: chatContext.identity,
      runtime,
    }).catch(() => {
      prewarmRef.current = null
    })
  }, [
    activeConversation.conversation.id,
    activeConversation.conversation.label,
    chatContext.identity,
    runtime,
  ])

  React.useEffect(() => {
    prewarmChat()
  }, [prewarmChat])

  // Mention-tabs getter: build a memoized mapping per dependency change,
  // park the latest in a ref, and pass a stable getter to the editor
  // extensions so typing does not rebuild the TipTap extension set.
  const {
    tabs: openBrowserTabs,
    activeTabId: activeBrowserTabId,
    setPopoverPreviewTabId,
  } = useTabsBar()
  const mentionTabs = React.useMemo<BrowserShellMentionTab[]>(() => {
    const mentionableTabs: BrowserShellMentionTab[] = []
    for (const tab of openBrowserTabs) {
      if (!isMentionableBrowserTabUrl(tab.url)) continue
      mentionableTabs.push({
        tabId: tab.tabId,
        title: getBrowserTabChromeTitle(tab, ''),
        url: tab.url || '',
        favicon: tab.favicons?.[0],
        active: tab.tabId === activeBrowserTabId,
      })
    }
    return mentionableTabs
  }, [activeBrowserTabId, openBrowserTabs])
  const activeBrowserViewTabIds = React.useMemo(
    () => activeConversation.browserViewContext?.visibleBrowserTabIds ?? [],
    [activeConversation.browserViewContext],
  )
  const mentionTabsRef = useLatestRef(mentionTabs)
  const activeBrowserViewTabIdsRef = useLatestRef(activeBrowserViewTabIds)
  const mentionWorkspaceRoots = React.useMemo(() => {
    const path = chatContext.identity.workspaceRootPath?.trim()
      || chatContext.identity.projectPath?.trim()
      || chatContext.identity.cwdPath?.trim()
    return path ? [{ path, label: chatContext.identity.projectLabel }] : []
  }, [
    chatContext.identity.cwdPath,
    chatContext.identity.projectLabel,
    chatContext.identity.projectPath,
    chatContext.identity.workspaceRootPath,
  ])
  const mentionWorkspaceRootsRef = useLatestRef(mentionWorkspaceRoots)
  // Stable getter that always restores the *current* conversation's
  // dismissed page card. Captured by reference so the TipTap extensions
  // memo does not need to rebuild on every conversation switch.
  const restoreActiveConversationPageAttachment = React.useCallback(() => {
    hostActions.restoreCurrentTabAttachment(activeConversation.conversation.id)
  }, [activeConversation.conversation.id, hostActions])
  const restorePageAttachmentRef = useLatestRef(restoreActiveConversationPageAttachment)
  // Model-id-wins, matching the send path: the model prefix names the harness
  // this send will actually reach; runtime.provider can lag it.
  const runtimeProviderRef = useLatestRef(providerForRuntimeModel(runtime.model) ?? runtime.provider)
  const isStreamingRef = useLatestRef(isStreaming)
  // Assigned below once the send hook exists (the extensions memo only closes
  // over the ref); dispatches a provider slash command as its own turn.
  const runSlashCommandRef = React.useRef<(text: string) => void>(() => {})
  const inputExtensions = React.useMemo(
    () => createBrowserShellChatInputExtensions({
      getMentionTabs: () => mentionTabsRef.current,
      getSplitTabIds: () => activeBrowserViewTabIdsRef.current,
      getMentionWorkspaceRoots: () => mentionWorkspaceRootsRef.current,
      onActiveTabMentioned: () => restorePageAttachmentRef.current(),
      onMentionTabPreviewChange: setPopoverPreviewTabId,
      slashCommandOptions: {
        getProvider: () => runtimeProviderRef.current,
        getIsStreaming: () => isStreamingRef.current,
        onRunSlashCommand: (text) => runSlashCommandRef.current(text),
      },
    }),
    [activeBrowserViewTabIdsRef, isStreamingRef, mentionTabsRef, mentionWorkspaceRootsRef, restorePageAttachmentRef, runtimeProviderRef, setPopoverPreviewTabId],
  )

  // Auto-attach each visible browser page as a `PageReferenceCard` (favicon +
  // title + domain). These cards sit ahead of any image attachments so the
  // primary "what pages are we talking about" context reads first. Removing a
  // card dismisses only that tab's implicit context (handled by the host via
  // `dismissCurrentTabAttachment`); re-attach by `@`-mentioning the tab.
  //
  // Keep this before `useChatSend`: the send hook snapshots the visible page
  // cards into sent-message metadata.
  const pageAttachmentBrowserTabIds = React.useMemo(
    () => activeConversation.browserViewContext?.visibleBrowserTabIds ?? [activeConversation.browserTabId],
    [activeConversation.browserTabId, activeConversation.browserViewContext],
  )
  const {
    pageItem: currentTabPageItem,
    pageItems: currentTabPageItems,
    pageReferences: currentTabPageReferences,
    removeCurrentTabAttachment,
  } =
    useBrowserShellPageAttachment({
      conversationId: activeConversation.conversation.id,
      browserTabId: activeConversation.browserTabId,
      browserTabIds: pageAttachmentBrowserTabIds,
    })

  const clearCurrentTabPageAttachments = React.useCallback(() => {
    if (currentTabPageItems.length === 0) return
    removeCurrentTabAttachment()
  }, [currentTabPageItems.length, removeCurrentTabAttachment])

  const resolveAttachedChatPages = React.useCallback(
    (pageReferences: readonly PageReferenceLike[]): BrowserChatPageAttachmentSnapshot[] => {
      const seen = new Set<string>()
      const snapshots: BrowserChatPageAttachmentSnapshot[] = []
      const conversationsById = new Map(
        Object.entries(conversationsByScopeId).flatMap(([scopeId, conversations]) =>
          conversations.map((conversation) => [conversation.id, { scopeId, conversation }] as const),
        ),
      )

      for (const reference of pageReferences) {
        if (!isChatPageUrl(reference.url)) continue
        const browserTabId = browserTabIdFromPageReference(reference)
        const routedConversationId = parseChatPageUrl(reference.url)
        const selected = routedConversationId && browserTabId !== null
          ? findConversationForTab({ browserTabId, conversationId: routedConversationId })
          : browserTabId !== null
            ? getSelectedConversationForTab({ browserTabId })
            : null
        const fallback = !selected && routedConversationId ? conversationsById.get(routedConversationId) ?? null : null
        const scopeId = selected?.scopeId ?? fallback?.scopeId
        const conversation = selected?.conversation ?? fallback?.conversation
        if (!scopeId || !conversation) continue
        const key = `${scopeId}:${conversation.id}`
        if (seen.has(key)) continue
        seen.add(key)

        const sanitizedMessages = BrowserShellStreamingSessionService
          .getMessages(scopeId, conversation.id)
          .map(sanitizeAttachedChatMessage)
          .filter((message): message is ChatMessage => message !== null)
        const messages = sanitizedMessages.slice(-MAX_ATTACHED_CHAT_PAGE_MESSAGES)

        snapshots.push({
          id: reference.id,
          conversationId: conversation.id,
          scopeId,
          label: conversation.label || reference.label || 'Chat',
          ...(reference.url ? { url: reference.url } : {}),
          ...(browserTabId !== null ? { tabId: `tab:${browserTabId}` } : {}),
          messages,
          messageCount: sanitizedMessages.length,
          ...(messages.length < sanitizedMessages.length ? { truncatedFromStart: true } : {}),
        })
      }

      return snapshots
    },
    [conversationsByScopeId, findConversationForTab, getSelectedConversationForTab],
  )

  const {
    prepareSendText,
    prepareSendWithContent,
    handleSendWithContent,
    handleSendPrepared,
    handleSteerPrepared,
    handleSteerWithContent,
    handleSendSeed,
  } = useChatSend({
    session,
    activeConversation,
    chatContext,
    pendingSeed,
    imageAttachments,
    quoteAttachments,
    pageReferences: currentTabPageReferences,
    clearAttachments,
    clearQuoteAttachments: onClearQuoteAttachments,
    clearPageAttachments: clearCurrentTabPageAttachments,
    persistInput: commitInput,
    resolveAttachedChatPages,
    updateConversationLabel,
    beginConversationTurn: hostActions.beginConversationTurn,
    editorRef,
    clearEditorContent: () => clearSubmittedComposerEditorContent(editorRef),
    draftVersion: composerDraftVersion,
    preSendGate: (prepared) => {
      const provider = (prepared.runtime ?? chatContext.runtime).provider
      // A provider that is not connected cannot run the turn at all, so this
      // comes before the cost warning about resuming a stale session.
      const connectGate = agentConnectGateRef.current
      return (connectGate ? connectGate.gate(prepared, provider) : Promise.resolve(false)).then((held) => {
        if (held) return true
        const gate = staleResumeGateRef.current
        if (!gate) return false
        return gate.gate(prepared, activeConversation.conversation.id, provider)
      })
    },
  })

  // Latest-value assignment (same idiom as useLatestRef): the composer
  // extensions memo above closes over this ref, but the send hook is only in
  // scope here. A provider slash command (/compact) sends immediately as its
  // own turn, bypassing the stale-resume gate — compaction IS the gate's
  // mitigation, re-prompting would loop.
  runSlashCommandRef.current = (text: string) => {
    void (async () => {
      const prepared = await prepareSendText(text, [])
      if (prepared) await handleSendPrepared(prepared)
    })().catch(() => undefined)
  }

  const handleQueueWithContent = React.useCallback(
    async (content: { text: string; html: string }, steerError?: string) => {
      const prepared = await prepareSendWithContent(content)
      if (!prepared) return

      // Interactive extras run at ENQUEUE time — the store's drain is uniform
      // and headless, so anything needing this surface's context happens now.
      hostActions.beginConversationTurn(
        activeConversation.scopeId,
        activeConversation.conversation.id,
        prepared.runtime ?? chatContext.runtime,
      )
      void maybeGenerateConversationTitle({
        conversationId: activeConversation.conversation.id,
        currentLabel: activeConversation.conversation.label,
        context: chatContext,
        pendingSeed,
        userMessage: prepared.text,
        onTitle: (title) => {
          updateConversationLabel(
            activeConversation.scopeId,
            activeConversation.conversation.id,
            title,
          )
        },
      })
      browserShellQueuedMessagesStore.enqueue({
        scopeId: activeConversation.scopeId,
        sessionId: chatContext.identity.sessionId,
        conversationId: activeConversation.conversation.id,
        origin: 'composer',
        steerError,
        text: prepared.displayText,
        inputText: content.text,
        html: content.html,
        quoteAttachments: [...quoteAttachments],
        prepared,
        // Snapshot the send context so the store's drain can deliver this
        // with the same runtime/body stamping whether or not we stay mounted.
        chatContext,
      })
      commitInput('')
      clearSubmittedComposerEditorContent(editorRef)
      clearAttachments()
      onClearQuoteAttachments()
      clearCurrentTabPageAttachments()
    },
    [
      activeConversation.conversation.id,
      activeConversation.conversation.label,
      activeConversation.scopeId,
      chatContext,
      clearAttachments,
      clearCurrentTabPageAttachments,
      commitInput,
      editorRef,
      hostActions,
      onClearQuoteAttachments,
      pendingSeed,
      prepareSendWithContent,
      quoteAttachments,
      updateConversationLabel,
    ],
  )

  const clearComposerAfterHeldSend = React.useCallback(() => {
    commitInput('')
    clearSubmittedComposerEditorContent(editorRef)
    clearAttachments()
    onClearQuoteAttachments()
    clearCurrentTabPageAttachments()
  }, [
    clearAttachments,
    clearCurrentTabPageAttachments,
    commitInput,
    editorRef,
    onClearQuoteAttachments,
  ])
  const proceedHeldStaleSend = React.useCallback((held: PreparedChatSend) => {
    // The composer stays editable while a send is held. If the draft changed
    // since, the held send still goes out, but what is there now is kept.
    if (heldSendStillOwnsDraft(held)) clearComposerAfterHeldSend()
    void handleSendPrepared(held).catch(() => undefined)
  }, [clearComposerAfterHeldSend, handleSendPrepared, heldSendStillOwnsDraft])
  const summarizeThenSendHeldSend = React.useCallback((held: PreparedChatSend, summarizeCommand: string) => {
    // Sequencing rides the host-owned queue: the compact command is enqueued
    // ahead of the held message and the store drains in order, waiting for
    // the compact turn to settle before delivering the message. If preparing
    // the compact send fails, the held message just drains as a plain send.
    const heldQuoteAttachments = [...quoteAttachments]
    hostActions.beginConversationTurn(
      activeConversation.scopeId,
      activeConversation.conversation.id,
      held.runtime ?? chatContext.runtime,
    )
    if (heldSendStillOwnsDraft(held)) clearComposerAfterHeldSend()
    void (async () => {
      const enqueue = (
        prepared: PreparedChatSend,
        inputText: string,
        queuedQuoteAttachments: readonly ChatSurfaceQuoteAttachment[],
      ) => {
        browserShellQueuedMessagesStore.enqueue({
          scopeId: activeConversation.scopeId,
          sessionId: chatContext.identity.sessionId,
          conversationId: activeConversation.conversation.id,
          origin: 'composer',
          text: prepared.displayText,
          inputText,
          html: '',
          quoteAttachments: [...queuedQuoteAttachments],
          prepared,
          chatContext,
        })
      }
      try {
        const compact = await prepareSendText(summarizeCommand, [])
        if (compact) enqueue(compact, summarizeCommand, [])
      } catch {
        // Fall through: the held message still drains as a plain send.
      }
      enqueue(held, held.text, heldQuoteAttachments)
    })()
  }, [
    activeConversation.conversation.id,
    activeConversation.scopeId,
    chatContext,
    clearComposerAfterHeldSend,
    heldSendStillOwnsDraft,
    hostActions,
    prepareSendText,
    quoteAttachments,
  ])
  const requestStaleResumeAdvice = React.useCallback(
    (request: Parameters<typeof window.browserShell.chatTurnResumeAdvice>[0]) =>
      window.browserShell.chatTurnResumeAdvice(request),
    [],
  )
  const dismissStaleResumeWarning = React.useCallback(
    (request: Parameters<typeof window.browserShell.chatResumeWarningDismiss>[0]) =>
      window.browserShell.chatResumeWarningDismiss(request),
    [],
  )
  const staleResumeGate = useStaleResumeGate<PreparedChatSend>({
    requestAdvice: requestStaleResumeAdvice,
    dismissWarning: dismissStaleResumeWarning,
    onProceed: proceedHeldStaleSend,
    onSummarizeFirst: summarizeThenSendHeldSend,
  })
  staleResumeGateRef.current = staleResumeGate

  const { statuses: agentAuthStatuses } = useAgentAuthStatuses()
  const agentConnectionStatus = React.useMemo(
    () => buildProviderConnectionStatus(agentAuthStatuses),
    [agentAuthStatuses],
  )
  const connectAgentHarness = React.useCallback(
    (provider: string) => window.browserShell.connectAgentHarness({ provider }),
    [],
  )
  const checkAgentHarness = React.useCallback(
    (provider: string) => window.browserShell.connectAgentHarness({ provider, mode: 'check' }),
    [],
  )
  const openAgentSettings = React.useCallback(() => {
    void window.browserShell.openSettings({ section: 'chat' })
  }, [])
  const activeConversationIdRef = useLatestRef(activeConversation.conversation.id)
  const proceedConnectHeldSend = React.useCallback((held: PreparedChatSend) => {
    const conversationId = activeConversation.conversation.id
    void deliverConnectHeldSend(held, {
      staleResumeGate: staleResumeGateRef.current,
      conversationId,
      provider: (held.runtime ?? chatContext.runtime).provider,
      // Sending clears the composer, so nothing may have changed in it either.
      isStillCurrent: () => activeConversationIdRef.current === conversationId
        && heldSendStillOwnsDraft(held),
      send: proceedHeldStaleSend,
    }).catch(() => undefined)
  }, [activeConversation.conversation.id, activeConversationIdRef, chatContext.runtime, heldSendStillOwnsDraft, proceedHeldStaleSend])
  const agentConnectGate = useAgentConnectGate<PreparedChatSend>({
    connectionStatus: agentConnectionStatus,
    scopeKey: activeConversation.conversation.id,
    connect: connectAgentHarness,
    check: checkAgentHarness,
    openSettings: openAgentSettings,
    onProceed: proceedConnectHeldSend,
    // The banner takes the place of an error left by an earlier attempt.
    onHold: session.clearError,
  })
  agentConnectGateRef.current = agentConnectGate
  // A send held for sign-in is given up once the draft it came from changes;
  // delivering it would clear what the user has written or attached since.
  const lastDraftHtmlRef = React.useRef<string | null>(null)
  const handleInputContentChange = React.useCallback<typeof setInputContent>((content) => {
    const html = content.html ?? content.text
    if (lastDraftHtmlRef.current !== html) {
      lastDraftHtmlRef.current = html
      noteComposerDraftChanged()
    }
    setInputContent(content)
  }, [noteComposerDraftChanged, setInputContent])
  const composerAttachmentsKey = `${imageAttachments.map(item => item.id).join(',')}|${quoteAttachments.map(item => item.id).join(',')}`
  React.useEffect(() => {
    noteComposerDraftChanged()
  }, [composerAttachmentsKey, noteComposerDraftChanged])

  const handleSteerWithContentOrQueue = React.useCallback(
    async (content: { text: string; html: string }): Promise<boolean> => {
      if (isStreaming && !canSteerActiveTurn) {
        // Turn is settling (final text produced, no active work) — queue instead
        // of steering so the message drains as the next normal turn.
        await handleQueueWithContent(content, 'The active turn is finishing.')
        return false
      }
      const steered = await handleSteerWithContent(content)
      if (!steered) {
        // Not delivered, per the turn.steer contract: the harness refused the
        // message (turn ended mid-flight, or the provider can't steer at
        // all). Queue it so it drains as the next turn — this composer is the
        // recovery point that makes steer-or-queue uniform across providers.
        await handleQueueWithContent(content, 'The active turn could not accept this message.')
        return false
      }
      return true
    },
    [
      canSteerActiveTurn,
      handleQueueWithContent,
      handleSteerWithContent,
      isStreaming,
    ],
  )

  // No drain effect here: the queued-messages store owns the single drain
  // loop for every surface (it watches the streaming session and sends
  // headlessly). This composer only renders chips and edits the queue.

  const handleQueuedDelete = React.useCallback((id: string) => {
    browserShellQueuedMessagesStore.remove(
      activeConversation.scopeId,
      activeConversation.conversation.id,
      id,
    )
  }, [activeConversation.conversation.id, activeConversation.scopeId])

  const handleQueuedEdit = React.useCallback(
    (id: string) => {
      const queuedMessage = queuedMessages[queuedMessages.length - 1]
      if (!queuedMessage || queuedMessage.id !== id) return

      browserShellQueuedMessagesStore.remove(
        activeConversation.scopeId,
        activeConversation.conversation.id,
        id,
      )

      const queuedInput = queuedMessage.inputText || queuedMessage.text
      const nextInput = [queuedInput, input]
        .flatMap((part) => {
          const trimmed = part.trim()
          return trimmed ? [trimmed] : []
        })
        .join('\n\n')
      const queuedHtml = editorHtmlFromContent(queuedMessage.html, queuedInput)
      const existingHtml = input.trim()
        ? editorHtmlFromContent(inputHtmlValue, input)
        : ''
      const restoredHtml = joinEditorHtmlFragments(queuedHtml, existingHtml)
      commitInputContent({ text: nextInput, html: restoredHtml })
      const queuedImageAttachments = getPreparedImageAttachments(queuedMessage.prepared)
      if (queuedImageAttachments.length > 0) {
        void restoreAttachments(queuedImageAttachments)
      }
      onRestoreQuoteAttachments(queuedMessage.quoteAttachments)
      if (
        queuedMessageReferencesCurrentTab(
          queuedMessage.prepared,
          activeConversation.browserTabId,
        )
      ) {
        hostActions.restoreCurrentTabAttachment(activeConversation.conversation.id)
      }
      const focusRequestId = getBrowserFocusIntent()?.requestId
      const restoreEditorContent = () => {
        const editor = editorRef.current as BrowserShellRichEditorHandle | null
        if (!editor?.commands?.setContent) return
        editor.commands.setContent(restoredHtml || nextInput, {
          emitUpdate: true,
        })
        if (getBrowserFocusIntent()?.requestId === focusRequestId && document.hasFocus()) {
          editor.view?.focus?.()
        }
      }
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(restoreEditorContent)
      } else {
        window.setTimeout(restoreEditorContent, 0)
      }
    },
    [
      activeConversation.browserTabId,
      activeConversation.conversation.id,
      activeConversation.scopeId,
      commitInputContent,
      editorRef,
      hostActions,
      input,
      inputHtmlValue,
      onRestoreQuoteAttachments,
      queuedMessages,
      restoreAttachments,
    ],
  )

  const handleQueuedSteer = React.useCallback(
    (id: string) => {
      const queuedMessage = queuedMessages.find((message) => message.id === id)
      if (!queuedMessage) return

      if (isStreaming && !canSteerActiveTurn) {
        // Turn is settling — leave the message queued to drain as the next turn.
        return
      }
      const scopeId = activeConversation.scopeId
      const conversationId = activeConversation.conversation.id
      if (!browserShellQueuedMessagesStore.beginSteerReservation(scopeId, conversationId)) {
        return
      }
      const finishSteerReservation = () => {
        browserShellQueuedMessagesStore.endSteerReservation(scopeId, conversationId)
        browserShellQueuedMessagesStore.requestDrain(scopeId, conversationId)
      }
      browserShellQueuedMessagesStore.remove(scopeId, conversationId, id)
      if (isStreaming) {
        void handleSteerPrepared(queuedMessage.prepared)
          .then((steered) => {
            if (steered) return
            browserShellQueuedMessagesStore.requeueFront({ ...queuedMessage, steerError: 'The active turn could not accept this message.' })
          })
          .catch((error: unknown) => {
            browserShellQueuedMessagesStore.requeueFront({ ...queuedMessage, steerError: error instanceof Error ? error.message : 'Steering failed.' })
          })
          .finally(finishSteerReservation)
        return
      }

      void handleSendPrepared(queuedMessage.prepared)
        .then((sent) => {
          if (sent) return
          browserShellQueuedMessagesStore.requeueFront(queuedMessage)
        })
        .catch(() => {
          browserShellQueuedMessagesStore.requeueFront(queuedMessage)
        })
        .finally(finishSteerReservation)
    },
    [
      activeConversation.conversation.id,
      activeConversation.scopeId,
      canSteerActiveTurn,
      handleSendPrepared,
      handleSteerPrepared,
      isStreaming,
      queuedMessages,
    ],
  )

  const queueFeature = React.useMemo(
    () => ({
      messages: queuedMessages.map<ChatInputQueuedMessage>((message) => ({
        id: message.id,
        text: message.text,
        steerBlockedReason: chatSteerBlockReason(message.prepared.body) ?? undefined,
        steerError: message.steerError,
      })),
      onDelete: handleQueuedDelete,
      onEdit: handleQueuedEdit,
      onSteer: handleQueuedSteer,
      onTurnOffQueueing: () => browserShellQueuedMessagesStore.clearConversation(
        activeConversation.scopeId,
        activeConversation.conversation.id,
      ),
    }),
    [
      activeConversation.conversation.id,
      activeConversation.scopeId,
      handleQueuedDelete,
      handleQueuedEdit,
      handleQueuedSteer,
      queuedMessages,
    ],
  )

  usePendingSeedDispatch({
    activeConversation,
    pendingSeed,
    pendingSeedMentionContexts,
    pendingSeedHtmlContent,
    pendingSeedImageAttachments,
    isStreaming,
    clearPendingSeedForBrowserTab,
    onSendSeed: handleSendSeed,
  })

  const projectContextFeature = React.useMemo(
    () => ({
      picker: {
        icon: <Plus className="size-4" />,
        onClick: () => fileInputRef.current?.click(),
        ariaLabel: 'Add context',
        title: 'Add context',
        disabled: !capabilities.attachments,
      },
    }),
    [capabilities.attachments, fileInputRef],
  )
  const handleOpenAttachment = React.useCallback(async (id: string) => {
    const focusRequestId = getBrowserFocusIntent()?.requestId
    const attachmentText = await attachments.readAttachmentText(id)
    if (!attachmentText) return

    const existingText = input.trim()
    const nextInput = existingText ? `${existingText}\n\n${attachmentText}` : attachmentText
    const existingHtml = existingText
      ? editorHtmlFromContent(inputHtmlValue, input)
      : ''
    const attachmentHtml = editorHtmlFromText(attachmentText)
    const restoredHtml = joinEditorHtmlFragments(existingHtml, attachmentHtml)

    commitInputContent({ text: nextInput, html: restoredHtml })
    attachments.removeAttachment(id)

    const restoreEditorContent = () => {
      const editor = editorRef.current as BrowserShellRichEditorHandle | null
      if (!editor?.commands?.setContent) return
      editor.commands.setContent(restoredHtml || nextInput, {
        emitUpdate: true,
      })
      if (getBrowserFocusIntent()?.requestId === focusRequestId && document.hasFocus()) {
        editor.view?.focus?.()
      }
    }
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(restoreEditorContent)
    } else {
      window.setTimeout(restoreEditorContent, 0)
    }
  }, [
    attachments,
    commitInputContent,
    editorRef,
    input,
    inputHtmlValue,
  ])
  const baseAttachmentFeature = React.useMemo(
    () =>
      buildChatInputAttachmentFeature(attachments, {
        enabled: capabilities.attachments,
        onOpen: handleOpenAttachment,
      }),
    [attachments, capabilities.attachments, handleOpenAttachment],
  )
  const baseAttachmentFeatureWithQuotes = React.useMemo(
    () => mergeQuoteAttachmentsIntoFeature(
      baseAttachmentFeature,
      quoteAttachments,
      onRemoveQuoteAttachment,
    ),
    [baseAttachmentFeature, onRemoveQuoteAttachment, quoteAttachments],
  )

  const currentTabPageAttachmentTabIds = React.useMemo(
    () => currentTabPageItems.flatMap((item) => {
      const tabId = browserTabIdFromPageAttachmentId(item.id)
      return tabId == null ? [] : [tabId]
    }),
    [currentTabPageItems],
  )
  const mentionedTabPageItems = React.useMemo(() => {
    try {
      void input
      void inputHtmlValue
      return buildMentionedTabAttachmentItems(editorRef.current?.getJSON(), {
        excludeTabIds: currentTabPageAttachmentTabIds,
      })
    } catch {
      return []
    }
  }, [currentTabPageAttachmentTabIds, editorRef, input, inputHtmlValue])

  const attachmentFeature = React.useMemo(
    () =>
      mergeAttachmentItems({
        baseFeature: baseAttachmentFeatureWithQuotes,
        currentTabPageItem,
        currentTabPageItems,
        mentionedTabPageItems,
        isCurrentTabAttachmentId: isPageAttachmentId,
        isMentionedTabAttachmentId,
        onRemoveCurrentTab: (id) => {
          // Removing a page card changes what a held message would send.
          noteComposerDraftChanged()
          removeCurrentTabAttachment(id)
        },
        onRemoveMentionedTab: (id) => removeMentionedTabFromEditor(editorRef.current, id),
      }),
    [
      baseAttachmentFeatureWithQuotes,
      currentTabPageItem,
      currentTabPageItems,
      editorRef,
      mentionedTabPageItems,
      noteComposerDraftChanged,
      removeCurrentTabAttachment,
    ],
  )
  const permissionsFeature = React.useMemo(
    () => ({
      value: clampPermissionModeForRuntimeProvider(runtime.provider, runtime.permissionMode ?? 'default'),
      options: permissionOptionsForRuntimeProvider(runtime.provider),
      onChange: handlePermissionModeChange,
      openDirection: 'up' as const,
      // Keep the active approval policy visible in the composer toolbar.
      hideText: false,
      shortText: false,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [handlePermissionModeChange, runtime.permissionMode, runtime.provider, runtimeCatalogsVersion],
  )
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
    [
      chatModeOptions,
      handleChatModeChange,
      runtime.chatMode,
    ],
  )
  const composerKeybindings = useComposerKeybindings()
  const modelFavorites = useChatModelFavorites()
  const modelsFeature = React.useMemo(
    () => ({
      value: modelPickerIdForRuntimeModel(runtimeModelForProvider(runtime.provider, runtime.model)),
      defaultModel: defaultChatModel,
      options: modelOptions,
      groups: modelGroups,
      presentationPolicy: modelGroups.find((group) => group.id === runtime.provider)?.presentationPolicy,
      onChange: handleModelChange,
      onDefaultModelChange: handleDefaultModelChange,
      favorites: modelFavorites,
      keybindings: composerKeybindings,
      onOpenSettings: () => window.browserShell.openSettings({ section: 'chat' }),
      // Same sign-in and banner a held message gets, not a trip to Settings.
      onConnectProvider: (provider: string) => agentConnectGateRef.current?.requestConnect(provider),
      settingsLabel: 'Harnesses',
      openDirection: 'up' as const,
    }),
    [defaultChatModel, handleDefaultModelChange, modelFavorites, composerKeybindings, handleModelChange, modelGroups, modelOptions, runtime.model, runtime.provider],
  )
  const intelligenceFeature = React.useMemo(
    () => showIntelligence ? ({
      value: runtime.intelligenceLevel,
      options: intelligenceOptions,
      defaultValue: clampRuntimeIntelligenceLevelForRuntimeModel(runtime.model),
      onChange: handleIntelligenceChange,
    }) : false,
    [handleIntelligenceChange, intelligenceOptions, runtime.intelligenceLevel, runtime.model, showIntelligence],
  )
  const speedFeature = React.useMemo(
    () => showSpeed ? ({
      value: runtime.speed,
      options: speedOptions,
      onChange: handleSpeedChange,
    }) : false,
    [handleSpeedChange, runtime.speed, showSpeed, speedOptions],
  )
  const handleEditorReady = React.useCallback(
    (ref: React.MutableRefObject<unknown>) => {
      editorRef.current = ref.current as BrowserShellChatEditorHandle | null
      onEditorReady?.()
    },
    [editorRef, onEditorReady],
  )
  const handleComposerBlur = React.useCallback(() => {
    exitBrowserShellComposerSuggestions(editorRef.current)
    flushInput()
  }, [editorRef, flushInput])
  const handleComposerFocus = React.useCallback(() => {
    onComposerFocus()
    prewarmChat()
  }, [onComposerFocus, prewarmChat])
  const editorFeature = React.useMemo(
    () => ({
      htmlValue: inputHtmlValue,
      workspacePath: chatContext.identity.cwdPath,
      extensions: inputExtensions,
      onLongTextPaste: capabilities.attachments ? attachments.addPastedText : undefined,
      onContentChange: handleInputContentChange,
      onEditorReady: handleEditorReady,
      onFocus: handleComposerFocus,
      onSendWithContent: handleSendWithContent,
      onQueueWithContent: handleQueueWithContent,
      onSteerWithContent: handleSteerWithContentOrQueue,
      isSendBlocked: (editor: BrowserShellTabMentionEditorHandle | null) => {
        if (!editor?.state) return false
        const mentionState = browserTabMentionPluginKey.getState(editor.state)
        if (mentionState?.active === true) return true
        return isBrowserShellSkillSuggestionSendBlocked(editor)
      },
      onBlur: handleComposerBlur,
    }),
    [
      chatContext.identity.cwdPath,
      handleComposerBlur,
      handleComposerFocus,
      handleEditorReady,
      handleQueueWithContent,
      handleSendWithContent,
      handleSteerWithContentOrQueue,
      inputHtmlValue,
      inputExtensions,
      attachments.addPastedText,
      capabilities.attachments,
      handleInputContentChange,
    ],
  )
  const shortcutsFeature = React.useMemo(
    () => ({
      onNewChatTab: () => {
        createConversationInScope(activeConversation.scopeId, activeConversation.browserTabId, DEFAULT_CHAT_CHROME_TITLE)
      },
      onCloseChatTab: () => {
        removeConversation(
          activeConversation.scopeId,
          activeConversation.browserTabId,
          activeConversation.conversation.id,
        )
      },
    }),
    [
      activeConversation.browserTabId,
      activeConversation.conversation.id,
      activeConversation.scopeId,
      createConversationInScope,
      removeConversation,
    ],
  )
  const [machineSelectionBusy, setMachineSelectionBusy] = React.useState(false)
  const handleRequestMachineSwitch = React.useCallback((prompt: string) => {
    void (async () => {
      const prepared = await prepareSendText(prompt, [])
      if (prepared) await handleSendPrepared(prepared)
    })().catch(() => undefined)
  }, [handleSendPrepared, prepareSendText])

  const composerController = React.useMemo<ChatComposerController>(
    () => ({
      activityContent,
      questionContent,
      input,
      setInput,
      isStreaming,
      enterDuringTurn,
      onStop: session.stop,
      sendDisabled: machineSelectionBusy,
      projectContext: projectContextFeature,
      permissions: permissionsFeature,
      providers: modesFeature,
      models: modelsFeature,
      intelligence: intelligenceFeature,
      speed: speedFeature,
      contextUsage: false,
      attachments: attachmentFeature,
      queue: queueFeature,
      promptHistory: promptHistoryFeature,
      preSendNotice: staleResumeGate.notice,
      connectBanner: <AgentConnectBanner banner={agentConnectGate.banner} />,
      editor: editorFeature,
      shortcuts: shortcutsFeature,
      showBranchDropdown,
      branchCopyToastContextKey: activeConversation.browserTabId,
      branchProjectPath: chatContext.identity.projectPath,
      machineConversationId: activeConversation.conversation.id,
      machineHasMessages: session.agentRuns.length > 0,
      onRequestMachineSwitch: handleRequestMachineSwitch,
      onMachineBusyChange: setMachineSelectionBusy,
    }),
    [
      activeConversation.browserTabId,
      activeConversation.conversation.id,
      session.agentRuns.length,
      activityContent,
      questionContent,
      attachmentFeature,
      chatContext.identity.projectPath,
      editorFeature,
      enterDuringTurn,
      handleRequestMachineSwitch,
      input,
      intelligenceFeature,
      isStreaming,
      machineSelectionBusy,
      modelsFeature,
      modesFeature,
      permissionsFeature,
      projectContextFeature,
      promptHistoryFeature,
      queueFeature,
      session.stop,
      setInput,
      shortcutsFeature,
      showBranchDropdown,
      speedFeature,
      staleResumeGate.notice,
      agentConnectGate.banner,
    ],
  )

  return (
    <ChatComposerCore controller={composerController} />
  )
}

export const ChatComposerCore = React.memo(function ChatComposerCore({
  controller,
}: ChatComposerCoreProps) {
  const [movedLocalCwd, setMovedLocalCwd] = React.useState<string | null>(null)
  React.useEffect(() => {
    setMovedLocalCwd(null)
  }, [controller.machineConversationId])

  const effectiveBranchProjectPath = movedLocalCwd ?? controller.branchProjectPath ?? null
  const showBranchDropdown = (controller.showBranchDropdown || Boolean(movedLocalCwd))
    && Boolean(effectiveBranchProjectPath || controller.branchLifecycleStatus)

  return (
    <div className="browser-shell-chat-composer-stack">
      {controller.connectBanner}
      {(showBranchDropdown || Boolean(controller.machineConversationId)) ? (
        <div className="newtab-controls chat-input-project-strip">
          <ChatBranchDropdown
            copyToastContextKey={controller.branchCopyToastContextKey}
            fallbackBranchName={controller.branchFallbackName}
            lifecycleStatus={showBranchDropdown ? controller.branchLifecycleStatus : undefined}
            projectGit={controller.branchProjectGit}
            projectPath={showBranchDropdown ? effectiveBranchProjectPath : null}
          />
          {controller.machineConversationId ? (
            <ChatMachineDropdown
              conversationId={controller.machineConversationId}
              projectPath={effectiveBranchProjectPath}
              hasMessages={Boolean(controller.machineHasMessages)}
              onRequestAgentSwitch={controller.onRequestMachineSwitch}
              onBusyChange={controller.onMachineBusyChange}
              onLocalCwdChange={setMovedLocalCwd}
            />
          ) : null}
        </div>
      ) : null}
      <ChatInput
        value={controller.input}
        onChange={controller.setInput}
        activityContent={controller.activityContent}
        questionContent={controller.questionContent}
        placeholder={controller.placeholder}
        isStreaming={controller.isStreaming}
        enterDuringTurn={controller.enterDuringTurn}
        onStop={controller.onStop}
        sendDisabled={controller.sendDisabled}
        projectContext={controller.projectContext}
        permissions={controller.permissions}
        providers={controller.providers}
        models={controller.models}
        intelligence={controller.intelligence}
        speed={controller.speed}
        contextUsage={controller.contextUsage}
        attachments={controller.attachments}
        queue={controller.queue}
        promptHistory={controller.promptHistory}
        preSendNotice={controller.preSendNotice}
        shellClassName={controller.shellClassName}
        editor={controller.editor}
        shortcuts={controller.shortcuts}
        focusHint={controller.focusHint}
      />
    </div>
  )
})
