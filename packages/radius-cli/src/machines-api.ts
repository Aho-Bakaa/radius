import { addMachine, amikaBinary, amikaRigOf, amikaTokenDirectory, clearRadiusAmikaToken, commandConnection, isMachineName, MachineError, normalizeSshTarget, radiusAmikaToken, radiusAmikaTokenExpiry, radiusAmikaTokenOwner, readMachines, saveRadiusAmikaToken, type MachineErrorKind } from './machines.js'
import { listSshConfigHosts } from './ssh-config.js'

/**
 * The slice of machine support the Radius app uses to start processes on
 * other Macs. Kept separate from the CLI entry so the app bundles no command
 * handling.
 */
export interface RemoteMachine {
  /** What this Mac calls it. */
  name: string
  /** How it is reached: an ssh destination or `amika:<rig>`. */
  target: string
  /** The Mac that was added. Whatever answers at `target` must be this one. */
  machineId: string
  hostname: string
  user: string
  arch: string
}

export interface RemoteCommand {
  program: string
  /** Append the remote command line as the last argument. */
  args: string[]
}

/** Macs added with `radius machine add`. */
export function listRemoteMachines(): RemoteMachine[] {
  return readMachines().map((machine) => ({
    name: machine.name,
    target: machine.target,
    machineId: machine.machineId,
    hostname: machine.hostname,
    user: machine.user,
    arch: machine.arch,
  }))
}

/** How to run one command line on a target (ssh, or Amika for `amika:<rig>`), never asking a question. */
export function remoteCommandFor(target: string): RemoteCommand {
  return commandConnection(target)
}

/** True for a target that is reached through Amika (`amika:<rig>`). */
export function isAmikaTarget(target: string): boolean {
  return amikaRigOf(target) !== null
}

/**
 * The short-lived Amika token the Radius app holds for the person signed in to
 * it. While one is saved, Amika's CLI runs as that person: no Amika account
 * and no `amika auth login`. Saved readable by this user only.
 */
export { amikaBinary, amikaTokenDirectory, clearRadiusAmikaToken, radiusAmikaToken, radiusAmikaTokenExpiry, radiusAmikaTokenOwner, saveRadiusAmikaToken }

export interface SshHost {
  /** The name in the ssh config: what is handed to ssh. */
  alias: string
  /** Other names on the same `Host` line. */
  aliases: string[]
  hostname: string | null
  user: string | null
  /** The machine name it was added under, when it has been. */
  addedAs: string | null
}

/**
 * A name Amika writes into the ssh config for one of its rigs
 * (`<rig>.<id>.<control plane>.amika`, in `~/.ssh/amika.conf`). It is for
 * Amika's own connections: a rig is added as `amika:<rig>`.
 */
function isAmikaAlias(alias: string): boolean {
  return alias.toLowerCase().endsWith('.amika')
}

/**
 * Hosts named in the person's ssh config that could be one of their Macs:
 * no patterns, no Git forge entries, and none of the names Amika writes there
 * for its rigs. Never connects to anything.
 */
export function listSshHosts(): SshHost[] {
  const added = readMachines()
  return listSshConfigHosts().filter((host) => !host.gitOnly && !isAmikaAlias(host.alias)).map((host) => ({
    alias: host.alias,
    aliases: host.aliases,
    hostname: host.hostname,
    user: host.user,
    addedAs: added.find((machine) => machine.target === host.alias)?.name ?? null,
  }))
}

/**
 * A destination as a machine added through it is saved: `host:2222` becomes
 * `ssh://host:2222`, everything else is left as typed. What a person typed is
 * matched against `RemoteMachine.target` through this.
 */
/** Whether `name` can be what this Mac calls a machine (lowercase, up to 32 characters, not `local`). */
export { isMachineName }

export function savedTargetFor(target: string): string {
  return normalizeSshTarget(target)
}

export type AddRemoteMachineFailureKind = MachineErrorKind | 'failed'

export type AddRemoteMachineResult =
  | {
      ok: true
      machine: RemoteMachine
      /** It was already one of this Mac's machines, reached the same way. */
      alreadyAdded: boolean
      /** The Radius release that was installed there to add it, when one was. */
      installedVersion: string | null
    }
  | {
      ok: false
      kind: AddRemoteMachineFailureKind
      message: string
      hint: string | null
      /**
       * The line a person runs in a terminal to get past it (a password, a new
       * host key), written for the `radius` command; null when a terminal
       * would not help.
       */
      command: string | null
      /** Radius is missing there, or too old: adding again with `install` puts the latest release there. */
      installable: boolean
    }

/**
 * Adds a Mac without asking anything: what needs a person (a password, a host
 * key, a yes to installing) comes back as the reason, never as a prompt.
 */
export async function addRemoteMachine(options: {
  target: string
  /** Install Radius there when it is missing or too old to pair with. */
  install?: boolean
  /** Add it without Radius there (for agent sessions that move to it); `install` wins. */
  withoutRadius?: boolean
  /** The name to add it under; by default one made from the target. */
  name?: string
  onProgress?: (message: string) => void
}): Promise<AddRemoteMachineResult> {
  try {
    const result = await addMachine({
      target: options.target,
      interactive: false,
      ...(options.install ? { install: true } : {}),
      ...(options.withoutRadius ? { withoutRadius: true } : {}),
      ...(options.name ? { name: options.name } : {}),
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    })
    const { machine } = result
    return {
      ok: true,
      machine: { name: machine.name, target: machine.target, machineId: machine.machineId, hostname: machine.hostname, user: machine.user, arch: machine.arch },
      alreadyAdded: result.alreadyAdded,
      installedVersion: result.installed?.version ?? null,
    }
  } catch (error) {
    if (!(error instanceof MachineError)) {
      return { ok: false, kind: 'failed', message: error instanceof Error ? error.message : String(error), hint: null, command: null, installable: false }
    }
    const details = error.details ?? {}
    return {
      ok: false,
      kind: error.kind,
      message: error.message,
      hint: typeof details.hint === 'string' ? details.hint : null,
      // An install is answered here with a button, not in a terminal.
      command: typeof details.command === 'string' && details.installable !== true ? details.command : null,
      installable: details.installable === true,
    }
  }
}
