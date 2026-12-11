import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'

import { discoverInstances, requestInstance, selectInstance, RadiusCliError, subscribeInstance } from './client.js'
import {
  defaultSetupEnvironment,
  parseAgentTargets,
  removeAgents,
  resolveRadiusCommand,
  setupAgents,
  type SetupStep,
} from './agent-setup.js'
import { AutomationConnection } from './connection.js'
import { runMcpServer, type RadiusBrowserLink } from './mcp-server.js'
import { describeInstances, printInstallScript, runMachineCommand } from './machine-cli.js'
import { machineId } from './machine-identity.js'
import { MachineError, runOnMachine } from './machines.js'
import {
  RADIUS_AUTOMATION_PROTOCOL_MAX,
  RADIUS_AUTOMATION_PROTOCOL_MIN,
  validateMoveCommand,
  type RadiusAutomationCommand,
  type RadiusAutomationHandshake,
  type RadiusAutomationInstanceDescriptor,
  type RadiusChatEventsPage,
  type RadiusChatSendResult,
  type RadiusChatStatus,
  type RadiusMachineInstance,
} from './protocol.js'

declare const __RADIUS_CLI_VERSION__: string

const execFileAsync = promisify(execFile)

type Parsed = {
  command?: RadiusAutomationCommand
  /** `chat send --watch` and `chat events --watch`: keep printing until the conversation is idle. */
  follow?: boolean
  instance?: string
  json: boolean
  jsonl: boolean
  launch: boolean
  printCliVersion: boolean
  timeoutMs: number
}

const CLI_VERSION = __RADIUS_CLI_VERSION__

function cliDistribution(): 'app' | 'npm' {
  return process.env.RADIUS_CLI_DISTRIBUTION === 'app' ? 'app' : 'npm'
}

function usage(): string {
  return `radius <resource> <verb> [subject] [options]

Resources: app, window, space, group, tab, chat, events, machine, browser
Examples:
  radius space list --json
  radius space get <space-id> --json
  radius tab move tab_123 --space <space-id>
  radius group move group_research --space <space-id>
  radius tab move tab_123 --group group_research --index 0
  radius tab move tab_123 --ungrouped
  radius group create "Research" --tab "$RADIUS_TAB_ID"
  radius group rename "$RADIUS_GROUP_ID" Inspector
  radius tab open https://example.com --group "$RADIUS_GROUP_ID" --background
  radius tab open radius://chat/ --project-path "$RADIUS_WORKSPACE_PATH"
  radius tab open radius://diffs --project-path "$RADIUS_WORKSPACE_PATH" --right-of "$RADIUS_TAB_ID"
  radius tab open http://localhost:5180 --right-of "$RADIUS_TAB_ID"
  radius tab focus tab_123
  radius events --window "$RADIUS_WINDOW_ID" --group "$RADIUS_GROUP_ID"
  radius chat send "Run the tests and fix what fails" --project-path "$PWD" --watch
  radius chat events <conversation-id> --after <cursor> --watch
  radius chat approve <conversation-id>
  radius machine add studio
  radius --on studio chat send "Run the tests" --project-path /Users/me/code/app --watch

Moves use --window for the source; --space and --group are destination IDs.
Choose one destination. Split panes move together. Moves do not switch Spaces.
--index is a zero-based group insertion index (default: append).
Use --json for move receipts and --if-workspace-revision to guard stale state.

Other Macs: radius machine targets lists where a session can move (Cloud Macs, added Macs, ssh hosts, Amika rigs)
  and how to set each up; radius machine --help. Agents in a Radius chat move with the switch_workspace tool, not ssh or --on.

Agents outside Radius (Claude Code, Codex, Cursor):
  radius setup [claude|codex|cursor]   install the skill and the radius MCP server
  radius remove [claude|codex|cursor]  take them out again
  radius browser enable|disable|status allow outside agents to use the browser
  radius browser manual                print the browser manual for outside agents
  radius mcp                           the stdio MCP server clients start`
}

