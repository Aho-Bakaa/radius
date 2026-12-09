/**
 * Window-level event bus that fans newtab-page signals (start-chat,
 * attach/remove-project, ready) out from the contentview observer to the
 * renderer hooks that react to them. Centralised here so the dispatch +
 * subscribe pair for each event lives in one place instead of being repeated
 * in `use-contentview-runtime.ts`.
 */

import type {
  BrowserTabAttachmentDescriptor,
  ChatAttachment,
  ChatQuoteAttachment,
  MentionContextDescriptor,
} from '@inspector/contracts'
import type { BrowserShellChatMode, BrowserShellPermissionMode } from '@shared/chat/contracts'
import { isBrowserShellPermissionMode } from '@shared/chat/agent-permission-settings'
import type { NewtabStartChatPayload, NewtabStartChatResult } from '@shared/internal-pages/newtab-commands'
import type { BrowserShellWorkspaceKind } from '@shared/worktrees/contracts'
import { debugChatSend } from '@renderer/features/chat/debug/chat-send-debug-log'

import { isChatAttachmentPayload } from './newtab-command-table'

type NewtabEventDetailWithTabId = { browserTabId: number }
export type NewtabNavigationMode = 'push' | 'replace'

export interface NewtabRuntimeSelectionRequest {
  provider: string
  model: string
  credentialSource?: string
  intelligenceLevel?: string
  speed?: string
  permissionMode?: BrowserShellPermissionMode
  chatMode?: BrowserShellChatMode
}

interface NewtabEventBridge<T extends object> {
  dispatch: (detail: T) => void
  subscribe: (handler: (detail: T) => void) => () => void
}

function createNewtabEventBridge<T extends object>(
  eventName: string,
  isValid: (detail: T | undefined) => detail is T,
): NewtabEventBridge<T> {
  return {
    dispatch(detail: T): void {
      window.dispatchEvent(new CustomEvent(eventName, { detail }))
    },
    subscribe(handler: (detail: T) => void): () => void {
      const onEvent = (event: Event) => {
        const detail = (event as CustomEvent<T>).detail
        if (isValid(detail)) handler(detail)
      }
      window.addEventListener(eventName, onEvent)
      return () => window.removeEventListener(eventName, onEvent)
    },
  }
}

function hasBrowserTabId(detail: NewtabEventDetailWithTabId | undefined): detail is NewtabEventDetailWithTabId {
  return typeof detail?.browserTabId === 'number'
}

function isQuoteAttachments(value: unknown): value is ChatQuoteAttachment[] | undefined {
  return value === undefined || (
    Array.isArray(value)
    && value.every((item) => (
      item !== null
      && typeof item === 'object'
      && typeof (item as Partial<ChatQuoteAttachment>).id === 'string'
      && typeof (item as Partial<ChatQuoteAttachment>).text === 'string'
    ))
  )
}

export type NewtabStartChatRequest = NewtabEventDetailWithTabId & Omit<NewtabStartChatPayload, 'runtime'> & {
  navigationMode?: NewtabNavigationMode
  runtime?: NewtabRuntimeSelectionRequest
  /** Host-local reply; never supplied by an internal page payload. */
  respond?: (result: NewtabStartChatResult) => void
}
export type NewtabAttachFilesRequest = NewtabEventDetailWithTabId
export type NewtabAttachProjectRequest = NewtabEventDetailWithTabId
export type NewtabRemoveProjectRequest = NewtabEventDetailWithTabId
export type WorktreeFailureActionRequest = NewtabEventDetailWithTabId & {
  action: 'retry' | 'close-group' | 'show-error'
  workspaceId: string
}
export type NewtabSelectRecentProjectRequest = NewtabEventDetailWithTabId & {
  path: string
  label: string
  kind?: BrowserShellWorkspaceKind
  workspaceId?: string
  sourceProjectPath?: string
}
export type NewtabReadyRequest = NewtabEventDetailWithTabId

