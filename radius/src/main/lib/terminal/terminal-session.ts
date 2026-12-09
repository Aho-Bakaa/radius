import type { WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import { spawn as spawnPty, type IDisposable, type IPty } from 'node-pty'

import type {
  BrowserShellTerminalResizeRequest,
  BrowserShellTerminalRunProjectScriptRequest,
  BrowserShellTerminalSnapshot,
  BrowserShellTerminalStartRequest,
  BrowserShellTerminalState,
  BrowserShellTerminalWriteRequest,
} from '@shared/terminal/contracts'
import {
  terminalDataChannel,
  terminalStateChannel,
} from '@shared/terminal/contracts'
import {
  getProjectSettingsEnvironment,
  getProjectSettingsSnapshot,
} from '@main/features/project-settings/project-settings-service'
import { resolveSourceProjectPathForWorkspace } from '@main/features/worktrees/worktree-service'
import {
  CWD_INTEGRATION_ENV,
  createCwdIntegrationBootstrapCommand,
  createCwdIntegrationCommand,
  TerminalCommandOscTracker,
  TerminalCwdOscTracker,
  TerminalProjectScriptOscTracker,
  TerminalStartupIntegrationOutputFilter,
  TerminalTitleOscTracker,
} from './terminal-cwd-integration.ts'
import { TerminalEventSubscribers } from './terminal-event-subscribers.ts'
import {
  DEFAULT_MAX_BATCH_CHARS,
  TerminalOutputBatcher,
} from './terminal-output-batcher.ts'
import { TerminalReplayBuffer } from './terminal-replay-buffer.ts'
import { TerminalResizeCoalescer } from './terminal-resize-coalescer.ts'
import { claimTerminalTitle, publishTerminalTitle } from './terminal-title-state.ts'

const DEFAULT_COLS = 120
const DEFAULT_ROWS = 18
const MAX_REPLAY_CHARS = 1_000_000

export const DEFAULT_TERMINAL_INSTANCE_ID = 'default'

const terminalEventSubscribers = new TerminalEventSubscribers()
const terminalObservers = new Map<string, Set<(payload: unknown) => void>>()

/** Main-owned capabilities observe the same batched stream without a renderer relay. */
export function observeTerminalEvent(channel: string, emit: (payload: unknown) => void): () => void {
  const listeners = terminalObservers.get(channel) ?? new Set()
  listeners.add(emit)
  terminalObservers.set(channel, listeners)
  return () => {
    listeners.delete(emit)
    if (!listeners.size && terminalObservers.get(channel) === listeners) terminalObservers.delete(channel)
  }
}

function createTerminalId(): string {
  return `term-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function resolveShell(): { command: string; args: string[] } {
  if (process.platform === 'win32') {
    return {
      command: process.env.ComSpec || 'cmd.exe',
      args: [],
    }
  }

  const preferred = process.env.SHELL || (existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/sh')
  const shellName = basename(preferred)
  if (shellName === 'bash' || shellName === 'zsh') {
    return { command: preferred, args: ['-il'] }
  }
  return { command: preferred, args: ['-i'] }
}

function publishToTerminalSubscribers<T>(channel: string, payload: T): void {
  if (channel.startsWith(terminalStateChannel(''))) {
    publishTerminalTitle(payload as BrowserShellTerminalSnapshot)
  }
  for (const emit of [...(terminalObservers.get(channel) ?? [])]) {
    try { emit(payload) } catch (error) { console.warn('[terminal] observer failed', error) }
  }
  const subscribers = terminalEventSubscribers.get(channel)
  if (!subscribers) return

  for (const target of subscribers) {
    if (target.isDestroyed()) {
      terminalEventSubscribers.remove(target)
      continue
    }
    target.send(channel, payload)
  }

}

export function subscribeTerminalEvent(channel: string, target: WebContents): void {
  terminalEventSubscribers.subscribe(channel, target)
}

export function unsubscribeTerminalEvent(channel: string, target: WebContents): void {
  terminalEventSubscribers.unsubscribe(channel, target)
}

export function publishTerminalDataToSubscriber(
  target: WebContents,
  terminalId: string,
  data: string,
): void {
  if (target.isDestroyed()) return
  for (let offset = 0; offset < data.length; offset += DEFAULT_MAX_BATCH_CHARS) {
    target.send(terminalDataChannel(terminalId), {
      terminalId,
      data: data.slice(offset, offset + DEFAULT_MAX_BATCH_CHARS),
    })
  }
}

function clampCols(value: number | undefined): number {
  return Math.max(20, Math.floor(value ?? DEFAULT_COLS))
}

function clampRows(value: number | undefined): number {
  return Math.max(4, Math.floor(value ?? DEFAULT_ROWS))
}

export class BrowserShellTerminalSession {
  private readonly resizeCoalescer = new TerminalResizeCoalescer(grid => {
    try { this.applyResize(grid) }
    catch (error) { console.warn('[terminal] PTY resize failed', error) }
  })
  private pty: IPty | null = null
  private dataDisposable: IDisposable | null = null
  private exitDisposable: IDisposable | null = null
  private readonly commandOscTracker = new TerminalCommandOscTracker()
  private readonly cwdOscTracker = new TerminalCwdOscTracker()
  private readonly titleOscTracker = new TerminalTitleOscTracker()
  private readonly projectScriptOscTracker = new TerminalProjectScriptOscTracker()
  private readonly startupIntegrationFilter = new TerminalStartupIntegrationOutputFilter()
  private startupInput = ''
  private readonly outputBatcher: TerminalOutputBatcher
  private readonly replayBuffer = new TerminalReplayBuffer(MAX_REPLAY_CHARS)
  private snapshot: BrowserShellTerminalSnapshot
  private readonly environment: Record<string, string>

  constructor(request: BrowserShellTerminalStartRequest, projectPath: string) {
    const now = Date.now()
    const shell = resolveShell()
    this.environment = { ...(request.environment ?? {}) }
    this.snapshot = {
      id: createTerminalId(),
      terminalInstanceId: request.terminalInstanceId?.trim() || DEFAULT_TERMINAL_INSTANCE_ID,
      conversationId: request.conversationId,
      scopeId: request.scopeId,
      projectPath,
      cwd: projectPath,
      shell: shell.command,
      state: 'starting',
      commandRunning: false,
      createdAt: now,
      updatedAt: now,
      cols: clampCols(request.cols),
      rows: clampRows(request.rows),
    }
    this.outputBatcher = new TerminalOutputBatcher((data) => {
      this.appendReplayData(data)
      this.snapshot.updatedAt = Date.now()
      publishToTerminalSubscribers(terminalDataChannel(this.snapshot.id), {
        terminalId: this.snapshot.id,
        data,
      })
    })
  }

  start(): BrowserShellTerminalSnapshot {
    if (this.pty) return this.getSnapshot()
    const shell = resolveShell()
    const cwdIntegrationCommand = createCwdIntegrationCommand(shell.command)
    const cwdIntegrationBootstrapCommand = createCwdIntegrationBootstrapCommand(shell.command)
    const sourceProjectPath = resolveSourceProjectPathForWorkspace(this.snapshot.projectPath)
    const projectSettings = getProjectSettingsSnapshot(sourceProjectPath).effective
    const environment = {
      ...process.env,
      ...getProjectSettingsEnvironment(sourceProjectPath),
      ...this.environment,
    }
    const pty = spawnPty(shell.command, shell.args, {
      name: 'xterm-256color',
      cols: this.snapshot.cols,
      rows: this.snapshot.rows,
      cwd: this.snapshot.cwd,
      env: {
        ...environment,
        COLORTERM: process.env.COLORTERM || 'truecolor',
        FORCE_COLOR: process.env.FORCE_COLOR || '1',
        PWD: this.snapshot.cwd,
        RADIUS_DEFAULT_BRANCH: projectSettings.git.baseRef,
        RADIUS_PROJECT_ROOT: sourceProjectPath,
        RADIUS_WORKSPACE_NAME: this.snapshot.projectPath.split('/').filter(Boolean).at(-1) ?? 'Project',
        RADIUS_WORKSPACE_PATH: this.snapshot.projectPath,
        TERM: 'xterm-256color',
        ...(cwdIntegrationCommand ? { [CWD_INTEGRATION_ENV]: cwdIntegrationCommand.trimEnd() } : {}),
      },
    })

    this.pty = pty
    this.snapshot.shell = shell.command
    this.snapshot.pid = pty.pid
    claimTerminalTitle(this.snapshot, this.snapshot.id)
    this.setState('running')

    this.dataDisposable = pty.onData((data) => this.pushData(data))
    if (cwdIntegrationBootstrapCommand) {
      this.startupIntegrationFilter.start()
      pty.write(cwdIntegrationBootstrapCommand)
    }
    this.exitDisposable = pty.onExit(({ exitCode, signal }) => {
      this.startupInput = ''
      this.outputBatcher.flush()
      if (this.snapshot.projectScript?.status === 'running') {
        this.completeProjectScript(this.snapshot.projectScript.commandId, null, 'interrupted')
      }
      this.snapshot.exitCode = exitCode
      this.snapshot.signal = signal ?? null
      this.snapshot.exitedAt = Date.now()
      this.snapshot.commandRunning = false
      this.snapshot.commandName = undefined
      this.snapshot.title = undefined
      this.disposePtyListeners()
      this.pty = null
      this.setState(this.snapshot.state === 'failed' ? 'failed' : 'exited')
    })

    return this.getSnapshot()
  }

  write(request: BrowserShellTerminalWriteRequest): BrowserShellTerminalSnapshot {
    if (!this.pty || this.snapshot.state !== 'running') {
      throw new Error('Terminal is not running.')
    }
    if (!request.data) return this.getSnapshot()
    // Do not let the setup-output filter swallow early user-input echo, or let
    // readline consume a paste while it is still executing our bootstrap.
    if (this.startupIntegrationFilter.active && !request.response) {
      if (this.startupInput.length + request.data.length > 1_048_576) {
        throw new Error('Terminal shell startup input buffer is full.')
      }
      this.startupInput += request.data
      return this.getSnapshot()
    }
    if (!request.response) this.outputBatcher.expectInteractiveOutput()
    this.pty.write(request.data)
    return this.getSnapshot()
  }

  setOutputPaused(paused:boolean):void {
    if (!this.pty) return
    if (paused) this.pty.pause()
    else this.pty.resume()
  }

  runProjectScript(
    request: BrowserShellTerminalRunProjectScriptRequest,
    script: { command: string; label: string },
  ): BrowserShellTerminalSnapshot {
    if (!this.pty || this.snapshot.state !== 'running') {
      throw new Error('Terminal is not running.')
    }
    if (this.snapshot.projectScript?.status === 'running') {
      throw new Error(`${this.snapshot.projectScript.label} is already running.`)
    }
    const commandId = randomUUID()
    this.snapshot.projectScript = {
      commandId,
      kind: request.kind,
      label: script.label,
      ...(request.scriptId ? { scriptId: request.scriptId } : {}),
      startedAt: Date.now(),
      status: 'running',
    }
    this.snapshot.updatedAt = Date.now()
    publishToTerminalSubscribers(terminalStateChannel(this.snapshot.id), this.getSnapshot())
    const command = [
      `printf '\\n\\033[1;36mRadius · ${script.label.replace(/'/g, "'\\''")}\\033[0m\\n'`,
      `(`,
      script.command,
      `)`,
      '__radius_project_script_status=$?',
      `printf '\\033]777;radius-project-script:${commandId}:%s\\007' "$__radius_project_script_status"`,
      'unset __radius_project_script_status',
    ].join('\n')
    this.write({ terminalId: this.snapshot.id, data: `${command}\r` })
    return this.getSnapshot()
  }

  resize(request: BrowserShellTerminalResizeRequest, isCurrentOwner?: () => boolean): BrowserShellTerminalSnapshot {
    if (this.pty && this.snapshot.state === 'running') {
      this.resizeCoalescer.request({ cols: clampCols(request.cols), rows: clampRows(request.rows) }, isCurrentOwner)
      // Consumers follow the ordered state event when the PTY grid changes.
      return this.getSnapshot()
    }
    return this.applyResize(request)
  }

  private applyResize(request: { cols?: number; rows?: number }): BrowserShellTerminalSnapshot {
    const cols = clampCols(request.cols)
    const rows = clampRows(request.rows)
    if (cols === this.snapshot.cols && rows === this.snapshot.rows) return this.getSnapshot()
    // Publish all old-grid bytes before announcing a new grid to consumers.
    this.outputBatcher.flush()
    if (this.pty && this.snapshot.state === 'running') {
      this.pty.resize(cols, rows)
    }
    this.snapshot.cols = cols
    this.snapshot.rows = rows
    this.snapshot.updatedAt = Date.now()
    publishToTerminalSubscribers(terminalStateChannel(this.snapshot.id), this.getSnapshot())
    return this.getSnapshot()
  }

  stop(): BrowserShellTerminalSnapshot {
    this.startupInput = ''
    if (!this.pty || this.snapshot.state === 'exited' || this.snapshot.state === 'failed') {
      return this.getSnapshot()
    }
    this.outputBatcher.flush()
    this.snapshot.commandRunning = false
    this.snapshot.commandName = undefined
    this.snapshot.title = undefined
    this.setState('stopping')
    try {
      if (process.platform === 'win32') {
        this.pty.kill()
      } else {
        this.pty.kill('SIGHUP')
      }
    } catch (error) {
      try {
        this.pty.kill()
      } catch {
        this.snapshot.error = error instanceof Error ? error.message : String(error)
        this.setState('failed')
      }
    }
    return this.getSnapshot()
  }

  getSnapshot(): BrowserShellTerminalSnapshot {
    return { ...this.snapshot }
  }

  getReplayData(): string {
    // Flush before handing replay to a newly attached renderer so output that
    // is already represented in replay cannot later arrive as a duplicate
    // live batch.
    this.outputBatcher.flush()
    return this.replayBuffer.snapshot().data
  }

  getReplayCursor(): number {
    return this.replayBuffer.snapshot().cursor
  }

  getReplayDataSince(cursor: number): string {
    return this.replayBuffer.dataSince(cursor)
  }

  private setState(state: BrowserShellTerminalState): void {
    if (state !== 'running') this.resizeCoalescer.clear()
    this.snapshot.state = state
    this.snapshot.updatedAt = Date.now()
    publishToTerminalSubscribers(terminalStateChannel(this.snapshot.id), this.getSnapshot())
  }

  private setCommandRunning(commandRunning: boolean, commandName: string | null = null): void {
    const nextCommandName = commandRunning ? commandName ?? undefined : undefined
    const nextTitle = commandRunning ? this.snapshot.title : undefined
    if (
      this.snapshot.commandRunning === commandRunning &&
      this.snapshot.commandName === nextCommandName &&
      this.snapshot.title === nextTitle
    ) return

    this.snapshot.commandRunning = commandRunning
    this.snapshot.commandName = nextCommandName
    this.snapshot.title = nextTitle
    this.snapshot.updatedAt = Date.now()
    publishToTerminalSubscribers(terminalStateChannel(this.snapshot.id), this.getSnapshot())
  }

  private pushData(data: string): void {
    const dataWithoutCommandOsc = this.commandOscTracker.consume(data, (running, commandName) => {
      this.setCommandRunning(running, commandName)
    })
    const dataWithoutProjectScriptOsc = this.projectScriptOscTracker.consume(
      dataWithoutCommandOsc,
      (commandId, exitCode) => this.completeProjectScript(commandId, exitCode),
    )
    this.cwdOscTracker.consume(dataWithoutProjectScriptOsc, (cwd) => this.updateCwd(cwd))
    this.titleOscTracker.consume(dataWithoutProjectScriptOsc, (title) => this.updateTitle(title))
    const visibleData = this.startupIntegrationFilter.removeSetupOutput(dataWithoutProjectScriptOsc)
    if (!this.startupIntegrationFilter.active && this.startupInput) {
      const input = this.startupInput
      this.startupInput = ''
      this.pty?.write(input)
    }
    if (!visibleData) return

    this.outputBatcher.enqueue(visibleData)
  }

  private completeProjectScript(
    commandId: string,
    exitCode: number | null,
    forcedStatus?: 'interrupted',
  ): void {
    const current = this.snapshot.projectScript
    if (!current || current.commandId !== commandId || current.status !== 'running') return
    const status = forcedStatus ?? (exitCode === 0 ? 'succeeded' : 'failed')
    this.snapshot.projectScript = {
      ...current,
      completedAt: Date.now(),
      exitCode,
      status,
    }
    this.snapshot.updatedAt = Date.now()
    publishToTerminalSubscribers(terminalStateChannel(this.snapshot.id), this.getSnapshot())
  }

  private appendReplayData(data: string): void {
    this.replayBuffer.append(data)
  }

  private updateTitle(rawTitle: string): void {
    // Titles describe the foreground app (OSC 0/2); ignoring them at the
    // prompt keeps a stale title from outliving its command.
    if (!this.snapshot.commandRunning) return

    const title = rawTitle.trim() || undefined
    if (title === this.snapshot.title) return

    this.snapshot.title = title
    this.snapshot.updatedAt = Date.now()
    publishToTerminalSubscribers(terminalStateChannel(this.snapshot.id), this.getSnapshot())
  }

  private updateCwd(cwd: string): void {
    if (!cwd || cwd === this.snapshot.cwd) return

    this.snapshot.cwd = cwd
    this.snapshot.updatedAt = Date.now()
    publishToTerminalSubscribers(terminalStateChannel(this.snapshot.id), this.getSnapshot())
  }

  private disposePtyListeners(): void {
    this.dataDisposable?.dispose()
    this.exitDisposable?.dispose()
    this.dataDisposable = null
    this.exitDisposable = null
  }
}
