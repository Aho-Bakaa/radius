import type {
  BrowserTabAttachmentDescriptor,
  ChatAttachment,
  ChatQuoteAttachment,
  MentionContextDescriptor,
} from '@inspector/contracts'
import { debugChatSend } from '@renderer/features/chat/debug/chat-send-debug-log'
import { recordChatDeliveryDiagnostic } from '@shared/observability/chat-delivery-diagnostics'
import {
  setBrowserShellChatContext,
} from '@renderer/features/chat/host/browser-shell-chat-context-registry'
import {
  rendererChatContextService,
  type BrowserShellChatContext,
} from '@renderer/features/chat/host/renderer-chat-context-service'
import {
  rendererChatConversationService,
  type RendererChatConversationService,
} from '@renderer/features/chat/host/renderer-chat-conversation-service'
import {
  rendererChatRuntimeService,
  type RendererChatRuntimeService,
} from '@renderer/features/chat/host/renderer-chat-runtime-service'
import { isRuntimeProvider } from '@renderer/features/chat/runtime/browser-shell-runtime-provider-data'
import {
  resolveBrowserShellRuntimeSelection,
} from '@renderer/features/chat/runtime/browser-shell-runtime-selection'
import {
  maybeGenerateConversationTitle,
  type MaybeGenerateConversationTitleOptions,
} from '@renderer/features/chat/services/chat-title-service'
import {
  rendererProfilesStore,
  type RendererProfilesStore,
} from '@renderer/features/profiles/state/renderer-profiles-store'
import type { NativeBrowserShellTabsSource } from '@renderer/features/native-shell/native-browser-shell-tabs-source'
import {
  subscribeToChatOpenSideChat,
  subscribeToNewtabStartChat,
  type ChatOpenSideChatRequest,
  type NewtabStartChatRequest,
} from '@renderer/features/tabs/internal-pages/newtab-events'
import { openSelectionSideChat } from '@renderer/features/chat/open-page-chat-split'
import { DEFAULT_CHAT_CHROME_TITLE } from '@renderer/features/tabs/lib/browser-tab-title'
import type { SplitDirection } from '@renderer/features/tabs/lib/tab-slots'
import type { ActiveConversationIdentity, ProjectRecord } from '@renderer/features/chat/context/chat-conversations-state'
import { rendererChatHostStore } from '@renderer/features/chat/host/renderer-chat-host-store'
import { resolveNewChatWorkspace, assertNewChatWorkspace } from '@renderer/features/chat/lib/chat-workspace-inheritance'
import type {
  BrowserShellChatMode,
  BrowserShellPermissionMode,
  BrowserShellRuntimeProvider,
} from '@shared/chat/contracts'
import type { BrowserShellChatConversationIndexEntry } from '@shared/chat/history-contracts'
import {
  parsePiCodexIntelligenceLevel,
  parsePiCodexSpeed,
} from '@shared/pi/codex-runtime-settings'
import { buildRadiusCoreChatPageUrl, parseChatPageUrl, parseSubagentPageUrl } from '@shared/chat/chat-url'
import type { NewtabStartChatResult } from '@shared/internal-pages/newtab-commands'

interface InitialChatTransaction {
  identity?: ActiveConversationIdentity
  accepted?: Extract<NewtabStartChatResult, { ok: true }>
  pending?: Promise<NewtabStartChatResult>
  resolve?: (result: NewtabStartChatResult) => void
}

export interface ChatTabRuntimeRequest {
  provider: string
  model: string
  credentialSource?: string
  intelligenceLevel?: string
  speed?: string
  permissionMode?: BrowserShellPermissionMode
  chatMode?: BrowserShellChatMode
}

