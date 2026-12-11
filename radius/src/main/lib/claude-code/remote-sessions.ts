import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Options } from '@anthropic-ai/claude-agent-sdk'

import {
  resolveAgentRuntimeDownloadPlan,
  type AgentRuntimeDownloadPlan,
} from '@main/lib/agent-runtime/binary-installer.ts'
import { attachmentScratchRoot } from '@main/lib/chat/file-attachment-processing.ts'

import { pinnedClaudeCodeRuntime } from './binary.ts'
import { HOST_LOGIN_CHECK_SCRIPT, REMOTE_AUTH_MISSING_MESSAGE, resolveRemoteClaudeAuth, type RemoteClaudeAuth } from './remote-auth.ts'
import {
  attachmentNamesInTranscript,
  claudeProjectFolder,
  CLOUD_MAC_AUTO_NAME,
  copyTranscript,
  addHostForMoves,
  ensureCloudHostForMove,
  findRemoteHost,
  type folderExists,
  type foldersNear,
  hostCommand,
  isAttachmentFolderName,
  isCloudMacsAvailable,
  isCloudVmTarget,
  listRemoteHosts,
  matchRemoteHost,
  mirrorFolder,
  parseCloudMacAlias,
  prepareHost,
  type ClaudePlace,
  type EnsureCloudHostOptions,
  type PinnedRuntimePlan,
  type PreparedHost,
  type RemoteHost,
  runScript,
} from '@main/lib/remote-macs/host.ts'
import { askedFolderProblem, resolveFolderOnHost, type MoveDestination } from '@main/lib/remote-macs/destination.ts'
import { remotePathFor, type ClaudeCodeRemoteSpawnConfig } from './remote-spawn.ts'

const execFileAsync = promisify(execFile)

/**
 * Where a Claude Code session currently runs when that is not this Mac. This
 * is the harness's own bookkeeping, like the session id it resumes with: the
 * chat and its project know nothing about machines.
 */
export interface SessionLocation {
  /** A name from `listRemoteHosts()`. */
  host: string
  /** The working directory on that Mac. */
  cwd: string
}

export type { MoveDestination }

export type ResolvedDestination =
  | { ok: true; location: SessionLocation }
  | { ok: false; message: string }

export function sameLocation(a: SessionLocation | null, b: SessionLocation | null): boolean {
  return (a === null && b === null) || (a !== null && b !== null && a.host === b.host && a.cwd === b.cwd)
}

export function describeLocation(location: SessionLocation | null, localCwd: string): string {
  return location ? `${location.host}:${location.cwd}` : `this Mac:${localCwd}`
}

/** What a running remote session needs again after it started: for per-turn copies and for moving on. */
export interface RemoteSessionState {
  host: RemoteHost
  location: SessionLocation
  /** Local folders that exist on the other Mac, and where. */
  folders: Array<{ local: string; remote: string }>
  /** Of those, the ones whose paths appear in what the model is told (skills): text naming them is rewritten. */
  named: Array<{ local: string; remote: string }>
  /** The Claude memory folder for this project here, and its copy there. */
  memory: { local: string; remote: string }
}

/** Everything that touches the network or the keychain, replaceable in tests. */
export interface RemoteSessionDependencies {
  env?: NodeJS.ProcessEnv
  listHosts?: () => RemoteHost[]
  /** Adds a host from the ssh config before the first move there. */
  addHost?: (host: RemoteHost) => Promise<RemoteHost>
  /** Whether Radius Cloud Macs are enabled and can be spun up on demand. */
  cloudMacsEnabled?: () => boolean
  /** Ensures a Cloud Mac exists, is awake, and is ready to accept commands. */
  ensureCloudHost?: (options?: EnsureCloudHostOptions) => Promise<RemoteHost>
  prepareHost?: (host: RemoteHost, plan: PinnedRuntimePlan) => Promise<PreparedHost>
  resolveAuth?: (sessionEnv: NodeJS.ProcessEnv) => Promise<RemoteClaudeAuth | null>
  /** Whether Radius's Claude Code on that Mac is signed in on its own. */
  hostSignedIn?: (host: RemoteHost, plan: PinnedRuntimePlan) => Promise<boolean>
  mirrorFolder?: typeof mirrorFolder
  copyTranscript?: typeof copyTranscript
  folderExists?: typeof folderExists
  foldersNear?: typeof foldersNear
  pinnedPlan?: () => PinnedRuntimePlan
  connectionFor?: (host: RemoteHost) => { program: string; args: string[] }
  attachmentRoot?: () => string
  memoryRoot?: (cwd: string) => Promise<string>
  attachmentNames?: typeof attachmentNamesInTranscript
  /** Whether a path on this Mac is a real folder (not a link to one). */
  isLocalFolder?: (folder: string) => boolean
}

