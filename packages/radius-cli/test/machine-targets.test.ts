import assert from 'node:assert/strict'
import test from 'node:test'

import { amikaRigName, buildMoveTargets, formatMoveTargets } from '../src/machine-targets.js'
import { defaultMachineName, shellQuote, type MachineRecord, type MachineStatus } from '../src/machines.js'
import type { SshConfigHost } from '../src/ssh-config.js'

function record(overrides: Partial<MachineRecord>): MachineRecord {
  return {
    addedAt: '2026-12-01T00:00:00.000Z',
    appVersion: '0.1.105',
    arch: 'arm64',
    cliVersion: '0.1.63',
    hostname: 'studio.local',
    lastSeenAt: '2026-12-01T00:00:00.000Z',
    machineId: 'm-1',
    name: 'studio',
    osVersion: '26.1',
    target: 'studio',
    user: 'me',
    ...overrides,
  }
}

function sshHost(alias: string, overrides: Partial<SshConfigHost> = {}): SshConfigHost {
  return { alias, aliases: [], gitOnly: false, hostname: `${alias}.lan`, port: null, user: 'me', ...overrides }
}

const byMachine = (report: ReturnType<typeof buildMoveTargets>, machine: string) =>
  report.targets.find((target) => target.machine === machine)

test('lists this Mac, Cloud Macs, added Macs, ssh hosts and Amika rigs with what each needs', () => {
  const report = buildMoveTargets({
    app: {
      cloudMacs: true,
      otherMacs: true,
      hosts: [
        { name: 'Cloud Mac 1', kind: 'cloud_mac', target: 'cloud:vm_0123456789abcdef01234567', cloudVmState: 'stopped' },
        { name: 'studio', kind: 'machine', target: 'studio' },
        { name: 'mini', kind: 'ssh_host', target: 'mini' },
        { name: 'lab', kind: 'machine', target: 'me@lab.example.com' },
        // RADIUS_CLAUDE_REMOTE_HOSTS=local=…: the tool reads "local" as this Mac, so list it by target.
        { name: 'local', kind: 'machine', target: 'me@elsewhere.lan' },
      ],
    },
    machines: [
      record({}),
      record({ name: 'barn', target: 'amika:barn', machineId: 'm-2', hostname: 'barn.local' }),
      // A saved Mac already called what the next rig would be.
      record({ name: 'attic', target: 'attic.lan', machineId: 'm-3', hostname: 'attic.local' }),
    ],
    sshHosts: [sshHost('studio'), sshHost('mini'), sshHost('cloud'), sshHost('github.com', { gitOnly: true }), sshHost('box', { hostname: null })],
    amika: {
      available: true,
      rigs: [
        { name: 'barn', target: 'amika:barn', host: 'barn', id: 'r1', runtime: 'bare_metal', state: 'running' },
        { name: 'attic', target: 'amika:attic', host: 'attic', id: 'r2', runtime: 'bare_metal', state: 'running' },
        { name: 'shed', target: 'amika:shed', host: 'shed', id: 'r3', runtime: 'bare_metal', state: 'stopped' },
        { name: 'this-mac', target: 'amika:this-mac', host: 'this-mac', id: 'r4', runtime: 'bare_metal', state: 'running' },
      ],
    },
    quote: shellQuote,
    nameFor: defaultMachineName,
    thisMacRig: amikaRigName('This-Mac.local'),
  })

  assert.deepEqual(report.app, { reachable: true, cloudMacs: true, otherMacs: true })
  // This Mac's own rig is not somewhere to move to.
  assert.equal(report.targets.some((target) => target.target === 'amika:this-mac'), false)
  assert.equal(byMachine(report, 'local')?.move, 'ready')

  const cloud = byMachine(report, 'Cloud Mac 1')
  assert.equal(cloud?.kind, 'cloud_mac')
  assert.match(cloud?.note ?? '', /wakes on the move/u)
  assert.equal(byMachine(report, 'Cloud Mac')?.move, 'ready')
  assert.equal(byMachine(report, 'New Cloud Mac')?.move, 'ready')

  // Added Macs are not connected to without --check.
  const studio = byMachine(report, 'studio')
  assert.equal(studio?.kind, 'machine')
  assert.equal(studio?.move, 'unchecked')
  assert.deepEqual(studio?.installRadius, ['radius --on studio app status --launch --json'])
  // ...and never listed a second time as an ssh host.
  assert.equal(report.targets.filter((target) => target.machine === 'studio').length, 1)

  const barn = byMachine(report, 'barn')
  assert.equal(barn?.via, 'amika')
  assert.equal(barn?.state, 'running')

  // The rig is saved, and moved to, under a free name: never the other Mac called attic.
  const attic = report.targets.find((target) => target.target === 'amika:attic')
  assert.equal(attic?.kind, 'amika_rig')
  assert.equal(attic?.machine, 'attic-2')
  assert.equal(attic?.move, 'setup')
  assert.deepEqual(attic?.setup, ['radius machine add amika:attic --name attic-2 --without-radius --json'])
  assert.deepEqual(attic?.installRadius, [
    'radius machine add amika:attic --name attic-2 --install --json',
    'radius --on attic-2 app status --launch --json',
  ])
  assert.equal(report.targets.find((target) => target.target === 'amika:shed')?.move, 'unavailable')

  // Hosts the app knows only from RADIUS_CLAUDE_REMOTE_HOSTS are still listed.
  const lab = byMachine(report, 'lab')
  assert.equal(lab?.kind, 'machine')
  assert.equal(lab?.added, false)
  assert.equal(lab?.move, 'ready')
  assert.equal(report.targets.filter((target) => target.machine === 'local').length, 1)
  assert.equal(byMachine(report, 'me@elsewhere.lan')?.kind, 'machine')
  // An ssh alias the tool would read as a Cloud Mac is added under another name first.
  const cloudAlias = report.targets.find((target) => target.kind === 'ssh_host' && target.target === 'cloud')
  assert.equal(cloudAlias?.machine, 'cloud-2')
  assert.equal(cloudAlias?.move, 'setup')
  assert.deepEqual(cloudAlias?.setup, ['radius machine add cloud --name cloud-2 --without-radius --json'])

  // The app offers mini to switch_workspace: the first move adds it.
  const mini = byMachine(report, 'mini')
  assert.equal(mini?.kind, 'ssh_host')
  assert.equal(mini?.move, 'ready')
  assert.deepEqual(mini?.setup, [])
  assert.deepEqual(mini?.installRadius, ['radius machine add mini --name mini --install --json', 'radius --on mini app status --launch --json'])
  // Not offered by the app (e.g. a name it cannot use): add it first.
  assert.deepEqual(byMachine(report, 'box')?.setup, ['radius machine add box --name box --without-radius --json'])
  assert.equal(byMachine(report, 'github.com'), undefined)

  const text = formatMoveTargets(report)
  assert.match(text, /switch_workspace/u)
  assert.match(text, /setup: {3}radius machine add amika:attic --name attic-2 --without-radius --json/u)
})