export interface OpenChatInCurrentTabOptions {
  browserTabId?: number
  chatId?: string
  seedPrompt?: string
  seedMentionContexts?: MentionContextDescriptor[]
  seedHtmlContent?: string
  seedImageAttachments?: ChatAttachment[]
  forceNewConversation?: boolean
  navigationMode?: 'push' | 'replace'
  transitionInPlace?: boolean
  runtime?: ChatTabRuntimeRequest
  initialMessage?: {
    clientMessageId: string
    text: string
    displayText: string
    htmlContent?: string
    mentionContexts?: MentionContextDescriptor[]
    imageAttachments?: ChatAttachment[]
    quoteAttachments?: ChatQuoteAttachment[]
    tabAttachments?: BrowserTabAttachmentDescriptor[]
  }
}

export interface OpenChatInNewTabOptions {
  browserTabId?: number
  chatId?: string
  seedPrompt?: string
}

export interface OpenChatSplitOptions extends OpenChatInNewTabOptions {
  direction?: SplitDirection
}

export interface OpenOrFocusChatTabOptions {
  browserTabId?: number
  chatId: string
  seedPrompt?: string
  historyItem?: BrowserShellChatConversationIndexEntry
}

type ChatTabRoutingSource = Pick<NativeBrowserShellTabsSource, 'getSnapshot'>

type ChatTabRoutingConversations = Pick<
  RendererChatConversationService,
  | 'createConversation'
  | 'getBrowserTabExtras'
  | 'openConversationForSurface'
  | 'selectConversationForTab'
  | 'setPendingSeedForBrowserTab'
  | 'updateConversationLabel'
>

type ChatTabRoutingRuntime = Pick<
  RendererChatRuntimeService,
  'beginConversationTurn' | 'getRuntimeSelection' | 'setRuntimeSelection'
>

export interface RendererNewtabStartChatEvents {
  available: () => boolean
  subscribeOpenChatFromHistory: (
    listener: (item: BrowserShellChatConversationIndexEntry) => void,
  ) => () => void
  subscribeStartChat: (listener: (request: NewtabStartChatRequest) => void) => () => void
  /** Optional so a host without side chats simply never receives the request. */
  subscribeOpenSideChat?: (listener: (request: ChatOpenSideChatRequest) => void) => () => void
}

export interface RendererChatTabRoutingEffects {
  enqueueMessage: (
    context: BrowserShellChatContext,
    message: NonNullable<OpenChatInCurrentTabOptions['initialMessage']>,
  ) => unknown | Promise<unknown>
  generateTitle: (options: MaybeGenerateConversationTitleOptions) => Promise<void>
  publishContext: (
    scopeId: string,
    sessionId: string,
    context: BrowserShellChatContext,
  ) => void
}

function normalizeChatTabRuntime(
  request?: ChatTabRuntimeRequest,
):
  | {
      provider: BrowserShellRuntimeProvider
      model: string
      credentialSource?: string
      intelligenceLevel: ReturnType<typeof parsePiCodexIntelligenceLevel>
      speed: ReturnType<typeof parsePiCodexSpeed>
      permissionMode?: BrowserShellPermissionMode
      chatMode?: BrowserShellChatMode
    }
  | null {
  if (!request || !isRuntimeProvider(request.provider)) return null
  return {
    provider: request.provider,
    model: request.model,
    ...(request.credentialSource ? { credentialSource: request.credentialSource } : {}),
    intelligenceLevel: parsePiCodexIntelligenceLevel(request.intelligenceLevel),
    speed: parsePiCodexSpeed(request.speed),
    ...(request.permissionMode ? { permissionMode: request.permissionMode } : {}),
    ...(request.chatMode ? { chatMode: request.chatMode } : {}),
  }
}

function optionsFromNewtabRequest(
  request: NewtabStartChatRequest,
): OpenChatInCurrentTabOptions {
  const {
    prompt,
    browserTabId,
    navigationMode,
    runtime,
    mentionContexts,
    htmlContent,
    imageAttachments,
    clientMessageId,
    displayText,
    quoteAttachments,
    tabAttachments,
  } = request
  return {
    browserTabId,
    navigationMode,
    runtime,
    forceNewConversation: true,
    transitionInPlace: true,
    ...(clientMessageId
      ? {
          initialMessage: {
            clientMessageId,
            text: prompt,
            displayText: displayText?.trim() || prompt,
            htmlContent,
            mentionContexts,
            imageAttachments,
            quoteAttachments,
            tabAttachments,
          },
        }
      : {
          seedPrompt: prompt,
          seedMentionContexts: mentionContexts,
          seedHtmlContent: htmlContent,
          seedImageAttachments: imageAttachments,
        }),
  }
}

