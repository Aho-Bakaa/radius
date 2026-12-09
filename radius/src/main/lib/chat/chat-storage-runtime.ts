import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { createChatStorageClient } from './chat-storage-client-core'
import { conversationTitlesChanged } from './chat-title-events'
import { withConversationTitleNotifications } from './chat-storage-title-notifications'

const runtime = createChatStorageClient(() => {
  const entry = [join(__dirname, 'chat-storage-worker.js'), join(__dirname, '..', 'chat-storage-worker.js')].find(existsSync)
  if (!entry) throw Error('The chat storage worker is unavailable')
  // The worker inherits the exact RADIUS_HOME, including isolated test profiles.
  return new Worker(entry)
})
export const chatStorage = withConversationTitleNotifications(runtime.service, conversationTitlesChanged)
export const closeChatStorage = runtime.close