function parseSize(value: string): number {
  const normalized = value.endsWith('%') ? Number(value.slice(0, -1)) / 100 : Number(value)
  if (!Number.isFinite(normalized) || normalized <= 0 || normalized >= 1) {
    throw new RadiusCliError('INVALID_REQUEST', '--size must be between 0% and 100%')
  }
  return normalized
}

const DEFAULT_COMMAND_TIMEOUT_MS = 25_000

function parse(argv: string[]): Parsed {
  if (argv.length === 1 && (argv[0] === '--version' || argv[0] === '-v')) {
    return { json: false, jsonl: false, launch: false, printCliVersion: true, timeoutMs: DEFAULT_COMMAND_TIMEOUT_MS }
  }
  if (argv.length === 0 || argv.includes('--help') || argv[0] === 'help') {
    return { json: false, jsonl: false, launch: false, printCliVersion: false, timeoutMs: DEFAULT_COMMAND_TIMEOUT_MS }
  }
  if (argv[0] === 'version' || argv[0] === 'doctor') {
    const instanceFlag = argv.indexOf('--instance')
    return {
      command: { resource: 'app', verb: argv[0] },
      ...(instanceFlag >= 0 && argv[instanceFlag + 1] ? { instance: argv[instanceFlag + 1] } : {}),
      json: argv.includes('--json'),
      jsonl: false,
      launch: false,
      printCliVersion: false,
      timeoutMs: DEFAULT_COMMAND_TIMEOUT_MS,
    }
  }
  const resource = argv[0]
  if (!['app', 'window', 'space', 'group', 'tab', 'chat', 'events'].includes(resource)) {
    throw new RadiusCliError('INVALID_REQUEST', `Unknown resource: ${resource}`)
  }
  const verb = resource === 'events' ? 'subscribe' : argv[1]
  if (!verb) throw new RadiusCliError('INVALID_REQUEST', `${resource} requires a verb`)
  const options: Record<string, unknown> = {}
  const values: string[] = []
  let instance: string | undefined
  let json = false
  let jsonl = false
  let launch = false
  let follow = false
  let timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS
  const args = resource === 'events' ? argv.slice(1) : argv.slice(2)
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    const next = () => {
      const value = args[index + 1]
      if (!value || value.startsWith('--')) throw new RadiusCliError('INVALID_REQUEST', `${arg} requires a value`)
      index += 1
      return value
    }
    switch (arg) {
      case '--json':
        if (resource !== 'events') json = true
        break
      case '--jsonl':
        if (resource !== 'events') jsonl = true
        break
      case '--id': options.idOnly = true; break
      case '--follow': break
      case '--watch': follow = resource === 'chat'; break
      case '--conversation': options.conversationId = next(); break
      case '--after': options.after = next(); break
      case '--limit': options.limit = Number(next()); break
      case '--guidance': options.guidance = next(); break
      case '--provider': options.provider = next(); break
      case '--model': options.model = next(); break
      case '--launch': launch = true; break
      case '--instance': instance = next(); break
      case '--timeout-ms': timeoutMs = Number(next()); break
      case '--window': options.windowId = next(); break
      case '--group': options.groupId = next(); break
      case '--space': options.spaceId = next(); break
      case '--ungrouped': options.ungrouped = true; break
      case '--index': options.index = Number(next()); break
      case '--tab': options.tabId = next(); break
      case '--project-path': options.projectPath = resolve(next()); break
      case '--background': options.background = true; break
      case '--if-workspace-revision': options.ifWorkspaceRevision = Number(next()); break
      case '--left-of': options.direction = 'left'; options.anchorTabId = next(); break
      case '--right-of': options.direction = 'right'; options.anchorTabId = next(); break
      case '--above':
        options.direction = 'up'
        options[verb === 'split' ? 'targetTabId' : 'anchorTabId'] = next()
        break
      case '--below':
        options.direction = 'down'
        options[verb === 'split' ? 'targetTabId' : 'anchorTabId'] = next()
        break
      case '--left': options.direction = 'left'; options.targetTabId = next(); break
      case '--right': options.direction = 'right'; options.targetTabId = next(); break
      case '--up': options.direction = 'up'; options.targetTabId = next(); break
      case '--down': options.direction = 'down'; options.targetTabId = next(); break
      case '--above-tab': options.direction = 'up'; options.targetTabId = next(); break
      case '--below-tab': options.direction = 'down'; options.targetTabId = next(); break
      case '--size': options.size = parseSize(next()); break
      case '--keep-anchor-active': options.keepAnchorActive = true; break
      case '--move-between-groups': options.moveBetweenGroups = true; break
      case '--load': options.waitForLoad = true; break
      case '--url': options.urlPattern = next(); break
      default:
        if (arg.startsWith('-')) throw new RadiusCliError('INVALID_REQUEST', `Unknown option: ${arg}`)
        values.push(arg)
    }
  }
  const commandResource = resource === 'events' ? 'app' : resource
  if (resource !== 'events' && !options.windowId && process.env.RADIUS_WINDOW_ID) {
    options.windowId = process.env.RADIUS_WINDOW_ID
  }
  if (
    !options.groupId &&
    resource === 'tab' &&
    verb === 'open' &&
    process.env.RADIUS_GROUP_ID &&
    !(typeof options.projectPath === 'string' && isRadiusChatUrl(values[0]))
  ) {
    options.groupId = process.env.RADIUS_GROUP_ID
  }
  if (resource !== 'events') options.timeoutMs = timeoutMs
  const moveError = validateMoveCommand({ resource: commandResource as RadiusAutomationCommand['resource'], verb, subject: values[0], values: values.slice(1), options })
  if (moveError) throw new RadiusCliError('INVALID_REQUEST', moveError)
  if (verb !== 'move' && ['spaceId', 'ungrouped', 'index'].some(key => options[key] !== undefined)) {
    throw new RadiusCliError('INVALID_REQUEST', '--space, --ungrouped, and --index are move options')
  }
  return {
    command: {
      resource: commandResource as RadiusAutomationCommand['resource'],
      verb,
      subject: values[0],
      values: values.slice(1),
      options,
    },
    follow,
    instance,
    json,
    jsonl,
    launch,
    printCliVersion: false,
    timeoutMs,
  }
}

