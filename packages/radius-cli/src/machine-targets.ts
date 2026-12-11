import type { RadiusAppMachines } from './protocol.js'
import type { AmikaRigListing, MachineRecord, MachineState, MachineStatus } from './machines.js'
import type { SshConfigHost } from './ssh-config.js'

/**
 * Every place an agent session can be moved to with switch_workspace, and for
 * each one what has to happen first. This is what `radius machine targets`
 * prints: one list an agent reads before it moves, sets a Mac up, or tells
 * the person what to type.
 */
export type MoveTargetKind =
  /** The Mac this command runs on. */
  | 'local'
  /** A Radius Cloud Mac (managed macOS VM), or the alias that picks or makes one. */
  | 'cloud_mac'
  /** A Mac added with `radius machine add`, reached with ssh or Amika. */
  | 'machine'
  /** A host in the ssh config that has not been added yet. */
  | 'ssh_host'
  /** An Amika rig that has not been added yet. */
  | 'amika_rig'

export type MoveReadiness =
  /** switch_workspace can move there now. */
  | 'ready'
  /** Run the `setup` commands first; an agent can run them itself. */
  | 'setup'
  /** A person has to type something in a terminal first (`person`). */
  | 'needs_person'
  /** Cannot be used now; `note` says why. */
  | 'unavailable'
  /** Not checked: pass --check to connect and see. */
  | 'unchecked'

export type RadiusAppState =
  /** The Radius app answers there: `radius --on <machine> …` works. */
  | 'running'
  | 'not_running'
  /** Radius is not installed there (sessions can still move there over ssh). */
  | 'missing'
  | 'outdated'
  | 'unchecked'
  /** Not a Mac `radius --on` drives (this Mac, a Cloud Mac). */
  | 'not_applicable'

export interface MoveTarget {
  /** What to pass as switch_workspace's `machine`. */
  machine: string
  kind: MoveTargetKind
  via: 'local' | 'cloud' | 'ssh' | 'amika'
  /** ssh destination, `amika:<rig>` or `cloud:<vm>`; null for this Mac and the Cloud Mac aliases. */
  target: string | null
  /** Saved with `radius machine add` (cloud Macs: known to the account). */
  added: boolean
  move: MoveReadiness
  radiusApp: RadiusAppState
  /** Raw state when known: a `radius machine ls` state, a Cloud Mac's VM state, an Amika rig's state. */
  state: string | null
  /** One sentence for the agent: what this is, and what is in the way. */
  note: string
  /** Commands that make it ready to move to, in order. An agent may run them. */
  setup: string[]
  /** Commands that put the Radius app there and start it, so `radius --on <machine>` works. */
  installRadius: string[]
  /** A line only a person can run in a terminal (a password, a code, a host key). */
  person: string | null
}

export interface MoveTargetsReport {
  /** What the running Radius app said, or why it could not be asked. */
  app:
    | { reachable: true; otherMacs: boolean; cloudMacs: boolean }
    | { reachable: false; reason: string }
  amika: { available: true } | { available: false; reason: string; command: string | null } | null
  targets: MoveTarget[]
}

export interface MoveTargetsInput {
  app: RadiusAppMachines | { error: string }
  machines: ReadonlyArray<MachineRecord | MachineStatus>
  sshHosts: readonly SshConfigHost[]
  amika: AmikaRigListing | null
  /** `shellQuote` from machines.ts, passed in so this file stays pure. */
  quote: (value: string) => string
  /**
   * The name `radius machine add <target>` would save it under, given the
   * Macs already saved (`defaultMachineName` from machines.ts); null when it
   * cannot make one.
   */
  nameFor: (target: string, taken: (name: string) => boolean) => string | null
  /** The rig that stands for this Mac in Amika (see `amikaRigName`): never a place to move to. */
  thisMacRig?: string | null
}

/**
 * The name a Mac's own Amika rig gets from its LocalHostName, as the Radius
 * app makes it (`amikaHostname` in radius/src/main/lib/remote-macs/amika-host.ts).
 */