function isNavigationMode(value: unknown): value is NewtabNavigationMode {
  return value === undefined || value === 'push' || value === 'replace'
}

function isRuntimeSelection(value: unknown): value is NewtabRuntimeSelectionRequest | undefined {
  if (value === undefined) return true
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<NewtabRuntimeSelectionRequest>
  if (typeof candidate.provider !== 'string' || candidate.provider.length === 0) return false
  if (typeof candidate.model !== 'string' || candidate.model.length === 0) return false
  if (candidate.intelligenceLevel !== undefined && typeof candidate.intelligenceLevel !== 'string') return false
  if (candidate.speed !== undefined && typeof candidate.speed !== 'string') return false
  const validPermissionMode = candidate.permissionMode === undefined
    || isBrowserShellPermissionMode(candidate.permissionMode)
  const validChatMode = (
    candidate.chatMode === undefined
    || candidate.chatMode === 'agent'
    || candidate.chatMode === 'plan'
  )
  return validPermissionMode && validChatMode
}

function isMentionContexts(value: unknown): value is MentionContextDescriptor[] | undefined {
  if (value === undefined) return true
  if (!Array.isArray(value)) return false
  return value.every((item) => {
    if (!item || typeof item !== 'object') return false
    const candidate = item as Partial<MentionContextDescriptor>
    return typeof candidate.path === 'string' && candidate.path.length > 0
  })
}

function isImageAttachments(value: unknown): value is ChatAttachment[] | undefined {
  if (value === undefined) return true
  if (!Array.isArray(value)) return false
  return value.every(isChatAttachmentPayload)
}

function isTabAttachments(value: unknown): value is BrowserTabAttachmentDescriptor[] | undefined {
  if (value === undefined) return true
  if (!Array.isArray(value)) return false
  return value.every((item) => {
    if (!item || typeof item !== 'object') return false
    const candidate = item as Partial<BrowserTabAttachmentDescriptor>
    return (
      (candidate.kind === 'browser-tab' || candidate.kind === 'tab-group' || candidate.kind === 'all-tabs')
      && Array.isArray(candidate.tabIds)
      && candidate.tabIds.every((tabId) => typeof tabId === 'string' && tabId.length > 0)
      && (candidate.tabId === undefined || typeof candidate.tabId === 'string')
      && (candidate.url === undefined || typeof candidate.url === 'string')
      && (candidate.title === undefined || typeof candidate.title === 'string')
    )
  })
}

const startChat = createNewtabEventBridge<NewtabStartChatRequest>(
  'browser-shell:newtab-start-chat',
  (detail): detail is NewtabStartChatRequest =>
    typeof detail?.prompt === 'string'
    && hasBrowserTabId(detail)
    && isNavigationMode(detail.navigationMode)
    && isRuntimeSelection(detail.runtime)
    && isMentionContexts(detail.mentionContexts)
    && (detail.htmlContent === undefined || typeof detail.htmlContent === 'string')
    && isImageAttachments(detail.imageAttachments)
    && isQuoteAttachments(detail.quoteAttachments)
    && (detail.clientMessageId === undefined || typeof detail.clientMessageId === 'string')
    && (detail.displayText === undefined || typeof detail.displayText === 'string')
    && isTabAttachments(detail.tabAttachments),
)

const attachProject = createNewtabEventBridge<NewtabAttachProjectRequest>(
  'browser-shell:newtab-attach-project',
  (detail): detail is NewtabAttachProjectRequest => hasBrowserTabId(detail),
)

const attachFiles = createNewtabEventBridge<NewtabAttachFilesRequest>(
  'browser-shell:newtab-attach-files',
  (detail): detail is NewtabAttachFilesRequest => hasBrowserTabId(detail),
)

const removeProject = createNewtabEventBridge<NewtabRemoveProjectRequest>(
  'browser-shell:newtab-remove-project',
  (detail): detail is NewtabRemoveProjectRequest => hasBrowserTabId(detail),
)