test('turns radius machine ls states into move readiness and setup steps', () => {
  const status = (state: MachineStatus['state'], reason: string | null = null, extra: Partial<MachineRecord> = {}): MachineStatus => ({
    ...record({ name: state.replace(/_/gu, '-'), target: `${state}.lan`, ...extra }),
    consoleSession: true,
    reason,
    state,
  })
  const report = buildMoveTargets({
    app: { error: 'RADIUS_NOT_RUNNING: Radius is not running' },
    machines: [
      status('connected'),
      status('radius_missing', 'Radius is not installed there'),
      status('needs_login', 'ssh wants a password'),
      status('needs_login', 'Amika sign-in lapsed', { name: 'rig-login', target: 'amika:rig-login' }),
      status('needs_update', 'Radius there is too old'),
      status('host_key_changed', 'The host key changed', { target: 'me@keyed.lan:2222' }),
      status('identity_changed', 'A different Mac answers at that address'),
      status('unreachable', 'Connection timed out'),
    ],
    sshHosts: [],
    amika: { available: false, reason: 'You are not signed in to Amika.', command: 'amika auth login' },
    quote: shellQuote,
    nameFor: defaultMachineName,
  })

  assert.deepEqual(report.app, { reachable: false, reason: 'RADIUS_NOT_RUNNING: Radius is not running' })
  assert.deepEqual(report.amika, { available: false, reason: 'You are not signed in to Amika.', command: 'amika auth login' })
  assert.equal(byMachine(report, 'Cloud Mac')?.move, 'unchecked')

  assert.equal(byMachine(report, 'connected')?.move, 'ready')
  assert.equal(byMachine(report, 'connected')?.radiusApp, 'running')

  const missing = byMachine(report, 'radius-missing')
  assert.equal(missing?.move, 'ready', 'a session moves without Radius there')
  assert.deepEqual(missing?.installRadius, [
    'radius machine add radius_missing.lan --name radius-missing --install --json',
    'radius --on radius-missing app status --launch --json',
  ])

  assert.equal(byMachine(report, 'needs-login')?.move, 'needs_person')
  assert.equal(byMachine(report, 'needs-login')?.person, 'radius machine login needs-login')
  assert.equal(byMachine(report, 'rig-login')?.person, 'amika auth login')
  assert.deepEqual(byMachine(report, 'needs-update')?.installRadius, [
    'radius machine update needs-update --json',
    'radius --on needs-update app status --launch --json',
  ])
  assert.equal(byMachine(report, 'host-key-changed')?.person, "ssh-keygen -R '[keyed.lan]:2222' && radius machine login host-key-changed")
  assert.equal(byMachine(report, 'identity-changed')?.move, 'needs_person')
  assert.equal(byMachine(report, 'unreachable')?.move, 'unavailable')

  assert.match(formatMoveTargets(report), /Run: amika auth login/u)
})

test('says Cloud Macs are off when the app reports them disabled', () => {
  const report = buildMoveTargets({
    app: { cloudMacs: false, otherMacs: false, hosts: [] },
    machines: [],
    sshHosts: [],
    amika: null,
    quote: shellQuote,
    nameFor: defaultMachineName,
  })
  assert.equal(byMachine(report, 'Cloud Mac')?.move, 'unavailable')
  assert.equal(byMachine(report, 'New Cloud Mac'), undefined)
  assert.equal(report.amika, null)
  assert.match(formatMoveTargets(report), /switch_workspace is off/u)
})
