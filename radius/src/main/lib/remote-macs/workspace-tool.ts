import { CLOUD_MAC_AUTO_NAME, NEW_CLOUD_MAC_NAME, isCloudVmTarget, type RemoteHost } from './host.ts'

/** The tool an agent moves its own session between Macs with, whatever harness offers it. */
export const SWITCH_WORKSPACE_TOOL = 'switch_workspace'
/** The in-process MCP server Claude Code gets the tool from; the model sees `mcp__radius_workspace__switch_workspace`. */
export const CLAUDE_CODE_WORKSPACE_MCP_SERVER = 'radius_workspace'
export const CLAUDE_CODE_SWITCH_WORKSPACE_TOOL_NAME = `mcp__${CLAUDE_CODE_WORKSPACE_MCP_SERVER}__${SWITCH_WORKSPACE_TOOL}`

/** The name for the Mac Radius runs on, as the model writes it. */
export const LOCAL_MACHINE_NAME = 'local'

/** Where a session runs now, for the tool's description: null is the Mac Radius runs on; undefined leaves it unsaid. */
export interface WorkspaceLocation {
  host: string
  cwd: string
}

export interface SwitchWorkspaceDescriptionOptions {
  /** True when Radius Cloud Macs are enabled and can be spun up on demand. */
  cloudMacsEnabled?: boolean
  /** True when the harness supports re-rooting `"local"` sessions to another local folder. */
  localPathSupported?: boolean
}

/** What the model is told the tool does, which Macs there are, and where the session is now. */
export function switchWorkspaceDescription(
  hosts: readonly RemoteHost[],
  current?: WorkspaceLocation | null,
  options?: SwitchWorkspaceDescriptionOptions,
): string {
  const describe = (host: RemoteHost): string => {
    const isCloud = Boolean(host.cloudVmId || isCloudVmTarget(host.target))
    const facts = [
      isCloud ? 'Radius Cloud Mac' : null,
      host.cloudVmState && host.cloudVmState !== 'running'
        ? (host.cloudVmState === 'stopped' ? 'stopped, wakes on move' : host.cloudVmState)
        : null,
      host.user ? `account ${host.user}` : null,
      host.hostname && host.hostname !== host.name ? `at ${host.hostname}` : null,
    ].filter(Boolean)
    return facts.length > 0 ? `"${host.name}" (${facts.join(', ')})` : `"${host.name}"`
  }
  const added = hosts.filter((host) => !host.fromSshConfig)
  const fromSshConfig = hosts.filter((host) => host.fromSshConfig)
  const hasCloudMac = added.some((host) => Boolean(host.cloudVmId || isCloudVmTarget(host.target)))
  const machines = [
    `"${LOCAL_MACHINE_NAME}" (the Mac Radius runs on)`,
    ...added.map(describe),
    ...(options?.cloudMacsEnabled && !hasCloudMac
      ? [`"${CLOUD_MAC_AUTO_NAME}" (Radius Cloud Mac, spins up a new managed Cloud Mac on demand)`]
      : []),
  ]
  const localMoveLead = options?.localPathSupported
    ? 'Move this session to another folder on this Mac, to a Radius Cloud Mac, to another of the user\'s Macs, or back to the Mac Radius runs on.'
    : 'Move this session to a Radius Cloud Mac, to another of the user\'s Macs, or back to the Mac Radius runs on.'
  return [
    localMoveLead,
    'After the move your file and shell tools run on that Mac, in that folder; browser tools keep using the browser on the Mac Radius runs on.',
    ...(options?.localPathSupported
      ? ['To switch into a different local repository or worktree on this Mac, call this tool with machine "local" and the folder path.']
      : []),
    'Use a Radius Cloud Mac when the person asks for a cloud Mac, Mac VM, cloud VM, or remote sandbox; use a personal SSH Mac when they name one of their own machines or work that lives there. Files are not copied between Macs: the folder must already exist there.',
    'Each Mac has its own account and folders, so a path from one Mac is usually wrong on another.',
    'When the person names no folder, leave `path` out: the session starts in that Mac\'s home folder, and you can look for the project from there.',
    `Machines: ${machines.join(', ')}.`,
    ...(options?.cloudMacsEnabled && hasCloudMac
      ? [`Pass "${CLOUD_MAC_AUTO_NAME}" to reuse or wake an existing Radius Cloud Mac, or "${NEW_CLOUD_MAC_NAME}" to spin up a fresh Radius Cloud Mac on demand.`]
      : []),
    ...(options?.cloudMacsEnabled
      ? ['Always choose a Radius Cloud Mac (never a personal SSH config host) when the person asks for a cloud Mac or cloud VM.']
      : []),
    ...(fromSshConfig.length > 0
      ? [`Also in the person's ssh config, not added yet (personal SSH hosts, not Radius Cloud Macs — the first move adds one; it needs ssh key login, nothing installed there): ${fromSshConfig.map(describe).join(', ')}. Several aliases can reach the same Mac; prefer an added one.`]
      : []),
    // Left out where the description cannot follow the session (a harness that fixes a thread's tools when it is made).
    ...(current === undefined ? [] : [`This session is now on: ${current ? `${current.host}, in ${current.cwd}` : LOCAL_MACHINE_NAME}.`]),
    'After the tool reports that the move is scheduled, end your reply without calling more tools: the session restarts there with the whole conversation and continues by itself.',
  ].join(' ')
}

