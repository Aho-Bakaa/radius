import { execFileSync } from 'node:child_process'
import { statSync } from 'node:fs'
import { arch, hostname, release, userInfo } from 'node:os'
import { createInterface } from 'node:readline'

import { discoverInstances, requestInstance, RadiusCliError, selectInstance } from './client.js'
import { machineId } from './machine-identity.js'
import { amikaRigName, buildMoveTargets, formatMoveTargets, type MoveTargetsReport } from './machine-targets.js'
import {
  addMachine,
  defaultMachineName,
  findMachine,
  assertSavedMachine,
  installOnMachine,
  listAmikaRigs,
  listMachineStatuses,
  loginToMachine,
  MachineError,
  machineStatus,
  radiusInstallScript,
  readMachines,
  removeMachine,
  renameMachine,
  shellQuote,
  type MachineStatus,
} from './machines.js'
import {
  RADIUS_AUTOMATION_PROTOCOL_MAX,
  RADIUS_AUTOMATION_PROTOCOL_MIN,
  RADIUS_MACHINE_PROTOCOL_MAX,
  RADIUS_MACHINE_PROTOCOL_MIN,
  type RadiusAppMachines,
  type RadiusAutomationHandshake,
  type RadiusMachineHello,
  type RadiusMachineInstance,
} from './protocol.js'
import { listSshConfigHosts } from './ssh-config.js'

export const MACHINE_USAGE = `radius machine <verb> [options]

  radius machine targets [--check]         Every place an agent session can move to (this Mac, Radius
                                           Cloud Macs, added Macs, ssh config hosts, Amika rigs), whether
                                           it is ready, and the commands that set it up
      [--no-amika] [--instance <id>]         --check connects to added Macs to see how each is doing
  radius machine hosts [--amika]           Hosts in your ssh config you can add (--amika: your Amika rigs too)
  radius machine add <ssh-target>          Add a Mac you reach with ssh
  radius machine add amika:<rig>           Add a Mac you reach through Amika
      [--name <name>] [--install]            --install puts Radius there without asking
      [--without-radius]                     add it for agent sessions only, installing nothing there
      [--download-url <https-url>]           install this build instead of the latest release
  radius machine ls                        Machines added here, and how each is doing now
  radius machine login <name>              Log in again (a password or a code)
  radius machine update <name>             Reinstall the latest Radius there (it must not be running)
  radius machine rename <name> <new-name>
  radius machine rm <name>                 Forget a machine (nothing is removed there)

Run any command on an added machine with --on (it drives the Radius app there,
which must be running):
  radius --on studio app status
  radius --on studio chat send "Run the tests" --project-path /Users/me/code/app

Agents in a Radius chat: to work on another Mac, move the session with the
switch_workspace tool instead. Its file and shell tools then run there, and the
other Mac needs no Radius app.

All verbs accept --json.`

function distribution(): 'app' | 'npm' {
  return process.env.RADIUS_CLI_DISTRIBUTION === 'app' ? 'app' : 'npm'
}

/** A person who can answer ssh's questions (a password, a code, a host key). */
function atTerminal(): boolean {
  return process.stdin.isTTY === true && process.stderr.isTTY === true
}

function osVersion(): string {
  if (process.platform !== 'darwin') return release()
  try {
    return execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8', timeout: 5_000 }).trim()
  } catch {
    return release()
  }
}

/** True when this user owns the console: a desktop session Radius can open windows in. */
function hasConsoleSession(): boolean {
  try {
    return statSync('/dev/console').uid === process.getuid?.()
  } catch {
    return false
  }
}

/** Every running Radius for this user, each asked whether it can talk to this CLI. */
export async function describeInstances(cliVersion: string): Promise<RadiusMachineInstance[]> {
  return await Promise.all(discoverInstances().map(async (instance) => {
    const base = { channel: instance.channel, instanceId: instance.instanceId, pid: instance.pid }
    try {
      const handshake = await requestInstance(instance, 'handshake', {
        client: 'radius-cli',
        clientVersion: cliVersion,
        protocol: { min: RADIUS_AUTOMATION_PROTOCOL_MIN, max: RADIUS_AUTOMATION_PROTOCOL_MAX },
      }, 3_000) as RadiusAutomationHandshake
      return { ...base, appVersion: handshake.appVersion, compatible: true }
    } catch (error) {
      return {
        ...base,
        appVersion: instance.appVersion,
        compatible: false,
        error: error instanceof RadiusCliError ? error.code : String(error),
      }
    }
  }))
}

