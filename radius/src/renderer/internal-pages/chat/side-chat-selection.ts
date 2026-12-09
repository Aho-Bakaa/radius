import { createChatSurfaceQuoteAttachment } from '@renderer/features/chat/host/chat-surface-quote-attachments'
import { saveChatPageState } from './chat-page-state'

/** Saves a transcript selection as the composer draft of a side chat that does
 * not exist yet and returns the id to open it with. The new page restores the
 * quote like any saved draft, so the text travels the "Add to chat" route and
 * never through a URL or the host. Null when there is nothing to save. */
export function saveSideChatSelectionDraft(
  text: string,
  uniqueId: () => string = () => crypto.randomUUID(),
  save: typeof saveChatPageState = saveChatPageState,
): string | null {
  const chatId = uniqueId()
  // Quote ids count up per document. The side chat's counter restarts, so a
  // counted id here could collide with the first quote added over there.
  const quote = createChatSurfaceQuoteAttachment(text, `selected-text-quote-side-chat-${chatId}`)
  if (!quote) return null
  return save(chatId, { composer: { quoteAttachments: [quote] } }) ? chatId : null
}