function capabilityFor(command: RadiusAutomationCommand): string | null {
  if (command.resource === 'space') return `spaces.${command.verb}`
  if (command.resource === 'chat') {
    return command.verb === 'approve' || command.verb === 'deny' ? 'chat.reply' : `chat.${command.verb}`
  }
  if (command.resource === 'group') return `groups.${command.verb}`
  if (
    command.resource === 'tab' &&
    command.verb === 'open' &&
    typeof command.options?.projectPath === 'string' &&
    isRadiusChatUrl(command.subject)
  ) {
    return 'tabs.openProjectChat'
  }
  if (command.resource === 'tab') return command.verb === 'open' && command.options?.anchorTabId
    ? 'tabs.openAdjacent'
    : `tabs.${command.verb}`
  if (command.resource === 'window') return `windows.${command.verb}`
  return null
}

function isRadiusChatUrl(value: string | undefined): boolean {
  if (!value) return false
  try {
    const url = new URL(value)
    return url.protocol === 'radius:' && url.hostname === 'chat'
  } catch {
    return false
  }
}

const sleep = (milliseconds: number) => new Promise<void>((resolveSleep) => setTimeout(resolveSleep, milliseconds))

/**
 * How long a sent message may wait before its turn shows up in the journal,
 * not counting time spent queued behind a turn that is running.
 * `RADIUS_CHAT_TURN_START_GRACE_MS` shortens it for tests.
 */
const TURN_START_GRACE_MS = (() => {
  const override = Number(process.env.RADIUS_CHAT_TURN_START_GRACE_MS)
  return Number.isFinite(override) && override > 0 ? override : 120_000
})()