function isRealFolder(folder: string): boolean {
  try {
    return lstatSync(folder).isDirectory()
  } catch {
    return false
  }
}

/** Where a Mac keeps the copies Radius makes for sessions that run there. */
function remoteBase(home: string): string {
  return `${home}/.radius/remote-claude`
}

async function hostSignedIn(host: RemoteHost, plan: PinnedRuntimePlan): Promise<boolean> {
  const result = await runScript(host, HOST_LOGIN_CHECK_SCRIPT, [plan.version, plan.executable], { timeoutMs: 30_000 })
  return result.status === 0 && result.stdout.trim() === 'signed-in'
}

function defaultPinnedPlan(): PinnedRuntimePlan {
  const pinned = pinnedClaudeCodeRuntime()
  const downloads: PinnedRuntimePlan['downloads'] = {}
  for (const arch of ['arm64', 'x64'] as const) {
    try {
      const plan: AgentRuntimeDownloadPlan = resolveAgentRuntimeDownloadPlan({ agentId: 'claude-code', platform: 'darwin', arch })
      downloads[arch] = plan
    } catch {
      // No pinned download for that architecture: a Mac of that kind needs Radius installed.
    }
  }
  return { agentId: 'claude-code', label: 'Claude Code', version: pinned.version, executable: pinned.executable, downloads }
}

/**
 * The folder Claude Code keys a project's memory by: the repository's main
 * folder (shared by its worktrees), or the working directory outside git.
 */
async function projectRootForMemory(cwd: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { timeout: 5_000 })
    const common = stdout.trim()
    if (common && path.basename(common) === '.git') return path.dirname(common)
  } catch {
    // Not a repository.
  }
  return cwd
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 10)
}

export class ClaudeCodeRemoteSessions {
  constructor(private readonly deps: RemoteSessionDependencies = {}) {}

  hosts(): RemoteHost[] {
    // Ssh config hosts too: the first move to one adds it.
    return this.deps.listHosts ? this.deps.listHosts() : listRemoteHosts(this.deps.env, { sshConfig: true })
  }

  isCloudMacsEnabled(): boolean {
    if (this.deps.cloudMacsEnabled) return this.deps.cloudMacsEnabled()
    return Boolean(this.deps.ensureCloudHost) || isCloudMacsAvailable()
  }

  private findHost(name: string): RemoteHost | null {
    return this.deps.listHosts
      ? matchRemoteHost(this.deps.listHosts(), name)
      : findRemoteHost(name, this.deps.env, { sshConfig: true })
  }

  private host(name: string): RemoteHost {
    const host = this.findHost(name)
    if (!host) {
      const known = this.hosts().map((entry) => entry.name)
      if (this.isCloudMacsEnabled() && !known.includes(CLOUD_MAC_AUTO_NAME)) {
        known.push(CLOUD_MAC_AUTO_NAME)
      }
      throw new Error(known.length > 0
        ? `"${name}" is not one of this Mac's other Macs (${known.join(', ')}).`
        : `"${name}" is not one of this Mac's other Macs. Add one with: radius machine add <ssh-target>`)
    }
    return host
  }