/**
 * Window-lifetime chat-page routing transaction.
 *
 * The service joins the Electron-owned target tab to the renderer-owned chat
 * conversation/runtime stores, then navigates that exact tab. It deliberately
 * does not own a second tab or conversation model.
 */
export class RendererChatTabRoutingService {
  private owner: object | null = null
  private source: ChatTabRoutingSource | null = null
  private unsubscribeEvents: Array<() => void> = []
  private readonly initialChats = new Map<number, Map<string, InitialChatTransaction>>()

  constructor(
    private readonly profiles: Pick<RendererProfilesStore, 'getSnapshot'> = rendererProfilesStore,
    private readonly conversations: ChatTabRoutingConversations = rendererChatConversationService,
    private readonly runtime: ChatTabRoutingRuntime = rendererChatRuntimeService,
    private readonly context: Pick<typeof rendererChatContextService, 'resolveChatContext'> =
      rendererChatContextService,
    private readonly events: RendererNewtabStartChatEvents = {
      available: () => typeof window !== 'undefined',
      subscribeOpenChatFromHistory: (listener) => {
        const subscribe = window.browserShell?.onOpenChatFromHistory
        return typeof subscribe === 'function' ? subscribe(listener) : () => {}
      },
      subscribeStartChat: subscribeToNewtabStartChat,
      subscribeOpenSideChat: subscribeToChatOpenSideChat,
    },
    private readonly effects: RendererChatTabRoutingEffects = {
      enqueueMessage: async (context, message) => {
        const { enqueuePageChatMessage } = await import(
          '@renderer/features/chat/host/browser-shell-queued-messages-store'
        )
        return enqueuePageChatMessage(context, message)
      },
      generateTitle: maybeGenerateConversationTitle,
      publishContext: setBrowserShellChatContext,
    },
    private readonly readProject: (id: string) => ProjectRecord | undefined =
      id => rendererChatHostStore.getSnapshot().projectsById[id],
    private readonly openSideChat: typeof openSelectionSideChat = openSelectionSideChat,
  ) {}

  bind(owner: object, source: ChatTabRoutingSource): void {
    if (this.owner !== owner || this.source !== source) this.stop()
    this.owner = owner
    this.source = source
    if (this.unsubscribeEvents.length === 0 && this.events.available()) {
      this.unsubscribeEvents = [
        this.events.subscribeStartChat(this.handleNewtabStartChat),
        this.events.subscribeOpenChatFromHistory(this.handleOpenChatFromHistory),
        ...(this.events.subscribeOpenSideChat
          ? [this.events.subscribeOpenSideChat(this.handleOpenSideChat)] : []),
      ]
    }
  }

  release(owner: object): boolean {
    if (this.owner !== owner) return false
    this.stop()
    return true
  }

  readonly startChatInCurrentTab = (
    options: OpenChatInCurrentTabOptions,
  ): Promise<number | null> => this.openChatInCurrentTab({
    ...options,
    forceNewConversation: true,
    transitionInPlace: true,
  })

  readonly openChatInCurrentTab = async (
    options: OpenChatInCurrentTabOptions = {},
  ): Promise<number | null> => {
    if (options.initialMessage) {
      const result = await this.submitInitialMessage(options)
      return result.ok ? result.browserTabId : null
    }
    return this.openChat(options)
  }

