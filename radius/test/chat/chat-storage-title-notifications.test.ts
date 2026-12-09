import assert from 'node:assert/strict'
import test from 'node:test'
import type { ChatStorage } from '../../src/main/lib/chat/chat-storage-contracts'
import { withConversationTitleNotifications } from '../../src/main/lib/chat/chat-storage-title-notifications'

test('title invalidations follow committed writes, not dispatch, failure or reads', async () => {
  let finish: () => void = () => {}, fail: (error: Error) => void = () => {}
  const pending = () => new Promise<void>((resolve, reject) => { finish = resolve; fail = reject })
  const events: readonly string[][] = []
  const observed: string[][] = []
  const storage = withConversationTitleNotifications({
    upsertConversations: pending, saveHistory: pending, lookupConversation: async () => null,
  } as unknown as ChatStorage, ids => observed.push([...ids]))
  const write = storage.upsertConversations({ conversations: [{ conversationId: 'chat' }] } as Parameters<ChatStorage['upsertConversations']>[0])
  assert.deepEqual(observed, events)
  finish(); await write
  assert.deepEqual(observed, [['chat']])
  const rejected = storage.upsertConversations({ conversations: [{ conversationId: 'other' }] } as Parameters<ChatStorage['upsertConversations']>[0])
  fail(Error('write failed')); await assert.rejects(rejected)
  await storage.lookupConversation('other')
  assert.deepEqual(observed, [['chat']])
  const history = storage.saveHistory({ sessionId: 'new' } as Parameters<ChatStorage['saveHistory']>[0])
  finish(); await history
  assert.deepEqual(observed, [['chat'], ['new']])
})