  private async resolveHostForMove(name: string, onProgress?: (stage: string) => void): Promise<RemoteHost> {
    const ensureCloud = this.deps.ensureCloudHost ?? (isCloudMacsAvailable() ? ensureCloudHostForMove : null)
    const alias = parseCloudMacAlias(name)
    if (alias?.createNew) {
      if (!this.isCloudMacsEnabled() || !ensureCloud) {
        throw new Error('Cloud Macs are not enabled. Enable Cloud Macs in Radius Settings to spin one up on demand.')
      }
      return await ensureCloud({ createNew: true, onProgress })
    }
    const existing = this.findHost(name)
    if (existing) {
      const cloudVmId = existing.cloudVmId
      if (cloudVmId && this.isCloudMacsEnabled() && ensureCloud) {
        return await ensureCloud({ vmId: cloudVmId, onProgress })
      }
      onProgress?.(`Connecting to ${existing.name}`)
      return await (this.deps.addHost ?? addHostForMoves)(existing)
    }
    if (alias && this.isCloudMacsEnabled() && ensureCloud) {
      return await ensureCloud({ createNew: false, onProgress })
    }
    const resolved = this.host(name)
    onProgress?.(`Connecting to ${resolved.name}`)
    return resolved
  }

  private async prepare(host: RemoteHost): Promise<{ prepared: PreparedHost; plan: PinnedRuntimePlan }> {
    const plan = (this.deps.pinnedPlan ?? defaultPinnedPlan)()
    return { prepared: await (this.deps.prepareHost ?? prepareHost)(host, plan), plan }
  }

  private async auth(sessionEnv: NodeJS.ProcessEnv, host?: RemoteHost): Promise<RemoteClaudeAuth> {
    // Cloud Macs never receive raw provider credentials from this Mac: `radius-vm-agent`
    // injects short-lived rotated Egress Gateway tokens on the VM side.
    if (host && (host.cloudVmId || isCloudVmTarget(host.target))) {
      return { env: {}, source: 'cloud-egress-proxy' }
    }
    const auth = await (this.deps.resolveAuth ?? ((env) => resolveRemoteClaudeAuth(env, this.deps.env)))(sessionEnv)
    if (auth) return auth
    // Nothing to hand over from here: the other Mac may be signed in to Claude Code itself.
    if (host) {
      const { plan } = await this.prepare(host)
      const signedIn = await (this.deps.hostSignedIn ?? hostSignedIn)(host, plan).catch(() => false)
      if (signedIn) return { env: {}, source: 'host-login' }
    }
    throw new Error(REMOTE_AUTH_MISSING_MESSAGE)
  }

  /**
   * Where a session asked to go to `to` would run, or a sentence for the model
   * when it could not. No folder means that Mac's home folder, and `~/…` is a
   * folder in it. Checks reachability, the folder, the pinned runtime
   * (installing it when missing) and sign-in, so a move fails before anything
   * is stopped.
   */
  async resolveDestination(
    to: MoveDestination,
    sessionEnv: NodeJS.ProcessEnv,
    onProgress?: (stage: string) => void,
  ): Promise<ResolvedDestination> {
    const refused = (message: string): ResolvedDestination => ({ ok: false, message })
    try {
      // Said without reaching the other Mac: a relative path is wrong wherever it is.
      const problem = askedFolderProblem(to)
      if (problem) return refused(problem)
      const host = await this.resolveHostForMove(to.host, onProgress)
      onProgress?.('Preparing Claude runtime')
      const { prepared } = await this.prepare(host)
      onProgress?.('Checking destination folder')
      const folder = await resolveFolderOnHost(host, to, prepared.home, { folderExists: this.deps.folderExists, foldersNear: this.deps.foldersNear })
      if (!folder.ok) return refused(folder.message)
      await this.auth(sessionEnv, host)
      return { ok: true, location: { host: host.name, cwd: folder.cwd } }
    } catch (error) {
      return refused(error instanceof Error ? error.message : String(error))
    }
  }

