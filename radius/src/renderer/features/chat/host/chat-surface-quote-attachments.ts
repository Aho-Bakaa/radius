import type {
  ChatInputAttachmentItem,
  ChatInputAttachmentsFeature,
} from '@inspector/chat-ui'
import type { BrowserShellChatQuoteAttachment } from '@shared/chat/contracts'

const MAX_QUOTE_TEXT_LENGTH = 20_000

export type ChatSurfaceQuoteAttachment = BrowserShellChatQuoteAttachment
let nextQuoteId = 0

function normalizeQuoteText(text: string): string {
  return text.trim().slice(0, MAX_QUOTE_TEXT_LENGTH)
}

export function createChatSurfaceQuoteAttachment(
  text: string,
  id?: string,
): ChatSurfaceQuoteAttachment | null {
  const normalizedText = normalizeQuoteText(text)
  if (!normalizedText) return null
  return {
    id: id ?? `selected-text-quote-${++nextQuoteId}`,
    text: normalizedText,
  }
}

export function mergeQuoteAttachmentsIntoFeature(
  baseFeature: ChatInputAttachmentsFeature | false,
  quotes: readonly ChatSurfaceQuoteAttachment[],
  onRemoveQuote: (id: string) => void,
): ChatInputAttachmentsFeature | false {
  if (quotes.length === 0) return baseFeature
  const quoteIds = new Set(quotes.map((quote) => quote.id))
  const quoteItems: ChatInputAttachmentItem[] = quotes.map((quote) => ({
    id: quote.id,
    kind: 'quote',
    title: quote.text,
    countsForSubmit: true,
  }))
  return {
    ...(baseFeature || {}),
    items: [...quoteItems, ...(baseFeature ? baseFeature.items : [])],
    onRemove: (id) => {
      if (quoteIds.has(id)) {
        onRemoveQuote(id)
        return
      }
      if (baseFeature) baseFeature.onRemove?.(id)
    },
  }
}

export function buildChatQuoteContext(
  quotes: readonly ChatSurfaceQuoteAttachment[],
): string {
  return quotes
    .map((quote) => `<selected_text_context>\n${quote.text}\n</selected_text_context>`)
    .join('\n\n')
}

export function resetChatSurfaceQuoteAttachmentsForTests(): void {
  nextQuoteId = 0
}