export async function machineHello(cliVersion: string): Promise<RadiusMachineHello> {
  return {
    arch: arch(),
    cliVersion,
    consoleSession: hasConsoleSession(),
    distribution: distribution(),
    hostname: hostname(),
    // A descriptor whose socket no longer answers is a crashed app, not an instance.
    instances: (await describeInstances(cliVersion)).filter((instance) => instance.error !== 'RADIUS_NOT_RUNNING'),
    machineId: machineId(),
    machineProtocol: { min: RADIUS_MACHINE_PROTOCOL_MIN, max: RADIUS_MACHINE_PROTOCOL_MAX },
    osVersion: osVersion(),
    platform: process.platform,
    user: userInfo().username,
  }
}

function confirm(question: string): Promise<boolean> {
  return new Promise((resolveAnswer) => {
    const prompt = createInterface({ input: process.stdin, output: process.stderr })
    prompt.question(`${question} [Y/n] `, (answer) => {
      prompt.close()
      resolveAnswer(!answer.trim().toLowerCase().startsWith('n'))
    })
  })
}

type Flags = {
  amika: boolean
  check: boolean
  downloadUrl?: string
  install: boolean
  instance?: string
  json: boolean
  name?: string
  noAmika: boolean
  values: string[]
  withoutRadius: boolean
}

function parseFlags(args: readonly string[]): Flags {
  const flags: Flags = { amika: false, check: false, install: false, json: false, noAmika: false, values: [], withoutRadius: false }
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--json') flags.json = true
    else if (arg === '--install') flags.install = true
    else if (arg === '--without-radius') flags.withoutRadius = true
    else if (arg === '--amika') flags.amika = true
    else if (arg === '--check') flags.check = true
    else if (arg === '--no-amika') flags.noAmika = true
    else if (arg === '--name' || arg === '--download-url' || arg === '--instance') {
      const value = args[index + 1]
      if (!value) throw new RadiusCliError('INVALID_REQUEST', `${arg} requires a value`)
      if (arg === '--name') flags.name = value
      else if (arg === '--instance') flags.instance = value
      else flags.downloadUrl = value
      index += 1
    } else if (arg.startsWith('-') && arg !== '-') {
      throw new RadiusCliError('INVALID_REQUEST', `Unknown option: ${arg}`)
    } else flags.values.push(arg)
  }
  return flags
}

function requireValue(flags: Flags, index: number, what: string): string {
  const value = flags.values[index]
  if (!value) throw new RadiusCliError('INVALID_REQUEST', `Missing ${what}`)
  return value
}

function print(flags: Flags, json: unknown, human: string): void {
  process.stdout.write(flags.json ? `${JSON.stringify(json, null, 2)}\n` : `${human}\n`)
}

const STATE_LABEL: Record<MachineStatus['state'], string> = {
  app_not_running: 'not running',
  connected: 'connected',
  host_key_changed: 'host key changed',
  identity_changed: 'different Mac',
  needs_login: 'needs login',
  needs_update: 'needs update',
  radius_missing: 'Radius missing',
  unreachable: 'unreachable',
}

function statusLine(status: MachineStatus): string {
  const version = status.appVersion ? `Radius ${status.appVersion}` : `CLI ${status.cliVersion}`
  const line = `${status.name.padEnd(16)} ${STATE_LABEL[status.state].padEnd(16)} ${status.target}  ${version}`
  return status.reason ? `${line}\n${' '.repeat(17)}${status.reason}` : line
}

/**
 * What the Radius app on this Mac offers switch_workspace, or why it could not
 * be asked. With several apps running and none named, the newest that answers.
 */
