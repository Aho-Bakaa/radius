// Main-only invalidation, emitted after successful storage writes. Importing
// this module neither opens the database nor starts a chat/agent runtime.
const listeners = new Set<(conversationIds: readonly string[]) => void>()
export function subscribeConversationTitles(listener: (ids: readonly string[]) => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function conversationTitlesChanged(ids: readonly string[]): void {
  const unique = [...new Set(ids.filter(Boolean))]
  if (!unique.length) return
  for (const listener of [...listeners]) {
    try { listener(unique) } catch (error) { console.error('[tab-titles] Conversation observer failed', error) }
  }
}