  /** A request owns one conversation and one queue handoff across retries. */
  readonly submitInitialMessage = (
    options: OpenChatInCurrentTabOptions,
  ): Promise<NewtabStartChatResult> => {
    const clientMessageId = options.initialMessage?.clientMessageId ?? ''
    const snapshot = this.source?.getSnapshot()
    const browserTabId = options.browserTabId ?? snapshot?.activeTabId
    if (!clientMessageId || browserTabId == null || !snapshot?.tabs.some(tab => tab.tabId === browserTabId)) {
      recordChatDeliveryDiagnostic('host.rejected', { clientMessageId, reason: 'tab-unavailable' })
      return Promise.resolve({ clientMessageId, ok: false, error: 'The chat tab is no longer available.' })
    }
    for (const tabId of this.initialChats.keys()) {
      if (!snapshot.tabs.some(tab => tab.tabId === tabId)) this.initialChats.delete(tabId)
    }
    let requests = this.initialChats.get(browserTabId)
    if (!requests) {
      requests = new Map()
      this.initialChats.set(browserTabId, requests)
    }
    let transaction = requests.get(clientMessageId)
    if (!transaction) {
      recordChatDeliveryDiagnostic('host.received', { clientMessageId, browserTabId })
      transaction = {}
      requests.set(clientMessageId, transaction)
    }
    if (transaction.accepted) return Promise.resolve(transaction.accepted)
    if (transaction.pending) return transaction.pending
    const current = transaction
    // Reserve before calling code that can synchronously publish/reenter.
    current.pending = new Promise(resolve => { current.resolve = resolve })
    void Promise.resolve().then(async () => {
      try {
        if (this.initialChats.get(browserTabId)?.get(clientMessageId) !== current) {
          current.resolve?.({ clientMessageId, ok: false, error: 'The chat surface closed before acceptance.' })
          return
        }
        // The page outbox owns retry payloads. Keep attachments only for this
        // active attempt; the ledger retains just identity and acceptance.
        await this.openChat({ ...options, browserTabId }, current)
        if (!current.accepted) recordChatDeliveryDiagnostic('host.rejected', {
          clientMessageId, browserTabId, reason: 'not-accepted',
        })
        current.resolve?.(current.accepted ?? { clientMessageId, ok: false,
          error: 'The chat tab could not accept the message. Please try again.' })
      } catch (error) {
        if (!current.accepted) recordChatDeliveryDiagnostic('host.rejected', {
          clientMessageId, browserTabId, reason: 'exception',
          conversationId: current.identity?.conversation.id,
        })
        // Navigation is presentation. Once queued, a failure there must never
        // turn acceptance into a retry that creates another conversation.
        current.resolve?.(current.accepted ?? { clientMessageId, ok: false,
          error: error instanceof Error ? error.message : 'Could not start the chat. Please try again.' })
      } finally {
        // Failed retries retain the conversation identity, never the payload.
        if (current.accepted) {
          current.identity = undefined
        }
        current.pending = undefined
        current.resolve = undefined
      }
    })
    return current.pending
  }