/** Reads to the end of a conversation without printing: its turns and the cursor after its last event. */
async function readChatEnd(
  instance: RadiusAutomationInstanceDescriptor,
  conversationId: string,
): Promise<RadiusChatEventsPage | null> {
  let cursor: string | undefined
  for (;;) {
    let page: RadiusChatEventsPage
    try {
      page = await requestInstance(instance, 'command', {
        command: {
          resource: 'chat',
          verb: 'events',
          subject: conversationId,
          options: { ...(cursor ? { after: cursor } : {}), limit: 5_000 },
        },
      }, 30_000) as RadiusChatEventsPage
    } catch (error) {
      if (error instanceof RadiusCliError && error.code === 'CHAT_NOT_FOUND') return null
      throw error
    }
    cursor = page.cursor ?? cursor
    if (!page.truncated) return { ...page, cursor: (cursor ?? null) as RadiusChatEventsPage['cursor'] }
  }
}

/**
 * Prints a conversation's events as JSON Lines until it is idle. Each line
 * carries a `cursor`; after a dropped connection, `--after <cursor>` reads on
 * from there. Stopping this command never stops the turn.
 *
 * `turnsBefore` is set when following a message just sent: the conversation is
 * not idle until a turn that was not there before has appeared.
 */
async function followChat(
  instance: RadiusAutomationInstanceDescriptor,
  conversationId: string,
  options: { after?: string; once: boolean; turnsBefore?: ReadonlySet<string> },
): Promise<void> {
  let cursor = options.after
  let newTurnSeen = options.turnsBefore === undefined
  let waitingSince = Date.now()
  for (;;) {
    let page: RadiusChatEventsPage | null
    try {
      page = await requestInstance(instance, 'command', {
        command: {
          resource: 'chat',
          verb: 'events',
          subject: conversationId,
          options: { ...(cursor ? { after: cursor } : {}), limit: 500 },
        },
      }, 30_000) as RadiusChatEventsPage
    } catch (error) {
      // A conversation exists in the journal only once its first turn starts.
      if (!(error instanceof RadiusCliError) || error.code !== 'CHAT_NOT_FOUND' || newTurnSeen) throw error
      page = null
    }
    if (page) {
      for (const event of page.events) process.stdout.write(`${JSON.stringify(event)}\n`)
      cursor = page.cursor ?? cursor
      if (!newTurnSeen && page.turns.some((turn) => !options.turnsBefore?.has(turn.id))) newTurnSeen = true
      if (page.truncated) continue
      if (options.once) return
      if (newTurnSeen && page.activeTurnId === null && page.events.length === 0) {
        const last = page.turns.at(-1)
        if (last?.status === 'failed') {
          throw new RadiusCliError('CHAT_TURN_FAILED', last.error ?? 'The turn failed', { conversationId, turnId: last.id })
        }
        return
      }
    }
    // A message sent into a busy conversation waits its turn behind the one that is
    // running: that is queued, not failed, however long the running turn takes.
    if (!newTurnSeen && page && page.activeTurnId !== null) waitingSince = Date.now()
    if (!newTurnSeen && Date.now() - waitingSince > TURN_START_GRACE_MS) {
      throw new RadiusCliError('CHAT_TURN_FAILED', 'The message was accepted, but its turn did not start', { conversationId })
    }
    await sleep(page && page.events.length > 0 ? 100 : 300)
  }
}

