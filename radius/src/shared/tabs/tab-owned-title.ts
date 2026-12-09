import { parseRadiusCoreSurfaceUrl } from '../radius-core-surfaces'
import { chatRestoreMetadataFromNativeMetadata } from './chat-restore-metadata'
import { parseSubagentPageUrl } from '../chat/chat-url'

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {}

/** A derived title is scoped to its content binding, not the lifetime of a tab. */
export function tabOwnedTitleSource(url: string | undefined, metadata: unknown): {
  kind: 'chat' | 'terminal'; conversationId: string | null; key: string; defaultTitle: string
} | null {
  const page = parseRadiusCoreSurfaceUrl(url)
  if (page?.surfaceName !== 'chat' && page?.surfaceName !== 'terminal') return null
  const binding = chatRestoreMetadataFromNativeMetadata(metadata)
  const subagent = page.surfaceName === 'chat' ? parseSubagentPageUrl(url) : null
  const conversationId = page.surfaceName === 'chat' && !subagent
    ? page.url.searchParams.get('id')?.trim() || binding?.conversationId || null : null
  return { kind: page.surfaceName, conversationId,
    defaultTitle: subagent ? subagent.threadId ? `Subagent — ${subagent.name}` : 'Subagents'
      : page.surfaceName === 'chat' ? 'New Chat' : 'Terminal',
    key: JSON.stringify([url, conversationId, binding?.profileId, binding?.scopeId]) }
}

export function tabOwnedTitleFromMetadata(url: string | undefined, metadata: unknown): string | null {
  const source = tabOwnedTitleSource(url, metadata)
  if (!source) return null
  const title = record(record(record(metadata).radius).tab).ownedTitle
  const saved = record(title)
  return saved.key === source.key && typeof saved.title === 'string' && saved.title.trim()
    ? saved.title : null
}

export function metadataWithOwnedTabTitle(metadata: unknown, key: string, title: string): unknown {
  const base = record(metadata), radius = record(base.radius), tab = record(radius.tab)
  return { ...base, radius: { ...radius, tab: { ...tab, ownedTitle: { key, title } } } }
}