  private readonly openChat = async (
    options: OpenChatInCurrentTabOptions = {},
    transaction?: InitialChatTransaction,
  ): Promise<number | null> => {
    const source = this.source
    const snapshot = source?.getSnapshot()
    const browserTabId = options.browserTabId ?? snapshot?.activeTabId ?? null
    debugChatSend('chat-routing:open-current-request', {
      browserTabId,
      chatId: options.chatId ?? null,
      seedPromptLength: options.seedPrompt?.trim().length ?? 0,
      forceNewConversation: options.forceNewConversation === true,
      navigationMode: options.navigationMode ?? null,
      transitionInPlace: options.transitionInPlace === true,
      hasRuntime: Boolean(options.runtime),
      mentionContextCount: options.seedMentionContexts?.length ?? 0,
      imageAttachmentCount: options.seedImageAttachments?.length ?? 0,
    })
    if (
      !source ||
      !snapshot ||
      browserTabId === null ||
      !snapshot.tabs.some((tab) => tab.tabId === browserTabId)
    ) {
      debugChatSend('chat-routing:open-current-missing-tab', { browserTabId })
      return null
    }

    const normalizedSeed = options.seedPrompt?.trim() || null
    const extras = this.conversations.getBrowserTabExtras(browserTabId)
    const inheritsWorkspace = !transaction?.identity && !options.chatId &&
      (options.forceNewConversation || !extras?.activeConversationId)
    const scope = inheritsWorkspace ? resolveNewChatWorkspace({
      browserTabId, tabGroups: snapshot.tabGroups, extras, readProject: this.readProject, entryPoint: 'chat-current',
    }) : extras
    const request = {
      browserTabId,
      profileId: this.profiles.getSnapshot().currentProfile?.id ?? null,
      projectPath: scope?.projectPath,
      projectLabel: scope?.projectLabel,
      browsingSessionId: extras?.browsingSessionId,
      persistenceRootPath: scope?.persistenceRootPath,
      workspaceKind: scope?.workspaceKind,
      workspaceId: scope?.workspaceId,
      sourceProjectPath: scope?.sourceProjectPath,
      label: DEFAULT_CHAT_CHROME_TITLE,
    }
    const identity = transaction?.identity ?? (options.forceNewConversation && !options.chatId
      ? this.conversations.createConversation(request)
      : this.conversations.openConversationForSurface({
          ...request,
          conversationId: options.chatId,
        }))
    if (inheritsWorkspace && options.forceNewConversation) {
      assertNewChatWorkspace(scope ?? {}, identity, this.conversations.getBrowserTabExtras(browserTabId), 'chat-current')
    }
    if (transaction) transaction.identity = identity

    const runtimeSelection = normalizeChatTabRuntime(options.runtime)
    if (options.initialMessage) {
      this.runtime.beginConversationTurn(
        identity.scopeId,
        identity.conversation.id,
        resolveBrowserShellRuntimeSelection({
          patch: {
            ...this.runtime.getRuntimeSelection(identity.conversation.id),
            ...runtimeSelection,
          },
        }),
      )
    } else if (runtimeSelection) {
      this.runtime.setRuntimeSelection(identity.conversation.id, runtimeSelection)
    }

    if (normalizedSeed && !options.initialMessage) {
      this.conversations.setPendingSeedForBrowserTab(
        browserTabId,
        normalizedSeed,
        options.seedMentionContexts,
        options.seedHtmlContent,
        options.seedImageAttachments,
      )
    } else if (options.initialMessage) {
      this.conversations.setPendingSeedForBrowserTab(browserTabId, null)
      await this.enqueueInitialMessage(browserTabId, identity, options.initialMessage)
      recordChatDeliveryDiagnostic('host.accepted', {
        clientMessageId: options.initialMessage.clientMessageId,
        browserTabId, conversationId: identity.conversation.id,
      })
      if (transaction) transaction.accepted = {
        clientMessageId: options.initialMessage.clientMessageId,
        ok: true, browserTabId, chatId: identity.conversation.id,
      }
      if (transaction?.accepted) transaction.resolve?.(transaction.accepted)
    }

    if (this.source !== source || !source.getSnapshot().tabs.some(tab => tab.tabId === browserTabId)) {
      return null
    }
    // Publish the route only after its first message is accepted. A snapshot
    // must not unlock the new-chat composer while enqueue is still pending.
    this.conversations.selectConversationForTab({
      ...request,
      conversationId: identity.conversation.id,
    })

    const chatUrl = buildRadiusCoreChatPageUrl(identity.conversation.id)
    debugChatSend('chat-routing:conversation-selected', {
      browserTabId,
      chatId: identity.conversation.id,
      scopeId: identity.scopeId,
      sessionId: identity.conversation.id,
      url: chatUrl,
      hasSeed: Boolean(normalizedSeed),
    })
    const loadedUrl = options.transitionInPlace
      ? await snapshot.replaceAddressInPlace(chatUrl, {
          tabId: browserTabId,
          chatId: identity.conversation.id,
        })
      : await snapshot.loadAddress(chatUrl, {
          tabId: browserTabId,
          navigationMode: options.navigationMode ?? 'push',
        })
    debugChatSend('chat-routing:open-current-navigation-complete', {
      browserTabId,
      chatId: identity.conversation.id,
      loadedUrl,
      transitionInPlace: options.transitionInPlace === true,
    })
    return loadedUrl ? browserTabId : null
  }