async function runChatCommand(
  instance: RadiusAutomationInstanceDescriptor,
  parsed: Parsed & { command: RadiusAutomationCommand },
): Promise<void> {
  const command = parsed.command
  if (command.verb === 'events') {
    const conversationId = command.subject
    if (!conversationId) throw new RadiusCliError('INVALID_REQUEST', 'chat events requires a conversation id')
    const after = typeof command.options?.after === 'string' ? command.options.after : undefined
    if (parsed.json && !parsed.follow) {
      const page = await requestInstance(instance, 'command', { command }, parsed.timeoutMs)
      process.stdout.write(`${JSON.stringify(page, null, 2)}\n`)
      return
    }
    await followChat(instance, conversationId, { ...(after ? { after } : {}), once: !parsed.follow })
    return
  }
  if (command.verb === 'send') {
    const continued = typeof command.options?.conversationId === 'string' ? command.options.conversationId : undefined
    const before = parsed.follow && continued ? await readChatEnd(instance, continued) : null
    const sent = await requestInstance(instance, 'command', { command }, Math.max(parsed.timeoutMs, 60_000)) as RadiusChatSendResult
    if (!parsed.follow) {
      process.stdout.write(parsed.json || parsed.jsonl
        ? `${JSON.stringify(sent, null, parsed.jsonl ? 0 : 2)}\n`
        : `${sent.conversationId}\n`)
      return
    }
    // First line: where to resume from if this connection drops.
    process.stdout.write(`${JSON.stringify({ kind: 'radius.chat.sent', ...sent })}\n`)
    await followChat(instance, sent.conversationId, {
      once: false,
      // Continuing a conversation: skip what was already there, print the new turn.
      ...(before?.cursor ? { after: before.cursor } : {}),
      turnsBefore: new Set(before?.turns.map((turn) => turn.id) ?? []),
    })
    return
  }
  const value = await requestInstance(instance, 'command', { command }, parsed.timeoutMs)
  if (parsed.json || parsed.jsonl) {
    process.stdout.write(`${JSON.stringify(value, null, parsed.jsonl ? 0 : 2)}\n`)
    return
  }
  if (command.verb === 'status') {
    const status = value as RadiusChatStatus
    const last = status.turns.at(-1)
    process.stdout.write([
      `conversation: ${status.conversationId}`,
      `state: ${status.activeTurnId ? 'running' : `idle (last turn ${last?.status ?? 'none'})`}`,
      ...status.pendingPermissions.map((pending) => (
        `waiting for permission: ${pending.permissionId}${pending.toolName ? ` (${pending.toolName})` : ''}`
      )),
    ].join('\n') + '\n')
  }
}

function mutation(command: RadiusAutomationCommand): boolean {
  return command.resource === 'group' ? ['create', 'rename', 'move'].includes(command.verb)
    : command.resource === 'tab' && ['open', 'navigate', 'focus', 'close', 'split', 'separate', 'move'].includes(command.verb)
}

function human(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map((entry) => human(entry)).join('\n')
  if (!value || typeof value !== 'object') return String(value ?? '')
  const record = value as Record<string, unknown>
  if (typeof record.text === 'string') return record.text
  return Object.entries(record).map(([key, entry]) => `${key}: ${typeof entry === 'object' ? JSON.stringify(entry) : entry}`).join('\n')
}

async function launchRadius(): Promise<void> {
  if (process.platform === 'darwin') {
    await execFileAsync('open', ['-a', 'Radius'])
    return
  }
  throw new RadiusCliError('RADIUS_NOT_RUNNING', 'Automatic launch is currently supported only on macOS')
}

/** `--on <machine>` anywhere before the command's own `--`: run it on that Mac. */
function splitMachineRoute(argv: string[]): { machine: string; rest: string[] } | null {
  const terminator = argv.indexOf('--')
  const index = argv.indexOf('--on')
  if (index < 0 || (terminator >= 0 && index > terminator)) return null
  const machine = argv[index + 1]
  if (!machine || machine.startsWith('-')) throw new RadiusCliError('INVALID_REQUEST', '--on requires a machine name')
  return { machine, rest: [...argv.slice(0, index), ...argv.slice(index + 2)] }
}

/**
 * With several Radius instances running there is no single app to ask, and
 * doctor is how a person finds out which ones exist: it reports them all
 * instead of failing with INSTANCE_AMBIGUOUS.
 */
async function doctorAcrossInstances(json: boolean, instances: RadiusMachineInstance[]): Promise<void> {
  const report = {
    ambiguous: true,
    cliVersion: CLI_VERSION,
    compatible: instances.some((instance) => instance.compatible),
    distribution: cliDistribution(),
    instances,
    machineId: machineId(),
  }
  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
    return
  }
  process.stdout.write([
    `cliVersion: ${report.cliVersion}`,
    `distribution: ${report.distribution}`,
    `${instances.length} Radius instances are running. Choose one with --instance <instance-id>:`,
    ...instances.map((instance) => (
      `  ${instance.instanceId}  ${instance.channel}  pid ${instance.pid}  Radius ${instance.appVersion}${instance.compatible ? '' : '  (incompatible)'}`
    )),
  ].join('\n') + '\n')
}