export function amikaRigName(computerName: string): string {
  const name = computerName
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\.local$/u, '')
    .replace(/[^a-z0-9.-]+/gu, '-')
    .replace(/^[-.]+|[-.]+$/gu, '')
    .slice(0, 48)
  return name || 'mac'
}

function isStatus(machine: MachineRecord | MachineStatus): machine is MachineStatus {
  return typeof (machine as MachineStatus).state === 'string'
}

const AMIKA_PREFIX = 'amika:'
/** The ssh aliases the app's switch_workspace offers before they are added (`HOST_NAME` in remote-macs/host.ts). */
const MOVABLE_SSH_ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/u

function radiusAppOf(state: MachineState | null, record: MachineRecord): RadiusAppState {
  switch (state) {
    case null:
      // Added without Radius (`--without-radius`): nothing to drive there.
      return record.cliVersion === '' ? 'missing' : 'unchecked'
    case 'connected': return 'running'
    case 'app_not_running': return 'not_running'
    case 'radius_missing': return 'missing'
    case 'needs_update': return 'outdated'
    default: return 'unchecked'
  }
}

/**
 * True for a name switch_workspace reads as something other than a remote
 * host: "local" (this Mac) and the Cloud Mac aliases (`parseCloudMacAlias` in
 * radius/src/main/lib/remote-macs/host.ts). A host listed under one is moved
 * to by its target instead, which the tool also matches.
 */
export function isShadowedMachineName(name: string): boolean {
  if (name === 'local') return true
  const normalized = name.trim().toLowerCase().replace(/[\s_-]+/gu, ' ')
  return ['cloud mac', 'cloud', 'new cloud mac', 'new cloud'].includes(normalized)
}

/** The host part of an ssh destination: what `ssh-keygen -R` takes. */
function sshHostOf(target: string): string {
  const withoutScheme = target.startsWith('ssh://') ? target.slice('ssh://'.length) : target
  const host = withoutScheme.slice(withoutScheme.lastIndexOf('@') + 1)
  const port = /^(.*):(\d+)$/u.exec(host)
  return port ? `[${port[1]}]:${port[2]}` : host
}

function machineTarget(
  machine: MachineRecord | MachineStatus,
  quote: (value: string) => string,
  rigState: string | null,
  sshHostName: string | null,
): MoveTarget {
  const status = isStatus(machine) ? machine : null
  const state = status?.state ?? null
  const via = machine.target.startsWith(AMIKA_PREFIX) ? 'amika' : 'ssh'
  const name = quote(machine.name)
  const radiusApp = radiusAppOf(state, machine)
  // Re-adding a Mac whose Radius answers only refreshes the entry: an outdated one is replaced with update.
  const installRadius = radiusApp === 'missing'
    ? [`radius machine add ${quote(machine.target)} --name ${name} --install --json`, `radius --on ${name} app status --launch --json`]
    : radiusApp === 'outdated'
      ? [`radius machine update ${name} --json`, `radius --on ${name} app status --launch --json`]
    : radiusApp === 'not_running' || radiusApp === 'unchecked'
      ? [`radius --on ${name} app status --launch --json`]
      : []
  const base = {
    machine: machine.name,
    kind: 'machine' as const,
    via,
    target: machine.target,
    added: true,
    radiusApp,
    state: state ?? rigState,
    setup: [] as string[],
    installRadius,
    person: null as string | null,
  } satisfies Omit<MoveTarget, 'move' | 'note'>
  const where = via === 'amika' ? 'Amika' : 'ssh'
  const who = `${machine.user}@${machine.hostname}`
  switch (state) {
    case null:
      return { ...base, move: 'unchecked', note: `Added Mac (${who}) reached with ${where}. Not checked: run with --check to connect.` }
    case 'connected':
    case 'app_not_running':
    case 'radius_missing':
    case 'needs_update':
      // A move needs only the connection: the session brings its own pinned agent runtime.
      return { ...base, move: 'ready', note: `Added Mac (${who}) reached with ${where}. ${status?.reason ?? 'Radius is running there.'}` }
    case 'needs_login':
      // Amika signs in with its own command, or with the sign-in the Radius app renews.
      return via === 'amika'
        ? {
            ...base,
            move: 'needs_person',
            person: 'amika auth login',
            note: `The Amika sign-in has lapsed. Opening Radius on this Mac signed in renews it; otherwise a person runs \`amika auth login\`.`,
          }
        : {
            ...base,
            move: 'needs_person',
            person: `radius machine login ${name}`,
            note: `ssh needs a password, a code or a host key typed by a person before anything reaches ${machine.name}.`,
          }
    case 'host_key_changed': {
      const host = quote(sshHostName ?? sshHostOf(machine.target))
      return {
        ...base,
        move: 'needs_person',
        person: `ssh-keygen -R ${host} && radius machine login ${name}`,
        note: `${status?.reason ?? 'The Mac answers with a different host key.'} A person checks the new key belongs to their Mac, removes the old one, and logs in again to accept it. Nothing is sent there until then.`,
      }
    }
    case 'identity_changed':
      return {
        ...base,
        move: 'needs_person',
        person: `radius machine rm ${name} && radius machine add ${quote(machine.target)} --name ${name}`,
        note: `${status?.reason ?? 'A different Mac answers there now.'} Nothing is sent there until the person confirms it is theirs and adds it again.`,
      }
    case 'unreachable':
      return { ...base, move: 'unavailable', note: `${machine.name} does not answer: ${status?.reason ?? 'unreachable'}.` }
  }
}

