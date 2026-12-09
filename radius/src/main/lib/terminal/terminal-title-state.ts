import type { BrowserShellTerminalSnapshot } from '../../../shared/terminal/contracts'
import { resolveTerminalCwd } from './terminal-paths.ts'

export interface TerminalTitleScope {
  scopeId: string
  conversationId: string
  terminalInstanceId: string
  /** Like terminal.start: omitted/blank paths resolve to the home directory. */
  projectPath?: string | null
}

type TitleSnapshot = Pick<BrowserShellTerminalSnapshot,
  'id' | 'scopeId' | 'conversationId' | 'terminalInstanceId' | 'projectPath' | 'state' | 'title'>
const titles = new Map<string, { ownerId: string; title: string | null }>()
const listeners = new Set<(key: string) => void>()

function resolvedTitleKey(scope: TerminalTitleScope & { projectPath: string }): string {
  // Tuple encoding keeps delimiters in any identity field unambiguous.
  return JSON.stringify([scope.scopeId, scope.conversationId, scope.terminalInstanceId, scope.projectPath])
}

/** Uses the same path validation/canonicalization as terminal.start; invalid paths throw. */
export function terminalTitleKey(scope: TerminalTitleScope): string {
  return resolvedTitleKey({ ...scope, projectPath: resolveTerminalCwd(scope.projectPath) })
}

/** OSC title only, like deriveTerminalTabDisplayState. Callers own the Terminal/context fallback. */
export function readTerminalTitle(scope: TerminalTitleScope): string | null {
  try { return titles.get(terminalTitleKey(scope))?.title ?? null }
  catch { return null }
}

export function subscribeTerminalTitles(listener: (key: string) => void): () => void {
  const subscription = (key: string) => listener(key)
  listeners.add(subscription)
  return () => { listeners.delete(subscription) }
}

function changed(key: string): void {
  for (const listener of [...listeners]) {
    if (!listeners.has(listener)) continue
    try { listener(key) } catch (error) { console.warn('[terminal] title observer failed', error) }
  }
}

/** Called once after successful PTY spawn with its already-resolved path. */
export function claimTerminalTitle(scope: TerminalTitleScope & { projectPath: string }, ownerId: string): void {
  const key = resolvedTitleKey(scope)
  const previous = titles.get(key)
  if (previous?.ownerId === ownerId) return
  titles.set(key, { ownerId, title: null })
  if (previous?.title) changed(key)
}

/** State publications only: no output bytes, PTY handles, or retired-session tombstones. */
export function publishTerminalTitle(snapshot: TitleSnapshot): void {
  // Do not consult the filesystem here: a removed/moved directory must not
  // prevent a live owner from publishing or retiring its original identity.
  const key = resolvedTitleKey(snapshot)
  const current = titles.get(key)
  if (!current || current.ownerId !== snapshot.id) return
  const title = snapshot.title?.trim() || null
  if (snapshot.state !== 'starting' && snapshot.state !== 'running') {
    titles.delete(key)
    if (current.title !== null) changed(key)
    return
  }
  if (current.title === title) return
  current.title = title
  changed(key)
}
