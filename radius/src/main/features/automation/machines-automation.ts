import type { RadiusAppMachineHost, RadiusAppMachines } from '@sandbox-technologies/radius-cli/protocol'

import { remoteClaudePreferences } from '@main/lib/remote-macs/preferences'
import { isCloudMacsAvailable, isCloudVmTarget, listRemoteHosts, type RemoteHost } from '@main/lib/remote-macs/host'

function hostKind(host: RemoteHost): RadiusAppMachineHost['kind'] {
  if (host.cloudVmId || isCloudVmTarget(host.target)) return 'cloud_mac'
  return host.fromSshConfig ? 'ssh_host' : 'machine'
}

/**
 * The Macs this app's switch_workspace tool offers right now, for
 * `radius app machines` and `radius machine targets`: the same list the tool's
 * description is built from, so an agent sees what it can pass as `machine`.
 */
export async function appMachines(
  deps: {
    listHosts?: () => RemoteHost[]
    cloudMacs?: () => boolean
    otherMacs?: () => Promise<boolean>
  } = {},
): Promise<RadiusAppMachines> {
  const hosts = (deps.listHosts ?? (() => listRemoteHosts(process.env, { sshConfig: true })))()
  const otherMacs = deps.otherMacs ? await deps.otherMacs() : (await remoteClaudePreferences()).otherMacs
  return {
    otherMacs,
    cloudMacs: (deps.cloudMacs ?? isCloudMacsAvailable)(),
    hosts: hosts.map((host) => ({
      name: host.name,
      kind: hostKind(host),
      target: host.target,
      ...(host.displayName && host.displayName !== host.name ? { displayName: host.displayName } : {}),
      ...(host.user ? { user: host.user } : {}),
      ...(host.hostname ? { hostname: host.hostname } : {}),
      ...(host.cloudVmState ? { cloudVmState: host.cloudVmState } : {}),
    })),
  }
}