/** Builds the report from what was gathered. Pure: the gathering is `gatherMoveTargets`. */
export function buildMoveTargets(input: MoveTargetsInput): MoveTargetsReport {
  const { quote } = input
  const app = 'error' in input.app ? null : input.app
  const targets: MoveTarget[] = [{
    machine: 'local',
    kind: 'local',
    via: 'local',
    target: null,
    added: true,
    move: 'ready',
    radiusApp: 'not_applicable',
    state: null,
    note: 'The Mac the Radius app runs on. Pass a folder as `path` to move to another folder here.',
    setup: [],
    installRadius: [],
    person: null,
  }]

  // Radius Cloud Macs: only the app knows them.
  const cloudHosts = app?.hosts.filter((host) => host.kind === 'cloud_mac') ?? []
  if (app?.cloudMacs) {
    for (const host of cloudHosts) {
      const stopped = host.cloudVmState && host.cloudVmState !== 'running'
      targets.push({
        machine: host.name,
        kind: 'cloud_mac',
        via: 'cloud',
        target: host.target,
        added: true,
        move: 'ready',
        radiusApp: 'not_applicable',
        state: host.cloudVmState ?? null,
        note: `Radius Cloud Mac${host.displayName ? ` "${host.displayName}"` : ''}${stopped ? `, ${host.cloudVmState === 'stopped' ? 'stopped: it wakes on the move' : host.cloudVmState}` : ''}.`,
        setup: [],
        installRadius: [],
        person: null,
      })
    }
    targets.push({
      machine: 'Cloud Mac',
      kind: 'cloud_mac',
      via: 'cloud',
      target: null,
      added: true,
      move: 'ready',
      radiusApp: 'not_applicable',
      state: null,
      note: cloudHosts.length > 0
        ? 'Reuses or wakes an existing Radius Cloud Mac.'
        : 'Spins up a Radius Cloud Mac on demand (nothing to set up).',
      setup: [],
      installRadius: [],
      person: null,
    }, {
      machine: 'New Cloud Mac',
      kind: 'cloud_mac',
      via: 'cloud',
      target: null,
      added: false,
      move: 'ready',
      radiusApp: 'not_applicable',
      state: null,
      note: 'Spins up a fresh Radius Cloud Mac.',
      setup: [],
      installRadius: [],
      person: null,
    })
  } else {
    targets.push({
      machine: 'Cloud Mac',
      kind: 'cloud_mac',
      via: 'cloud',
      target: null,
      added: false,
      move: app ? 'unavailable' : 'unchecked',
      radiusApp: 'not_applicable',
      state: null,
      note: app
        ? 'Radius Cloud Macs are not enabled for this account.'
        : 'Unknown: the Radius app on this Mac could not be asked (see app.reason).',
      setup: [],
      installRadius: [],
      person: null,
    })
  }

  // Amika rigs by name, so an added rig shows its state and an unadded one is offered.
  const rigs = input.amika?.available ? input.amika.rigs : []
  const rigState = (target: string) => rigs.find((rig) => rig.target === target)?.state ?? null
  const addedTargets = new Set(input.machines.map((machine) => machine.target))
  for (const machine of input.machines) {
    const sshHostName = input.sshHosts.find((host) => host.alias === machine.target)?.hostname ?? null
    const entry = machineTarget(machine, quote, machine.target.startsWith(AMIKA_PREFIX) ? rigState(machine.target) : null, sshHostName)
    // The same key order as every other entry, for whoever reads the JSON.
    const { machine: name, kind, via, target, added, move, radiusApp, state, note, setup, installRadius, person } = entry
    targets.push({ machine: name, kind, via, target, added, move, radiusApp, state, note, setup, installRadius, person })
  }

  // Macs the app was told about with RADIUS_CLAUDE_REMOTE_HOSTS: switch_workspace takes them, nothing here saved them.
  const savedNames = new Set(input.machines.map((machine) => machine.name))
  for (const host of app?.hosts ?? []) {
    if (host.kind !== 'machine' || savedNames.has(host.name) || addedTargets.has(host.target)) continue
    targets.push({
      machine: isShadowedMachineName(host.name) ? host.target : host.name,
      kind: 'machine',
      via: host.target.startsWith(AMIKA_PREFIX) ? 'amika' : 'ssh',
      target: host.target,
      added: false,
      move: 'ready',
      radiusApp: 'unchecked',
      state: null,
      note: 'Named in RADIUS_CLAUDE_REMOTE_HOSTS for the Radius app; not added with radius machine add.',
      setup: [],
      installRadius: [],
      person: null,
    })
  }

  // Names a target not added yet would be saved under: never one already saved, nor one handed out above.
  const reserved = new Set([...savedNames, ...targets.map((target) => target.machine)])
  const reserveName = (target: string): string | null => {
    const name = input.nameFor(target, (candidate) => reserved.has(candidate) || isShadowedMachineName(candidate))
    if (name) reserved.add(name)
    return name
  }

  for (const rig of rigs) {
    if (addedTargets.has(rig.target) || rig.name === input.thisMacRig) continue
    const running = !rig.state || /^(running|ready|active|online)$/iu.test(rig.state)
    const name = quote(rig.target)
    // Saved under this name; without one, switch_workspace also takes the `amika:<rig>` target.
    const savedAs = reserveName(rig.target)
    const nameFlag = savedAs ? ` --name ${quote(savedAs)}` : ''
    targets.push({
      machine: savedAs ?? rig.target,
      kind: 'amika_rig',
      via: 'amika',
      target: rig.target,
      added: false,
      move: running ? 'setup' : 'unavailable',
      radiusApp: 'unchecked',
      state: rig.state,
      note: running
        ? `Amika rig${rig.host ? ` on ${rig.host}` : ''}, not added here yet. A Mac signed in to Radius is added automatically within a few minutes; add it now to move at once.`
        : `Amika rig${rig.host ? ` on ${rig.host}` : ''} is ${rig.state}: start it in Amika (or open Radius on that Mac) first.`,
      setup: running ? [`radius machine add ${name}${nameFlag} --without-radius --json`] : [],
      installRadius: [
        `radius machine add ${name}${nameFlag} --install --json`,
        `radius --on ${savedAs ? quote(savedAs) : '<name from the add result>'} app status --launch --json`,
      ],
      person: null,
    })
  }

  // ssh config hosts. The app moves to these directly (the first move adds them);
  // adding first checks the connection and, with --install, puts Radius there.
  const offered = new Set(app?.hosts.filter((host) => host.kind === 'ssh_host').map((host) => host.name) ?? [])
  // Without the app's answer, assume it offers what its own filter would (`sshConfigCandidates`).
  const isOffered = (alias: string) => app ? offered.has(alias) : MOVABLE_SSH_ALIAS.test(alias)
  for (const host of input.sshHosts) {
    if (host.gitOnly || host.alias.toLowerCase().endsWith('.amika') || addedTargets.has(host.alias)) continue
    const where = [host.user, host.hostname].filter(Boolean).join('@')
    const alias = quote(host.alias)
    // A host called "cloud" is moved to only once it is saved under another name.
    const movable = isOffered(host.alias) && !isShadowedMachineName(host.alias)
    const savedAs = reserveName(host.alias)
    const nameFlag = savedAs ? ` --name ${quote(savedAs)}` : ''
    targets.push({
      // The app finds an offered host by its alias; one added first by the name it is saved under.
      machine: movable ? host.alias : savedAs ?? host.alias,
      kind: 'ssh_host',
      via: 'ssh',
      target: host.alias,
      added: false,
      move: movable ? 'ready' : 'setup',
      radiusApp: 'unchecked',
      state: null,
      note: `In the ssh config${where ? ` (${where})` : ''}, not added yet. Needs ssh key login; nothing has to be installed there for a session to move.${movable ? ' The first move adds it.' : ' Add it first, then move.'}`,
      setup: movable ? [] : [`radius machine add ${alias}${nameFlag} --without-radius --json`],
      installRadius: [
        `radius machine add ${alias}${nameFlag} --install --json`,
        `radius --on ${savedAs ? quote(savedAs) : '<name from the add result>'} app status --launch --json`,
      ],
      person: null,
    })
  }

  return {
    app: app
      ? { reachable: true, otherMacs: app.otherMacs, cloudMacs: app.cloudMacs }
      : { reachable: false, reason: 'error' in input.app ? input.app.error : 'unknown' },
    amika: input.amika === null
      ? null
      : input.amika.available
        ? { available: true }
        : { available: false, reason: input.amika.reason, command: input.amika.command ?? null },
    targets,
  }
}

