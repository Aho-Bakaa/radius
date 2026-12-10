/**
 * Types for `@sandbox-technologies/radius-cli/machines`, written out by hand so
 * the published package needs none of the CLI's source to type-check. Keep in
 * step with `src/machines-api.ts`; `scripts/pack-smoke.mjs` compiles against it.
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
export declare function listRemoteMachines(): RemoteMachine[]

/** How to run one command line on a target (ssh, or Amika for `amika:<rig>`), never asking a question. */
export declare function remoteCommandFor(target: string): RemoteCommand

/** True for a target that is reached through Amika (`amika:<rig>`). */
export declare function isAmikaTarget(target: string): boolean

/**
 * The short-lived Amika token the Radius app holds for the person signed in to
 * it. While one is saved, Amika's CLI runs as that person: no Amika account
 * and no `amika auth login`. Saved readable by this user only.
 */
export declare function saveRadiusAmikaToken(token: { expiresAt: number; owner?: string; token: string }): void
/** An opaque label for the account the saved token belongs to, or null. */
export declare function radiusAmikaTokenOwner(): string | null
/** When the saved token runs out (epoch ms), or null when none is saved. */
export declare function radiusAmikaTokenExpiry(): number | null
/** Forgets the token, as on sign-out. Amika's own sign-in is used again. */
export declare function clearRadiusAmikaToken(): void
/** Amika's CLI as Radius runs it: its own bundled copy when there is one, else the one on PATH. */
export declare function amikaBinary(): string
/** The folder under Radius's home where the app keeps what it holds for Amika. */
export declare function amikaTokenDirectory(): string
/** The token Radius holds for the signed-in person: none, expired, or the path of a usable one. */
export declare function radiusAmikaToken(now?: number): { state: 'none' } | { state: 'expired' } | { path: string; state: 'ready' }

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
 * Hosts named in the person's ssh config that could be one of their Macs:
 * no patterns, no Git forge entries, and none of the names Amika writes there
 * for its rigs. Never connects to anything.
 */
export declare function listSshHosts(): SshHost[]

/**
 * A destination as a machine added through it is saved: `host:2222` becomes
 * `ssh://host:2222`, everything else is left as typed. What a person typed is
 * matched against `RemoteMachine.target` through this.
 */
/** Whether `name` can be what this Mac calls a machine (lowercase, up to 32 characters, not `local`). */
export declare function isMachineName(name: string): boolean

export declare function savedTargetFor(target: string): string

export type AddRemoteMachineFailureKind =
  | 'invalid_target'
  | 'invalid_name'
  | 'name_taken'
  | 'already_added'
  | 'is_this_machine'
  | 'not_found'
  | 'radius_missing'
  | 'incompatible'
  | 'needs_login'
  | 'host_key_unknown'
  | 'host_key_changed'
  | 'identity_changed'
  | 'unreachable'
  | 'unsupported_platform'
  | 'install_failed'
  | 'needs_terminal'
  | 'failed'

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
export declare function addRemoteMachine(options: {
  target: string
  /** Install Radius there when it is missing or too old to pair with. */
  install?: boolean
  /** Add it without Radius there (for agent sessions that move to it); `install` wins. */
  withoutRadius?: boolean
  /** The name to add it under; by default one made from the target. */
  name?: string
  onProgress?: (message: string) => void
}): Promise<AddRemoteMachineResult>
