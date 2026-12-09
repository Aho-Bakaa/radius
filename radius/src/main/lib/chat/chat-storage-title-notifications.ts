import type { ChatStorage } from './chat-storage-contracts'

/** Publish only committed identities; readers query authoritative labels in
 * the existing storage worker rather than trusting a renderer's title event. */
export function withConversationTitleNotifications(storage: ChatStorage,
  changed: (ids: readonly string[]) => void): ChatStorage {
  return {
    ...storage,
    async upsertConversations(request) {
      const ids = request.conversations.map(entry => entry.conversationId)
      await storage.upsertConversations(request)
      changed(ids)
    },
    async saveHistory(request) {
      const id = request.sessionId
      await storage.saveHistory(request)
      changed([id])
    },
  }
}