  /** Get the other Mac ready and describe how to start the session's process there. */
  async prepareSpawn(args: {
    location: SessionLocation
    localCwd: string
    sessionEnv: NodeJS.ProcessEnv
    claudeHome: string
    options: Pick<Options, 'plugins'>
    /** Folders of skills picked for this conversation: their instructions name files beside them. */
    skillFolders?: readonly string[]
  }): Promise<{ remote: ClaudeCodeRemoteSpawnConfig; state: RemoteSessionState }> {
    const host = this.host(args.location.host)
    const [{ prepared, plan }, auth] = await Promise.all([this.prepare(host), this.auth(args.sessionEnv, host)])
    const base = remoteBase(prepared.home)
    const mirror = this.deps.mirrorFolder ?? mirrorFolder

    const folders: Array<{ local: string; remote: string }> = [
      // Attachments are copied turn by turn; the mapping is fixed for the session.
      { local: (this.deps.attachmentRoot ?? attachmentScratchRoot)(), remote: `${base}/attachments` },
    ]
    // Skills live in folders on this Mac: copy each one over so the process can load it.
    const pluginFolders = [...new Set((args.options.plugins ?? []).map((plugin) => plugin.path).filter(Boolean))]
    const copyOver = async (local: string, kind: 'plugins' | 'skills'): Promise<{ local: string; remote: string }> => {
      const remote = `${base}/${kind}/${path.basename(local).replace(/[^A-Za-z0-9._-]/gu, '-')}-${shortHash(local)}`
      await mirror({ place: null, folder: local }, { place: host, folder: remote })
      return { local, remote }
    }
    folders.push(...await Promise.all(pluginFolders.map((local) => copyOver(local, 'plugins'))))
    // A skill picked with a mention is a folder too: its instructions point at scripts
    // and reference files beside it, by this Mac's path.
    const skillFolders = [...new Set((args.skillFolders ?? []).filter((folder) => folder && !pluginFolders.includes(folder)))]
    const named = await Promise.all(skillFolders.map((local) => copyOver(local, 'skills')))
    folders.push(...named)

    // Memory follows the session: the other Mac works on a copy of this project's memory folder.
    const memoryProject = claudeProjectFolder(await (this.deps.memoryRoot ?? projectRootForMemory)(args.localCwd))
    const memory = {
      local: path.join(args.claudeHome, 'projects', memoryProject, 'memory'),
      remote: `${base}/memory/${memoryProject}`,
    }
    await mirror({ place: null, folder: memory.local }, { place: host, folder: memory.remote })

    const connection = this.deps.connectionFor
      ? this.deps.connectionFor(host)
      : (() => {
          const command = hostCommand(host, '')
          return { program: command.program, args: command.args.slice(0, -1) }
        })()
    return {
      remote: {
        target: host.target,
        ...(host.machineId ? { machineId: host.machineId } : {}),
        connection,
        cwd: args.location.cwd,
        pinned: { version: plan.version, executable: plan.executable },
        env: auth.env,
        folders,
        settings: { autoMemoryDirectory: memory.remote },
      },
      state: { host, location: args.location, folders, named, memory },
    }
  }

  /**
   * The attachment folder on this Mac for a name found in text, or null. Text
   * is not trusted to name folders: only a single plain path segment that is a
   * real folder directly inside the attachment root is ever copied anywhere.
   */
  private localAttachmentFolder(name: string): string | null {
    if (!isAttachmentFolderName(name)) return null
    const root = (this.deps.attachmentRoot ?? attachmentScratchRoot)()
    const folder = path.join(root, name)
    if (path.dirname(folder) !== path.resolve(root) && path.dirname(folder) !== root) return null
    return (this.deps.isLocalFolder ?? isRealFolder)(folder) ? folder : null
  }