/**
 * Like selectInstance, but when several descriptors are on disk it keeps only
 * the instances that answer: a socket left by a crashed Radius is not a choice.
 */
async function selectReachableInstance(selector?: string) {
  try {
    return selectInstance(selector)
  } catch (error) {
    if (selector || !(error instanceof RadiusCliError) || error.code !== 'INSTANCE_AMBIGUOUS') throw error
    const answering = (await describeInstances(CLI_VERSION)).filter((instance) => instance.error !== 'RADIUS_NOT_RUNNING')
    if (answering.length !== 1) throw error
    return selectInstance(answering[0].instanceId)
  }
}

/**
 * `--expect-machine <id>` as the first words: what `--on` puts in front of a
 * command it sends to another Mac. This CLI runs nothing unless it is that Mac.
 */
function takeExpectedMachine(argv: string[]): string[] {
  if (argv[0] !== '--expect-machine') return argv
  const expected = argv[1]
  if (!expected) throw new RadiusCliError('INVALID_REQUEST', '--expect-machine requires a machine id')
  if (expected !== machineId()) {
    throw new MachineError('identity_changed', 'This is not the Mac that was added under that name. Remove it and add it again if that is expected.')
  }
  return argv.slice(2)
}

function instanceSelectorFrom(argv: string[]): string | undefined {
  const flag = argv.indexOf('--instance')
  return flag >= 0 && argv[flag + 1] && !argv[flag + 1].startsWith('--') ? argv[flag + 1] : undefined
}

async function connectedInstance(selector: string | undefined) {
  const instance = await selectReachableInstance(selector)
  const handshake = await requestInstance(instance, 'handshake', {
    client: 'radius-cli',
    clientVersion: CLI_VERSION,
    protocol: { min: RADIUS_AUTOMATION_PROTOCOL_MIN, max: RADIUS_AUTOMATION_PROTOCOL_MAX },
  }, 10_000) as RadiusAutomationHandshake
  if (handshake.capabilities['browser.tools'] === undefined) {
    throw new RadiusCliError('CAPABILITY_UNAVAILABLE', `Radius ${handshake.appVersion} has no browser tools for outside agents; update Radius`)
  }
  return instance
}

async function runMcp(argv: string[]): Promise<void> {
  const selector = instanceSelectorFrom(argv)
  const connect = async (): Promise<RadiusBrowserLink> => {
    const instance = await connectedInstance(selector)
    const connection = await AutomationConnection.open(instance)
    return {
      get isClosed() { return connection.isClosed },
      close: () => connection.close(),
      command: (verb, subject, options, timeoutMs) => connection.request('command', {
        command: { resource: 'browser', verb, ...(subject ? { subject } : {}), options },
      }, timeoutMs),
    }
  }
  await runMcpServer({
    connect,
    canReachRadius: async () => {
      try { await connectedInstance(selector); return true } catch { return false }
    },
    version: CLI_VERSION,
  })
}

function printSteps(steps: SetupStep[], json: boolean): void {
  if (json) {
    process.stdout.write(`${JSON.stringify(steps, null, 2)}\n`)
    return
  }
  const mark = { done: '✓', unchanged: '·', skipped: '–' } as const
  process.stdout.write(`${steps.map((step) => `${mark[step.status]} ${step.target}: ${step.detail}`).join('\n')}\n`)
}

async function setBrowserAccess(selector: string | undefined, enabled: boolean): Promise<SetupStep> {
  try {
    const instance = await connectedInstance(selector)
    await requestInstance(instance, 'command', {
      command: { resource: 'browser', verb: enabled ? 'enable' : 'disable', options: {} },
    }, 10_000)
    return {
      target: 'access',
      status: 'done',
      detail: enabled ? 'Radius now lets outside agents use its browser (radius browser disable turns it off)' : 'Radius no longer lets outside agents use its browser',
    }
  } catch (error) {
    const reason = error instanceof RadiusCliError && error.code === 'RADIUS_NOT_RUNNING'
      ? 'Radius is not running'
      : error instanceof Error ? error.message : String(error)
    return {
      target: 'access',
      status: 'skipped',
      detail: `${reason}; open Radius and run \`radius browser ${enabled ? 'enable' : 'disable'}\``,
    }
  }
}

