import type { BrowserWindowModel } from '@inspector/browser-runtime'
import type { BrowserShellChatConversationIndexEntry } from '@shared/chat/history-contracts'
import { chatRestoreMetadataFromNativeMetadata } from '@shared/tabs/chat-restore-metadata'
import { metadataWithOwnedTabTitle, tabOwnedTitleFromMetadata, tabOwnedTitleSource } from '@shared/tabs/tab-owned-title'

export interface WindowTabTitlePort {
  read(): BrowserWindowModel
  observe(changed: () => void): () => void
  profile(): { id: string; private: boolean }
  authorized(): boolean
  lookupConversation(id: string): Promise<BrowserShellChatConversationIndexEntry | null>
  observeConversations(changed: (ids: readonly string[]) => void): () => void
  terminalTitle(url: string): string | null
  observeTerminals(changed: () => void): () => void
  commit(plan: { expectedRevision: number; operations: Record<string, unknown>[] }): { success: boolean; error: string }
}

/** Window-owned application labels. Native metadata carries the derived
 * observation to every adapter; explicit titleOverride remains untouched.
 * Never materializes a tab or loads a transcript/agent to resolve a label. */
export class WindowTabTitleService {
  private disposed = false
  private off: Array<() => void> = []
  private labels = new Map<string, Promise<BrowserShellChatConversationIndexEntry | null>>()
  private terminalLabels = new Map<string, string | null>()
  private generation = 0
  private pending: Promise<void> | null = null
  private dirty = false
  private conversations = new Set<string>()
  constructor(private readonly port: WindowTabTitlePort, private readonly report: (error: unknown) => void = console.error) {}

  start(): void {
    if (this.disposed || this.off.length) return
    this.off = [this.port.observe(() => { void this.refresh() }),
      this.port.observeConversations(ids => {
        if (!ids.some(id => this.conversations.has(id))) return
        for (const id of ids) this.labels.delete(id)
        this.generation++
        void this.refresh()
      }), this.port.observeTerminals(() => { this.terminalLabels.clear(); this.generation++; void this.refresh() })]
  }

  refresh(): Promise<void> {
    if (this.disposed || !this.port.authorized()) { this.labels.clear(); this.terminalLabels.clear(); this.generation++; return Promise.resolve() }
    this.dirty = true
    if (this.pending) return this.pending
    this.pending = Promise.resolve().then(async () => {
      while (this.dirty && !this.disposed && this.port.authorized()) {
        this.dirty = false
        try { await this.resolve() } catch (error) { this.report(error) }
      }
    }).finally(() => { this.pending = null })
    return this.pending
  }

  private async resolve(): Promise<void> {
    const profile = this.port.profile(), generation = this.generation
    const states = this.port.read().states
    const urls = new Set(states.map(tab => tab.url))
    for (const url of this.terminalLabels.keys()) if (!urls.has(url)) this.terminalLabels.delete(url)
    const conversations = this.conversations = new Set(states.flatMap(tab => {
      const source = tabOwnedTitleSource(tab.url, tab.metadata)
      return source?.conversationId ? [source.conversationId] : []
    }))
    for (const id of this.labels.keys()) if (!conversations.has(id)) this.labels.delete(id)
    const resolved = await Promise.all(states.map(async tab => {
      const source = tabOwnedTitleSource(tab.url, tab.metadata)
      if (!source) return null
      const url = tab.url ?? ''
      if (source.kind === 'terminal' && !this.terminalLabels.has(url)) this.terminalLabels.set(url, this.port.terminalTitle(url))
      let title = source.kind === 'chat' ? source.defaultTitle : this.terminalLabels.get(url) || source.defaultTitle
      if (source.conversationId && !profile.private) {
        const conversationId = source.conversationId
        let lookup = this.labels.get(conversationId)
        if (!lookup) {
          lookup = this.port.lookupConversation(conversationId)
          this.labels.set(conversationId, lookup)
          void lookup.catch(() => { if (this.labels.get(conversationId) === lookup) this.labels.delete(conversationId) })
        }
        let entry: BrowserShellChatConversationIndexEntry | null
        try { entry = await lookup } catch (error) { this.report(error); return null }
        const binding = chatRestoreMetadataFromNativeMetadata(tab.metadata)
        if (entry && (!entry.profileId || entry.profileId === profile.id)
          && (!binding?.profileId || binding.profileId === profile.id)
          && (!binding?.scopeId || binding.scopeId === entry.scopeId)
          && (entry.profileId || !entry.scopeId.startsWith('no-project:') || entry.scopeId.startsWith(`no-project:${profile.id}:`))) {
          title = entry.label.trim().slice(0, 4096) || 'New Chat'
        }
      }
      return { id: tab.id, key: source.key, title }
    }))
    if (this.disposed || !this.port.authorized() || generation !== this.generation
      || JSON.stringify(profile) !== JSON.stringify(this.port.profile())) return
    const current = this.port.read()
    const operations = resolved.flatMap(value => {
      if (!value) return []
      const tab = current.states.find(tab => tab.id === value.id)
      if (!tab || tabOwnedTitleSource(tab.url, tab.metadata)?.key !== value.key
        || tabOwnedTitleFromMetadata(tab.url, tab.metadata) === value.title) return []
      return [{ type: 'setTabMetadata', wcId: tab.id, metadata: metadataWithOwnedTabTitle(tab.metadata, value.key, value.title) }]
    })
    if (!operations.length) return
    const result = this.port.commit({ expectedRevision: current.revision, operations })
    if (!result.success) throw Error(result.error || 'Native tab title publication was rejected')
  }

  dispose(): void {
    this.disposed = true; this.generation++
    for (const off of this.off) off()
    this.off = []; this.labels.clear()
    this.terminalLabels.clear()
    this.conversations.clear()
  }
}