  readonly openOrFocusChatTab = async (
    options: OpenOrFocusChatTabOptions,
  ): Promise<number | null> => {
    const normalizedChatId = options.chatId.trim()
    const snapshot = this.source?.getSnapshot()
    const sourceTabId = options.browserTabId ?? snapshot?.activeTabId ?? null
    if (
      !normalizedChatId ||
      !snapshot ||
      sourceTabId === null ||
      !snapshot.tabs.some((tab) => tab.tabId === sourceTabId)
    ) return null

    const normalizedSeed = options.seedPrompt?.trim() || null
    const extras = this.conversations.getBrowserTabExtras(sourceTabId)
    const historyItem = options.historyItem?.conversationId === normalizedChatId
      ? options.historyItem
      : undefined
    const historyProjectPath = historyItem?.workspaceKind === 'project'
      ? historyItem.projectPath
      : undefined
    const historyProjectLabel = historyItem?.workspaceKind === 'project'
      ? historyItem.projectLabel
      : undefined
    const request = {
      browserTabId: sourceTabId,
      profileId: historyItem?.profileId
        ?? this.profiles.getSnapshot().currentProfile?.id
        ?? null,
      projectPath: historyItem ? historyProjectPath : extras?.projectPath,
      projectLabel: historyItem ? historyProjectLabel : extras?.projectLabel,
      browsingSessionId: extras?.browsingSessionId,
      persistenceRootPath: historyItem?.persistenceRootPath ?? extras?.persistenceRootPath,
      label: historyItem?.label?.trim() || DEFAULT_CHAT_CHROME_TITLE,
    }
    const identity = this.conversations.openConversationForSurface({
      ...request,
      conversationId: normalizedChatId,
    })
    const existingTab = snapshot.tabs.find(
      (tab) => !parseSubagentPageUrl(tab.url) && parseChatPageUrl(tab.url) === identity.conversation.id,
    )
    if (existingTab) {
      this.conversations.selectConversationForTab({
        ...request,
        browserTabId: existingTab.tabId,
        conversationId: identity.conversation.id,
      })
      if (normalizedSeed) {
        this.conversations.setPendingSeedForBrowserTab(existingTab.tabId, normalizedSeed)
      }
      await snapshot.setActiveTab(existingTab.tabId)
      return existingTab.tabId
    }

    const chatTabId = await snapshot.addTab(
      buildRadiusCoreChatPageUrl(identity.conversation.id),
      true,
    )
    if (chatTabId === null) return null
    this.conversations.selectConversationForTab({
      ...request,
      browserTabId: chatTabId,
      conversationId: identity.conversation.id,
    })
    if (normalizedSeed) {
      this.conversations.setPendingSeedForBrowserTab(chatTabId, normalizedSeed)
    }
    return chatTabId
  }