async function runSetup(argv: string[], remove: boolean): Promise<void> {
  const json = argv.includes('--json')
  const selector = instanceSelectorFrom(argv)
  const valueFlags = new Set(['--instance', '--command'])
  const targetArgs = argv.filter((arg, index) => !arg.startsWith('--') && !valueFlags.has(argv[index - 1] ?? ''))
  const commandFlag = argv.indexOf('--command')
  const command = commandFlag >= 0 && argv[commandFlag + 1]
    ? resolve(argv[commandFlag + 1])
    : resolveRadiusCommand(process.argv[1], cliDistribution())
  let targets
  try {
    targets = parseAgentTargets(targetArgs)
  } catch (error) {
    throw new RadiusCliError('INVALID_REQUEST', error instanceof Error ? error.message : String(error))
  }
  const environment = defaultSetupEnvironment(command)
  const steps = remove ? await removeAgents(environment, targets) : await setupAgents(environment, targets)
  // Setup is the person saying yes; removing every client takes the yes back.
  if (!remove) steps.push(await setBrowserAccess(selector, true))
  else if (targetArgs.length === 0) steps.push(await setBrowserAccess(selector, false))
  printSteps(steps, json)
  if (!remove) {
    process.stdout.write(json ? '' : 'Start a new Claude Code / Codex / Cursor session to pick up the radius tools.\n')
  }
}

async function runBrowserCommand(argv: string[]): Promise<void> {
  const verb = argv[0]
  if (!['status', 'enable', 'disable', 'manual'].includes(verb ?? '')) {
    throw new RadiusCliError('INVALID_REQUEST', 'browser takes status, enable, disable or manual')
  }
  const json = argv.includes('--json')
  const instance = await connectedInstance(instanceSelectorFrom(argv))
  const value = await requestInstance(instance, 'command', {
    command: { resource: 'browser', verb, options: {} },
  }, 15_000) as Record<string, unknown>
  if (json) {
    process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
  } else if (verb === 'manual') {
    process.stdout.write(String(value.text ?? ''))
  } else {
    process.stdout.write(`outside agents: ${value.enabled ? 'allowed' : 'not allowed'}\n`)
  }
}