async function askAppForMachines(selector: string | undefined): Promise<RadiusAppMachines | { error: string }> {
  const ask = async (instance: ReturnType<typeof selectInstance>) =>
    await requestInstance(instance, 'command', { command: { resource: 'app', verb: 'machines' } }, 10_000) as RadiusAppMachines
  const describe = (error: unknown) => error instanceof RadiusCliError && error.code === 'CAPABILITY_UNAVAILABLE'
    ? 'the running Radius is too old to list Cloud Macs; update it'
    : error instanceof RadiusCliError ? `${error.code}: ${error.message}` : String(error)
  const named = selector ?? (process.env.RADIUS_INSTANCE_ID?.trim() || undefined)
  try {
    return await ask(selectInstance(named))
  } catch (error) {
    if (named || !(error instanceof RadiusCliError) || error.code !== 'INSTANCE_AMBIGUOUS') return { error: describe(error) }
    let last: unknown = error
    for (const instance of discoverInstances()) {
      try {
        return await ask(instance)
      } catch (failure) {
        last = failure
      }
    }
    return { error: describe(last) }
  }
}

/** This Mac's own rig in Amika, named as the Radius app names it from LocalHostName. */
function thisMacRig(): string {
  try {
    const name = execFileSync('/usr/sbin/scutil', ['--get', 'LocalHostName'], { encoding: 'utf8', timeout: 5_000 }).trim()
    if (name) return amikaRigName(name)
  } catch {
    // Fall back to the host name, as the app does.
  }
  return amikaRigName(hostname())
}

export async function gatherMoveTargets(options: { check: boolean; amika: boolean; instance?: string }): Promise<MoveTargetsReport> {
  const [app, machines] = await Promise.all([
    askAppForMachines(options.instance),
    options.check ? listMachineStatuses() : Promise.resolve(readMachines()),
  ])
  return buildMoveTargets({
    amika: options.amika ? listAmikaRigs() : null,
    app,
    machines,
    nameFor: defaultMachineName,
    thisMacRig: options.amika ? thisMacRig() : null,
    quote: shellQuote,
    sshHosts: listSshConfigHosts(),
  })
}

