import { parseSubagentPageUrl } from '../chat/chat-url'
import { parseRadiusCoreSurfaceUrl } from '../radius-core-surfaces'
import { DEFAULT_CHAT_CHROME_TITLE } from './browser-tab-title'
import { chatRestoreMetadataFromNativeMetadata } from './chat-restore-metadata'

export function chatTabTitleSource(url: string | undefined, metadata: unknown) {
  const page = parseRadiusCoreSurfaceUrl(url)
  if (page?.surfaceName !== 'chat') return null

  const binding = chatRestoreMetadataFromNativeMetadata(metadata)
  const subagent = parseSubagentPageUrl(url)
  const conversationId = subagent ? null : page.url.searchParams.get('id')?.trim() || binding?.conversationId || null
  return {
    conversationId,
    profileId: binding?.profileId,
    scopeId: binding?.scopeId,
    defaultTitle: subagent ? (subagent.threadId ? `Subagent — ${subagent.name}` : 'Subagents') : DEFAULT_CHAT_CHROME_TITLE,
    key: JSON.stringify([url, conversationId, binding?.profileId, binding?.scopeId]),
  }
}
