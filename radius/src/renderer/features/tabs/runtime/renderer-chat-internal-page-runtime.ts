import { debugHarnessSelection } from '@renderer/features/chat/debug/harness-selection-debug-log'
import { rendererChatContextService } from '@renderer/features/chat/host/renderer-chat-context-service'
import { rendererChatConversationService } from '@renderer/features/chat/host/renderer-chat-conversation-service'
import { rendererChatHostStore } from '@renderer/features/chat/host/renderer-chat-host-store'
import { rendererChatRuntimeService } from '@renderer/features/chat/host/renderer-chat-runtime-service'
import { rendererTabPreviewStore } from '@renderer/features/native-shell/renderer-tab-preview-store'
import { rendererProfilesStore } from '@renderer/features/profiles/state/renderer-profiles-store'
import {
  postLatestAppearanceToInternalPage,
  registerInternalPageAppearanceSurface,
} from '@renderer/shared/appearance/internal-page-appearance-registry'
import { rendererAppearanceStore } from '@renderer/shared/appearance/renderer-appearance-store'
import {
  installChatCommandBridge,
  refreshInstalledChatBridgeSnapshot,
} from '../hooks/chat-command-bridge'
import { subscribeToNewtabReady } from '../internal-pages/newtab-events'
import { browserShellTabExtrasStore } from '../state/tab-extras-store'
import { RendererChatInternalPageBridgeService } from './renderer-chat-internal-page-bridge-service'
import { RendererChatInternalPageRuntimeService } from './renderer-chat-internal-page-runtime-service'
import { rendererChatLinkNavigationService } from './renderer-chat-link-navigation-service'
import { rendererChatTabRoutingService } from './renderer-chat-tab-routing-service'

export const rendererChatInternalPageRuntimeService =
  new RendererChatInternalPageRuntimeService({
    appearance: rendererAppearanceStore,
    available: () => typeof window !== 'undefined',
    bridge: new RendererChatInternalPageBridgeService({
      debugRefresh: (payload) => {
        debugHarnessSelection('chat-bridge:runtime-revision-refresh', payload)
      },
      install: installChatCommandBridge,
      postLatestAppearance: postLatestAppearanceToInternalPage,
      registerAppearanceSurface: registerInternalPageAppearanceSurface,
      refresh: refreshInstalledChatBridgeSnapshot,
      subscribeReady: subscribeToNewtabReady,
    }),
    chatState: rendererChatHostStore,
    profiles: rendererProfilesStore,
    staticDeps: {
      beginConversationTurn: rendererChatRuntimeService.beginConversationTurn,
      clearPendingSeedForBrowserTab: rendererChatConversationService.clearPendingSeedForBrowserTab,
      getBrowserTabExtras: browserShellTabExtrasStore.getExtras,
      markConversationMessageActivity: rendererChatConversationService.markConversationMessageActivity,
      openChatInCurrentTab: rendererChatTabRoutingService.openChatInCurrentTab,
      openChatLink: rendererChatLinkNavigationService.openChatLink,
      openChatSplit: rendererChatTabRoutingService.openChatSplit,
      resolveChatContext: rendererChatContextService.resolveChatContext,
      selectConversationForTab: rendererChatConversationService.selectConversationForTab,
      setConversationFaviconStatus: rendererChatConversationService.setConversationFaviconStatus,
      setConversationHoverPreviewText: rendererChatConversationService.setConversationHoverPreviewText,
      setPopoverPreviewTabId: rendererTabPreviewStore.set,
      setRuntimeSelection: rendererChatRuntimeService.setRuntimeSelection,
      updateConversationLabel: rendererChatConversationService.updateConversationLabel,
      updateConversationInputState: rendererChatConversationService.updateConversationInputState,
    },
  })