export async function runMachineCommand(args: readonly string[], cliVersion: string): Promise<void> {
  const verb = args[0]
  if (!verb || verb === 'help' || args.includes('--help')) {
    process.stdout.write(`${MACHINE_USAGE}\n`)
    return
  }
  const flags = parseFlags(args.slice(1))

  switch (verb) {
    case 'hello': {
      const hello = await machineHello(cliVersion)
      // One line: the Mac that asked reads the last line of what ssh printed.
      process.stdout.write(`${JSON.stringify(hello)}\n`)
      return
    }
    case 'targets': {
      const report = await gatherMoveTargets({ amika: !flags.noAmika, check: flags.check, ...(flags.instance ? { instance: flags.instance } : {}) })
      print(flags, report, formatMoveTargets(report))
      return
    }
    case 'hosts': {
      const added = readMachines()
      const hosts = listSshConfigHosts().map((host) => ({
        ...host,
        addedAs: added.find((machine) => machine.target === host.alias)?.name ?? null,
      }))
      // Amika rigs are optional: without its CLI the listing is just the ssh config.
      const listing = flags.amika ? listAmikaRigs() : null
      const amika = listing?.available
        ? {
            available: true as const,
            rigs: listing.rigs.map((rig) => ({
              ...rig,
              addedAs: added.find((machine) => machine.target === rig.target)?.name ?? null,
            })),
          }
        : listing
      const lines = hosts.filter((host) => !host.gitOnly).map((host) => {
        const where = [host.user, host.hostname].filter(Boolean).join('@')
          || (host.aliases.length > 0 ? `also ${host.aliases.join(', ')}` : '')
        return `${host.alias.padEnd(24)} ${where}${host.addedAs ? `  (added as ${host.addedAs})` : ''}`
      })
      if (amika?.available) {
        lines.push(...amika.rigs.map((rig) => {
          const where = ['Amika rig', rig.runtime, rig.host ? `on ${rig.host}` : null, rig.state].filter(Boolean).join(', ')
          return `${rig.target.padEnd(24)} ${where}${rig.addedAs ? `  (added as ${rig.addedAs})` : ''}`
        }))
      } else if (amika) {
        lines.push(`Amika rigs unavailable: ${amika.reason.replace(/\.$/u, '')}.${amika.command ? ` Run: ${amika.command}` : ''}`)
      }
      print(flags, { hosts, ...(amika ? { amika } : {}) }, lines.length === 0
        ? 'Your ssh config lists no hosts. Add one with: radius machine add user@host'
        : lines.join('\n'))
      return
    }
    case 'add': {
      const target = requireValue(flags, 0, 'an ssh target: radius machine add <ssh-target>')
      const interactive = atTerminal()
      const result = await addMachine({
        confirmInstall: confirm,
        ...(flags.downloadUrl ? { downloadUrl: flags.downloadUrl } : {}),
        install: flags.install,
        interactive,
        name: flags.name,
        withoutRadius: flags.withoutRadius,
        // With --json, stderr carries one JSON error and nothing else.
        ...(flags.json ? {} : { onProgress: (message: string) => process.stderr.write(`${message}\n`) }),
        target,
      })
      const running = result.hello.instances.some((instance) => instance.compatible)
      // Added from plain ssh: no Radius there to start, and agent sessions do not need one.
      const bare = result.hello.cliVersion === ''
      const notes = [
        `${result.alreadyAdded ? 'Already added' : 'Added'} ${result.machine.name}: ${result.machine.hostname} answers (${result.machine.target})`,
        ...(bare ? ['Radius is not installed there. Agent sessions can move there; `radius --on` needs Radius there (add again with --install).'] : []),
        ...(running || bare ? [] : [
          result.hello.consoleSession
            ? `Radius is not running there yet. Start it with: radius --on ${result.machine.name} app status --launch`
            : `Radius is not running there, and ${result.hello.user} is not logged in at that Mac's screen. Log in there once so Radius can open.`,
        ]),
      ]
      print(flags, { ...result, state: running ? 'connected' : bare ? 'without_radius' : 'app_not_running' }, notes.join('\n'))
      return
    }
    case 'ls':
    case 'list': {
      const machines = await listMachineStatuses()
      print(flags, { machines }, machines.length === 0
        ? 'No machines yet. Add one with: radius machine add <ssh-target>'
        : machines.map(statusLine).join('\n'))
      return
    }
    case 'login': {
      const machine = findMachine(requireValue(flags, 0, 'a machine name'))
      if (!atTerminal()) {
        throw new MachineError('needs_terminal', 'Logging in needs a terminal: a person types the password or code', {
          command: `radius machine login ${shellQuote(machine.name)}`,
        })
      }
      loginToMachine(machine.target)
      const status = await machineStatus(machine)
      print(flags, status, statusLine(status))
      return
    }
    case 'update': {
      const machine = findMachine(requireValue(flags, 0, 'a machine name'))
      // Replacing Radius is only for the Mac that was added, whatever now answers at its address.
      await assertSavedMachine(machine)
      const installed = await installOnMachine(machine.target, {
        ...(flags.downloadUrl ? { downloadUrl: flags.downloadUrl } : {}),
        force: true,
      })
      print(flags, { installed, machine: machine.name }, `${machine.name} now has Radius ${installed.version}`)
      return
    }
    case 'rename': {
      const renamed = renameMachine(requireValue(flags, 0, 'a machine name'), requireValue(flags, 1, 'the new name'))
      print(flags, renamed, `${flags.values[0]} is now ${renamed.name}`)
      return
    }
    case 'rm':
    case 'remove': {
      const removed = removeMachine(requireValue(flags, 0, 'a machine name'))
      print(flags, { removed: removed.name }, `Forgot ${removed.name}. Nothing was changed on that Mac.`)
      return
    }
    default:
      throw new RadiusCliError('INVALID_REQUEST', `Unknown machine verb: ${verb}`)
  }
}

export function printInstallScript(): void {
  process.stdout.write(radiusInstallScript())
}