  /**
   * A turn's text as the other Mac should read it: attachment folders it names
   * are copied over and their paths rewritten.
   */
  async prepareTurnText(original: string, state: RemoteSessionState): Promise<string> {
    // Skill folders were copied when the session started: point the text at the copies.
    // Longest first, so a folder inside another is not rewritten by its parent's rule.
    let text = original
    for (const folder of [...state.named].sort((a, b) => b.local.length - a.local.length)) {
      text = text.split(folder.local).join(folder.remote)
    }
    const root = (this.deps.attachmentRoot ?? attachmentScratchRoot)()
    if (!text.includes(root)) return text
    const remoteRoot = remotePathFor(root, state.folders)
    if (!remoteRoot) return text
    // Each attachment has its own folder directly under the root.
    const pattern = new RegExp(`${root.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}/([^/\\s"'<>]+)`, 'gu')
    const names = new Set<string>()
    for (const match of text.matchAll(pattern)) if (match[1]) names.add(match[1])
    await this.copyAttachments([...names], state.host, remoteRoot)
    return text.split(root).join(remoteRoot)
  }

  /** Copy this Mac's attachment folders with these names to a host. Names that are not attachment folders are skipped. */
  private async copyAttachments(names: readonly string[], host: RemoteHost, remoteRoot: string): Promise<string[]> {
    const mirror = this.deps.mirrorFolder ?? mirrorFolder
    const copied: string[] = []
    await Promise.all(names.map(async (name) => {
      const folder = this.localAttachmentFolder(name)
      if (!folder) return
      await mirror({ place: null, folder }, { place: host, folder: `${remoteRoot}/${name}` })
      copied.push(name)
    }))
    return copied
  }

  /** Bring memory written on the other Mac back here. A file that is newer here is kept. */
  async pullMemory(state: RemoteSessionState): Promise<void> {
    await (this.deps.mirrorFolder ?? mirrorFolder)(
      { place: state.host, folder: state.memory.remote },
      { place: null, folder: state.memory.local },
    )
  }

  /**
   * Take a session to where it will be resumed: its transcript, and the files
   * attached earlier in the conversation, which the transcript refers to by
   * path. Returns a sentence for the model about where those files are now.
   */
  async moveSession(args: {
    sessionId: string
    from: SessionLocation | null
    to: SessionLocation | null
    localCwd: string
    /** Destination local folder when `to` is null and the session is re-rooting locally. */
    toLocalCwd?: string
    claudeHome: string
  }): Promise<{ attachmentNote: string | null }> {
    const localRoot = (this.deps.attachmentRoot ?? attachmentScratchRoot)()
    const targetLocalCwd = args.toLocalCwd ?? args.localCwd
    if (args.from === null && args.to === null && args.localCwd === targetLocalCwd) {
      return { attachmentNote: null }
    }
    // Each Mac involved is checked now, on this connection: it is the Mac that was added, and it is ready.
    const side = async (
      location: SessionLocation | null,
      fallbackLocalCwd: string,
    ): Promise<{ place: ClaudePlace; attachments: string; host: RemoteHost | null }> => {
      if (!location) return { place: { place: null, claudeHome: args.claudeHome, cwd: fallbackLocalCwd }, attachments: localRoot, host: null }
      const host = this.host(location.host)
      const { prepared } = await this.prepare(host)
      return { place: { place: host, cwd: location.cwd }, attachments: `${remoteBase(prepared.home)}/attachments`, host }
    }
    const [from, to] = await Promise.all([side(args.from, args.localCwd), side(args.to, targetLocalCwd)])
    await (this.deps.copyTranscript ?? copyTranscript)(args.sessionId, from.place, to.place)

    // Earlier turns name attached files where they were then: here, or in a copy on a Mac the session ran on.
    const roots = [...new Set([localRoot, from.attachments, to.attachments])]
    const names = await (this.deps.attachmentNames ?? attachmentNamesInTranscript)(args.sessionId, from.place, roots)
    if (names.length === 0) return { attachmentNote: null }
    // The files themselves are this Mac's: a destination that is another Mac gets copies.
    const available = to.host
      ? await this.copyAttachments(names, to.host, to.attachments)
      : names.filter((name) => this.localAttachmentFolder(name) !== null)
    if (available.length === 0) return { attachmentNote: null }
    const elsewhere = roots.filter((root) => root !== to.attachments)
    return {
      attachmentNote: `Files attached earlier in this conversation are in ${to.attachments} here. Where earlier messages name them under ${elsewhere.join(' or ')}, read them from ${to.attachments} instead.`,
    }
  }
}