  readonly openChatInNewTab = async (
    options: OpenChatInNewTabOptions = {},
  ): Promise<number | null> => {
    const snapshot = this.source?.getSnapshot()
    const sourceTabId = options.browserTabId ?? snapshot?.activeTabId ?? null
    if (
      !snapshot ||
      sourceTabId === null ||
      !snapshot.tabs.some((tab) => tab.tabId === sourceTabId)
    ) return null

    const normalizedSeed = options.seedPrompt?.trim() || null
    const extras = this.conversations.getBrowserTabExtras(sourceTabId)
    const scope = !options.chatId && !extras?.activeConversationId ? resolveNewChatWorkspace({
      browserTabId: sourceTabId, tabGroups: snapshot.tabGroups, extras,
      readProject: this.readProject, entryPoint: 'chat-new-tab',
    }) : extras
    const request = {
      browserTabId: sourceTabId,
      profileId: this.profiles.getSnapshot().currentProfile?.id ?? null,
      projectPath: scope?.projectPath,
      projectLabel: scope?.projectLabel,
      browsingSessionId: extras?.browsingSessionId,
      persistenceRootPath: scope?.persistenceRootPath,
      workspaceKind: scope?.workspaceKind,
      workspaceId: scope?.workspaceId,
      sourceProjectPath: scope?.sourceProjectPath,
      label: DEFAULT_CHAT_CHROME_TITLE,
    }
    const identity = this.conversations.openConversationForSurface({
      ...request,
      conversationId: options.chatId,
    })
    const chatTabId = await snapshot.addTab(
      buildRadiusCoreChatPageUrl(identity.conversation.id),
      true,
    )
    if (chatTabId === null) return null
    this.conversations.selectConversationForTab({
      ...request,
      browserTabId: chatTabId,
      conversationId: identity.conversation.id,
    })
    if (normalizedSeed) {
      this.conversations.setPendingSeedForBrowserTab(chatTabId, normalizedSeed)
    }
    return chatTabId
  }

  readonly openChatSplit = async (
    options: OpenChatSplitOptions = {},
  ): Promise<number | null> => {
    const snapshot = this.source?.getSnapshot()
    const activeTabId = snapshot?.activeTabId ?? null
    const sourceBrowserTabId = options.browserTabId ?? activeTabId
    if (
      !snapshot ||
      activeTabId === null ||
      sourceBrowserTabId === null ||
      !snapshot.tabs.some((tab) => tab.tabId === sourceBrowserTabId)
    ) return null

    const direction = options.direction ?? 'right'
    const normalizedSeed = options.seedPrompt?.trim() || null
    const extras = this.conversations.getBrowserTabExtras(sourceBrowserTabId)
    const scope = !options.chatId && !extras?.activeConversationId ? resolveNewChatWorkspace({
      browserTabId: sourceBrowserTabId, tabGroups: snapshot.tabGroups, extras,
      readProject: this.readProject, entryPoint: 'chat-split',
    }) : extras
    const request = {
      browserTabId: sourceBrowserTabId,
      profileId: this.profiles.getSnapshot().currentProfile?.id ?? null,
      projectPath: scope?.projectPath,
      projectLabel: scope?.projectLabel,
      browsingSessionId: extras?.browsingSessionId,
      persistenceRootPath: scope?.persistenceRootPath,
      workspaceKind: scope?.workspaceKind,
      workspaceId: scope?.workspaceId,
      sourceProjectPath: scope?.sourceProjectPath,
      label: DEFAULT_CHAT_CHROME_TITLE,
    }
    const identity = this.conversations.openConversationForSurface({
      ...request,
      conversationId: options.chatId,
    })
    const activeChatId = parseChatPageUrl(
      snapshot.tabs.find((tab) => tab.tabId === activeTabId)?.url ?? '',
    )
    if (activeChatId === identity.conversation.id && !parseSubagentPageUrl(snapshot.tabs.find(tab => tab.tabId === activeTabId)?.url)) {
      this.conversations.selectConversationForTab({
        ...request,
        browserTabId: activeTabId,
        conversationId: identity.conversation.id,
      })
      if (normalizedSeed) {
        this.conversations.setPendingSeedForBrowserTab(activeTabId, normalizedSeed)
      }
      return activeTabId
    }

    const existingTab = snapshot.tabs.find(
      (tab) => !parseSubagentPageUrl(tab.url) && parseChatPageUrl(tab.url) === identity.conversation.id,
    )
    if (existingTab) {
      this.conversations.selectConversationForTab({
        ...request,
        browserTabId: existingTab.tabId,
        conversationId: identity.conversation.id,
      })
      if (normalizedSeed) {
        this.conversations.setPendingSeedForBrowserTab(existingTab.tabId, normalizedSeed)
      }
      await snapshot.splitTabWithTab(existingTab.tabId, direction)
      return existingTab.tabId
    }

    const chatTabId = await snapshot.addTab(
      buildRadiusCoreChatPageUrl(identity.conversation.id),
      false,
    )
    if (chatTabId === null) return null
    this.conversations.selectConversationForTab({
      ...request,
      browserTabId: chatTabId,
      conversationId: identity.conversation.id,
    })
    if (normalizedSeed) {
      this.conversations.setPendingSeedForBrowserTab(chatTabId, normalizedSeed)
    }
    await snapshot.splitTabWithTab(chatTabId, direction)
    return chatTabId
  }