const MOVE_LABEL: Record<MoveReadiness, string> = {
  needs_person: 'needs a person',
  ready: 'ready',
  setup: 'set up first',
  unavailable: 'unavailable',
  unchecked: 'unchecked',
}

/** The report as a person (or an agent reading text) wants it. */
export function formatMoveTargets(report: MoveTargetsReport): string {
  const lines: string[] = []
  if (!report.app.reachable) {
    lines.push(`Radius app not asked (${report.app.reason}): Cloud Macs unknown.`)
  } else if (!report.app.otherMacs) {
    lines.push('switch_workspace is off: a person turns it on in Radius Settings, AI, Other Macs.')
  }
  for (const target of report.targets) {
    const label = `${target.machine}`.padEnd(24)
    lines.push(`${label} ${target.kind.padEnd(10)} ${MOVE_LABEL[target.move].padEnd(14)} ${target.note}`)
    for (const command of target.setup) lines.push(`${' '.repeat(25)}setup:   ${command}`)
    if (target.person) lines.push(`${' '.repeat(25)}person:  ${target.person}`)
  }
  if (report.amika && !report.amika.available) {
    lines.push(`Amika rigs not listed: ${report.amika.reason.replace(/\.$/u, '')}.${report.amika.command ? ` Run: ${report.amika.command}` : ''}`)
  }
  lines.push('', 'Move with switch_workspace { machine: "<first column>", path?: "<folder there>" }. --json adds installRadius commands for `radius --on`.')
  return lines.join('\n')
}
