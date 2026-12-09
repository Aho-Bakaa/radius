import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { BrowserShellChatConversationIndexEntry } from '@shared/chat/history-contracts'
import { chatTabTitleSource } from '@shared/tabs/chat-tab-title-source'

type Tab = BrowserWindowModel['states'][number]
type Conversation = BrowserShellChatConversationIndexEntry
type Profile = { id: string; private: boolean }
type ResolvedTitle = { key: string; title: string }

export interface WindowTabTitlePort {
  read(): BrowserWindowModel
  observe(changed: () => void): () => void
  profile(): Profile | null
  authorized(): boolean
  lookupConversation(id: string): Promise<Conversation | null>
  observeConversations(changed: (ids: readonly string[]) => void): () => void
  changed(): void
}

/** Resolve saved chat labels for native presentation without mutating the tab model. */
export class WindowTabTitleService {
  private disposed = false
  private off: Array<() => void> = []
  private labels = new Map<string, Promise<Conversation | null>>()
  private titles = new Map<number, ResolvedTitle>()
  private profileId: string | null = null
  private generation = 0
  private pending: Promise<void> | null = null
  private dirty = false

  constructor(private readonly port: WindowTabTitlePort, private readonly report: (error: unknown) => void = console.error) {}

  start(): void {
    if (this.disposed || this.off.length) return
    this.off = [
      this.port.observe(() => { void this.refresh() }),
      this.port.observeConversations(ids => {
        const invalidated = ids.map(id => this.labels.delete(id)).some(Boolean)
        if (!invalidated) return
        this.generation++
        void this.refresh()
      }),
    ]
  }

  title(tab: Tab): string | null {
    const title = this.titles.get(tab.id)
    if (!title || this.disposed || !this.port.authorized()) return null
    const profile = this.port.profile()
    if (!profile || profile.private || this.profileId !== profile.id) return null
    return title.key === chatTabTitleSource(tab.url, tab.metadata)?.key ? title.title : null
  }

  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    const profile = this.port.authorized() ? this.port.profile() : null
    const profileId = profile && !profile.private ? profile.id : null
    if (this.profileId !== profileId) {
      this.profileId = profileId
      this.generation++
      this.labels.clear()
      if (this.titles.size) {
        this.titles.clear()
        this.port.changed()
      }
    }
    if (profileId === null) return Promise.resolve()
    this.dirty = true
    if (this.pending) return this.pending
    this.pending = Promise.resolve().then(async () => {
      while (this.dirty && !this.disposed && this.profileId !== null) {
        this.dirty = false
        try { await this.resolve(this.profileId) } catch (error) { this.report(error) }
      }
    }).finally(() => { this.pending = null })
    return this.pending
  }

  private async resolve(profileId: string): Promise<void> {
    const generation = this.generation
    const chats = this.port.read().states.flatMap(tab => {
      const source = chatTabTitleSource(tab.url, tab.metadata)
      return source?.conversationId && (!source.profileId || source.profileId === profileId)
        ? [{ id: tab.id, ...source, conversationId: source.conversationId }] : []
    })
    const conversations = new Set(chats.map(chat => chat.conversationId))
    for (const id of this.labels.keys()) if (!conversations.has(id)) this.labels.delete(id)

    const results = await Promise.all(chats.map(async chat => {
      let lookup = this.labels.get(chat.conversationId)
      if (!lookup) {
        lookup = this.port.lookupConversation(chat.conversationId)
        this.labels.set(chat.conversationId, lookup)
      }
      try {
        const entry = await lookup
        if (!entry || (chat.scopeId && chat.scopeId !== entry.scopeId)) return null
        const ownsEntry = entry.profileId
          ? entry.profileId === profileId
          : entry.scopeId.startsWith('no-project:')
            ? entry.scopeId.startsWith(`no-project:${profileId}:`)
            : chat.profileId === profileId && chat.scopeId === entry.scopeId
        const title = ownsEntry ? entry.label.trim().slice(0, 1_000) : ''
        return title ? [chat.id, { key: chat.key, title }] as const : null
      } catch (error) {
        if (this.labels.get(chat.conversationId) === lookup) this.labels.delete(chat.conversationId)
        this.report(error)
        return null
      }
    }))
    if (this.disposed || !this.port.authorized() || this.generation !== generation) return
    const profile = this.port.profile()
    if (!profile || profile.private || profile.id !== profileId) return

    const titles = new Map(results.filter(result => result !== null))
    const changed = titles.size !== this.titles.size || [...titles].some(([id, title]) => {
      const before = this.titles.get(id)
      return before?.key !== title.key || before?.title !== title.title
    })
    this.titles = titles
    if (changed) this.port.changed()
  }

  dispose(): void {
    this.disposed = true
    for (const off of this.off) off()
    this.off = []
    this.labels.clear()
    this.titles.clear()
  }
}