  private readonly handleNewtabStartChat = (request: NewtabStartChatRequest): void => {
    debugChatSend('newtab-subscription:open-chat-in-current-tab', {
      browserTabId: request.browserTabId,
      promptLength: request.prompt.length,
      navigationMode: request.navigationMode ?? null,
      hasRuntime: Boolean(request.runtime),
      mentionContextCount: request.mentionContexts?.length ?? 0,
      imageAttachmentCount: request.imageAttachments?.length ?? 0,
      hasHtmlContent: Boolean(request.htmlContent),
      clientMessageId: request.clientMessageId ?? null,
    })
    const options = optionsFromNewtabRequest(request)
    if (options.initialMessage) {
      void this.submitInitialMessage(options).then(result => request.respond?.(result))
    } else {
      void this.openChatInCurrentTab(options).catch(error => console.warn('[chat-routing] start failed', error))
    }
  }

  /** Anchor on the tab that asked, which need not be the window's active tab. */
  private readonly handleOpenSideChat = ({ browserTabId, chatId }: ChatOpenSideChatRequest): void => {
    const snapshot = this.source?.getSnapshot()
    if (!snapshot) return
    void this.openSideChat({
      activeTabId: browserTabId,
      tabs: snapshot.tabs,
      tabGroups: snapshot.tabGroups,
      splitTabWithUrl: snapshot.splitTabWithUrl,
    }, chatId).catch(error => console.warn('[chat-routing] side chat failed', error))
  }

  private readonly handleOpenChatFromHistory = (
    historyItem: BrowserShellChatConversationIndexEntry,
  ): void => {
    void this.openOrFocusChatTab({
      chatId: historyItem.conversationId,
      historyItem,
    })
  }

  private async enqueueInitialMessage(
    browserTabId: number,
    identity: ActiveConversationIdentity,
    initialMessage: NonNullable<OpenChatInCurrentTabOptions['initialMessage']>,
  ): Promise<void> {
    const context = this.context.resolveChatContext(identity)
    if (!context) throw new Error('Chat context invariant failed for initial message')
    this.effects.publishContext(context.identity.scopeId, context.identity.sessionId, context)
    await this.effects.enqueueMessage(context, initialMessage)
    void Promise.resolve().then(() => this.effects.generateTitle({
      conversationId: identity.conversation.id,
      currentLabel: identity.conversation.label,
      context,
      userMessage: initialMessage.text,
      onTitle: (title) => {
        this.conversations.updateConversationLabel(
          identity.scopeId,
          identity.conversation.id,
          title,
          { source: 'radius-generated', replacePolicy: 'if-generic' },
        )
      },
    })).catch(error => console.warn('[chat-routing] title generation failed', error))
    debugChatSend('chat-routing:initial-message-enqueued', {
      browserTabId,
      chatId: identity.conversation.id,
      clientMessageId: initialMessage.clientMessageId,
      textLength: initialMessage.text.length,
    })
  }

  private stop(): void {
    for (const unsubscribe of this.unsubscribeEvents.splice(0)) unsubscribe()
    this.owner = null
    this.source = null
    this.initialChats.clear()
  }
}

export const rendererChatTabRoutingService = new RendererChatTabRoutingService()