async function main(): Promise<void> {
  const argv = takeExpectedMachine(process.argv.slice(2))
  if (argv[0] === 'mcp') {
    await runMcp(argv.slice(1))
    return
  }
  if (argv[0] === 'setup' || argv[0] === 'remove') {
    await runSetup(argv.slice(1), argv[0] === 'remove')
    return
  }
  if (argv[0] === 'browser') {
    await runBrowserCommand(argv.slice(1))
    return
  }
  const route = splitMachineRoute(argv)
  if (route) {
    if (route.rest[0] === 'machine') {
      throw new RadiusCliError('INVALID_REQUEST', 'machine commands manage this Mac\'s list and cannot run with --on')
    }
    process.exitCode = await runOnMachine(route.machine, route.rest)
    return
  }
  if (argv[0] === 'machine') {
    await runMachineCommand(argv.slice(1), CLI_VERSION)
    return
  }
  if (argv[0] === 'app' && argv[1] === 'install-script') {
    printInstallScript()
    return
  }
  const parsed = parse(argv)
  if (parsed.printCliVersion) {
    process.stdout.write(`${CLI_VERSION}\n`)
    return
  }
  if (!parsed.command) {
    process.stdout.write(`${usage()}\n`)
    return
  }
  if (
    parsed.command.resource === 'app'
    && parsed.command.verb === 'doctor'
    && !parsed.instance
    && discoverInstances().length > 1
  ) {
    const answering = (await describeInstances(CLI_VERSION)).filter((instance) => instance.error !== 'RADIUS_NOT_RUNNING')
    if (answering.length > 1) {
      await doctorAcrossInstances(parsed.json, answering)
      return
    }
  }
  let instance
  try {
    instance = await selectReachableInstance(parsed.instance)
  } catch (error) {
    if (!parsed.launch) throw error
    await launchRadius()
    const deadline = Date.now() + parsed.timeoutMs
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      try { instance = selectInstance(parsed.instance); break } catch { /* keep waiting */ }
    }
    if (!instance) throw new RadiusCliError('RADIUS_NOT_RUNNING', 'Radius did not become ready')
  }
  const handshake = await requestInstance(instance, 'handshake', {
    client: 'radius-cli',
    clientVersion: CLI_VERSION,
    protocol: { min: RADIUS_AUTOMATION_PROTOCOL_MIN, max: RADIUS_AUTOMATION_PROTOCOL_MAX },
  }, parsed.timeoutMs) as RadiusAutomationHandshake
  if (parsed.command.verb === 'subscribe') {
    await subscribeInstance(instance, parsed.command.options ?? {}, (event) => {
      process.stdout.write(`${JSON.stringify(event)}\n`)
    })
    return
  }
  const capability = capabilityFor(parsed.command)
  if (capability && handshake.capabilities[capability] === undefined) {
    throw new RadiusCliError('CAPABILITY_UNAVAILABLE', `The connected Radius app does not support ${capability}`)
  }
  if (parsed.command.resource === 'chat') {
    await runChatCommand(instance, { ...parsed, command: parsed.command })
    return
  }
  const commandValue = await requestInstance(instance, 'command', { command: parsed.command }, parsed.timeoutMs)
  const value = parsed.command.resource === 'app' && parsed.command.verb === 'doctor'
    ? {
        ...(commandValue && typeof commandValue === 'object' ? commandValue as Record<string, unknown> : {}),
        cliVersion: CLI_VERSION,
        distribution: cliDistribution(),
        appVersion: handshake.appVersion,
        protocol: handshake.protocol,
        compatible: true,
        machineId: machineId(),
      }
    : commandValue
  if (parsed.json || parsed.jsonl) {
    process.stdout.write(`${JSON.stringify(value, null, parsed.jsonl ? 0 : 2)}\n`)
    return
  }
  if (parsed.command.resource === 'tab' && parsed.command.verb === 'open' && value && typeof value === 'object') {
    const id = (value as Record<string, unknown>).id
    if (typeof id === 'string') process.stdout.write(`${id}\n`)
    return
  }
  if (parsed.command.resource === 'group' && parsed.command.verb === 'create' && value && typeof value === 'object') {
    const id = (value as Record<string, unknown>).id
    if (typeof id === 'string') process.stdout.write(`${id}\n`)
    return
  }
  if (mutation(parsed.command)) return
  if (value !== null && value !== undefined && value !== '') process.stdout.write(`${human(value)}\n`)
}

main().catch((error) => {
  const normalized = error instanceof RadiusCliError
    ? error
    : new RadiusCliError('INTERNAL_ERROR', error instanceof Error ? error.message : String(error))
  const wantsJson = process.argv[2] !== 'events' &&
    (process.argv.includes('--json') || process.argv.includes('--jsonl'))
  const guidance = [normalized.details?.hint, normalized.details?.command ? `Run: ${String(normalized.details.command)}` : undefined]
    .filter((line): line is string => typeof line === 'string' && line.length > 0)
  process.stderr.write(`${wantsJson ? JSON.stringify({ error: { code: normalized.code, message: normalized.message, details: normalized.details } }) : [`${normalized.code}: ${normalized.message}`, ...guidance].join('\n')}\n`)
  process.exitCode = normalized.code === 'INVALID_REQUEST' ? 2
    : normalized.code.endsWith('_NOT_FOUND') ? 3
      : normalized.code.includes('CONFLICT') ? 4
        : ['RADIUS_NOT_RUNNING', 'INSTANCE_AMBIGUOUS', 'AUTHENTICATION_FAILED', 'PROTOCOL_INCOMPATIBLE'].includes(normalized.code) ? 5
          : normalized.code.startsWith('MACHINE_') ? 6
            : 1
})