/**
 * What every Radius agent session is told about other Macs, in its system
 * prompt beside the browser guidance. It names no Macs (the prompt is fixed
 * for the life of a session; the tool's own description lists them), so it is
 * the same text whether or not the setting is on. `toolName` is the tool as
 * that harness exposes it.
 */
export function otherMacsInstruction(toolName: string): string {
  return [
    `Radius can run this session on Radius Cloud Macs (Radius's managed, on-demand cloud macOS infrastructure) or on the user's other Macs (a Mac mini, a Mac Studio, or any Mac in their ssh config) with the ${toolName} tool.`,
    'Interpret requests like "move to a cloud Mac", "spin up a cloud VM", "run this in a Mac VM", "do this in the cloud", or "use a remote sandbox" as requests for Radius\'s built-in Cloud Mac infrastructure — call that tool directly with "Cloud Mac" (reuses/wakes an existing Cloud Mac or provisions a new one on demand) or "New Cloud Mac" (explicitly spins up a fresh one).',
    'Never refer to Radius Cloud Macs as "xnu" or "xnulinux" (always call them "Cloud Mac" or "Radius Cloud Mac"), and never confuse a user\'s personal ~/.ssh/config alias (such as "xnu") with a Radius Cloud Mac.',
    'Use a Radius Cloud Mac when the person wants a cloud Mac/VM, an isolated or disposable macOS environment, or background work that keeps running even if their laptop sleeps (Radius syncs project memory and transcripts across local and Cloud Macs, and streams the Cloud Mac desktop live in-chat). Use a personal SSH Mac only when the person names that machine ("my Studio", "the mini") or asks for files already on it.',
    'When the person asks for anything on a Cloud Mac or another Mac (open a project or a worktree there, run commands or tests there, read or change files there), call that tool first, before any other tool. Do not do the work on the other Mac yourself with ssh, scp, rsync or `radius --on`: after the move your file and shell tools run on that Mac directly, in the same conversation.',
    'When the Mac they name is not among the tool\'s machines, or a move fails because it is not set up, run `radius machine targets --json` (add `--check` to connect to added Macs): it lists every Cloud Mac, added Mac, ssh config host and Amika rig, whether each is ready, the `setup` commands you may run yourself (such as `radius machine add <ssh-host> --without-radius --json`), and a `person` command when only someone at a terminal can continue (a password or host key). Then call the tool again.',
    'The tool\'s description lists the available Macs. When the person asks for a cloud Mac/VM and a Radius Cloud Mac option is listed, call it immediately without asking them to choose from SSH hosts; if no Radius Cloud Mac option is listed in the tool, tell them Radius Cloud Macs are not enabled in this session rather than offering unrelated SSH config hosts. When they name a personal Mac loosely ("my Studio", "the mini"), pick the matching listed Mac and ask only when two could match.',
    `If the ${toolName} tool is not offered in this session, working on other Macs is turned off: say they can turn it on in Radius Settings, AI, Other Macs.`,
  ].join(' ')
}

export const SWITCH_WORKSPACE_MACHINE_DESCRIPTION =`One of the machine names, or "${LOCAL_MACHINE_NAME}".`
export function switchWorkspacePathDescription(localPathSupported = false): string {
  return localPathSupported
    ? `Folder on that machine: an absolute path, or "~/…" for a folder in its home. Leave out to start in the home folder (or return to the chat's current folder on "${LOCAL_MACHINE_NAME}"). Pass a local folder path with "${LOCAL_MACHINE_NAME}" to switch this session's working directory to another local repo or worktree.`
    : `Folder on that machine: an absolute path, or "~/…" for a folder in its home. Leave out to start in the home folder. Ignored for "${LOCAL_MACHINE_NAME}", which returns to the chat's own folder.`
}

export const SWITCH_WORKSPACE_PATH_DESCRIPTION = switchWorkspacePathDescription(false)

/** What the tool answers once a move has been checked and will happen when the reply ends. */
export function moveScheduledMessage(destination: string): string {
  return `The move to ${destination} is scheduled. End your reply now with one short sentence saying you are moving, and call no more tools first: they still run where you are until the reply ends. The session continues there by itself.`
}

export const OTHER_MACS_OFF_MESSAGE
  = 'Working on other Macs is turned off. Tell the person they can turn it on in Radius Settings, AI, Other Macs.'