const worktreeFailureAction = createNewtabEventBridge<WorktreeFailureActionRequest>(
  'browser-shell:worktree-failure-action',
  (detail): detail is WorktreeFailureActionRequest => hasBrowserTabId(detail)
    && (detail.action === 'retry' || detail.action === 'close-group' || detail.action === 'show-error')
    && typeof detail.workspaceId === 'string' && detail.workspaceId.length > 0,
)

export const dispatchWorktreeFailureAction = worktreeFailureAction.dispatch
export const subscribeToWorktreeFailureAction = worktreeFailureAction.subscribe

const selectRecentProject = createNewtabEventBridge<NewtabSelectRecentProjectRequest>(
  'browser-shell:newtab-select-recent-project',
  (detail): detail is NewtabSelectRecentProjectRequest =>
    hasBrowserTabId(detail)
    && typeof detail.path === 'string'
    && detail.path.length > 0
    && typeof detail.label === 'string'
    && detail.label.length > 0
    && (
      detail.kind === undefined ||
      detail.kind === 'project' ||
      detail.kind === 'worktree'
    )
    && (detail.workspaceId === undefined || typeof detail.workspaceId === 'string')
    && (detail.sourceProjectPath === undefined || typeof detail.sourceProjectPath === 'string'),
)

const ready = createNewtabEventBridge<NewtabReadyRequest>(
  'browser-shell:newtab-ready',
  (detail): detail is NewtabReadyRequest => hasBrowserTabId(detail),
)

export const dispatchNewtabStartChat = (detail: NewtabStartChatRequest): void => {
  if (startChatSubscribers === 0 && detail.clientMessageId) {
    detail.respond?.({ clientMessageId: detail.clientMessageId, ok: false,
      error: 'Chat is not ready to accept messages. Please try again.' })
    return
  }
  debugChatSend('newtab-event:dispatch-start-chat', {
    browserTabId: detail.browserTabId,
    promptLength: detail.prompt.length,
    navigationMode: detail.navigationMode ?? null,
    hasRuntime: Boolean(detail.runtime),
    mentionContextCount: detail.mentionContexts?.length ?? 0,
    imageAttachmentCount: detail.imageAttachments?.length ?? 0,
    clientMessageId: detail.clientMessageId ?? null,
  })
  startChat.dispatch(detail)
}
let startChatSubscribers = 0
export const subscribeToNewtabStartChat = (handler: (request: NewtabStartChatRequest) => void): (() => void) => {
  const unsubscribe = startChat.subscribe(handler)
  startChatSubscribers += 1
  let subscribed = true
  return () => {
    if (!subscribed) return
    subscribed = false
    startChatSubscribers -= 1
    unsubscribe()
  }
}

/** A chat page asking for a side chat split anchored on its own tab. */
export interface ChatOpenSideChatRequest {
  browserTabId: number
  chatId: string
}

const openSideChat = createNewtabEventBridge<ChatOpenSideChatRequest>(
  'browser-shell:chat-open-side-chat',
  (detail): detail is ChatOpenSideChatRequest => hasBrowserTabId(detail)
    && typeof detail.chatId === 'string' && detail.chatId.length > 0,
)

export const dispatchChatOpenSideChat = openSideChat.dispatch
export const subscribeToChatOpenSideChat = openSideChat.subscribe

export const dispatchNewtabAttachProject = attachProject.dispatch
export const subscribeToNewtabAttachProject = attachProject.subscribe

export const dispatchNewtabAttachFiles = attachFiles.dispatch
export const subscribeToNewtabAttachFiles = attachFiles.subscribe

export const dispatchNewtabRemoveProject = removeProject.dispatch
export const subscribeToNewtabRemoveProject = removeProject.subscribe

export const dispatchNewtabSelectRecentProject = selectRecentProject.dispatch
export const subscribeToNewtabSelectRecentProject = selectRecentProject.subscribe

export const dispatchNewtabReady = ready.dispatch
export const subscribeToNewtabReady = ready.subscribe
