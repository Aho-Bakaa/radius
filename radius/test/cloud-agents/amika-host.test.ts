import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { amikaHostEnvironment, amikaHostKeysChanged, amikaHostname, amikaHostOwner, ensureAmikaHost, setAmikaHostOwner, stopAmikaHost, type AmikaHostDeps } from '@main/lib/remote-macs/amika-host.ts'

const TOKEN = 'amk_pt_v1_test_token_0123456789abcdef'

function rig(options: { running?: boolean; hosts?: unknown[]; rigs?: unknown[]; setupCode?: number; upCode?: number; keys?: unknown[] } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'radius-amika-host-'))
  const home = path.join(root, 'host')
  const amikad = path.join(root, 'amikad')
  writeFileSync(amikad, '#!/bin/sh\n')
  const commands: { args: string[]; env: Record<string, string>; stdin?: string }[] = []
  const requests: { method: string; path: string; body?: unknown; auth: string | null }[] = []
  const logs: string[] = []
  let running = options.running ?? false
  let keys: unknown[] = options.keys ?? []
  const deps: AmikaHostDeps = {
    platform: 'darwin',
    token: () => TOKEN,
    home,
    hostname: 'studio',
    amikad: { path: amikad, version: '0.5.0' },
    apiBaseUrl: 'https://amika.test/api',
    log: (message) => logs.push(message),
    wait: async () => {},
    run: async (args, opts) => {
      commands.push({ args, ...opts })
      if (args[0] === 'status') return { code: running ? 0 : 3, output: '' }
      if (args[0] === 'setup') {
        if ((options.setupCode ?? 0) === 0) {
          mkdirSync(path.join(home, 'config', 'amika-hostd'), { recursive: true })
          writeFileSync(path.join(home, 'config', 'amika-hostd', 'config.toml'), 'hostname = "studio"\n')
        }
        return { code: options.setupCode ?? 0, output: `bad key ${TOKEN}` }
      }
      if (args[0] === 'up') {
        running = (options.upCode ?? 0) === 0
        return { code: options.upCode ?? 0, output: `up said ${TOKEN}` }
      }
      return { code: 1, output: '' }
    },
    fetch: (async (url: string, init: RequestInit) => {
      const request = {
        method: init.method ?? 'GET',
        path: new URL(url).pathname,
        auth: new Headers(init.headers).get('authorization'),
        ...(init.body ? { body: JSON.parse(String(init.body)) } : {}),
      }
      requests.push(request)
      const body = request.path.endsWith('/hosts') ? options.hosts ?? [{ id: 'host_1', hostname: 'studio' }]
        : request.path.endsWith('/ssh-public-keys') ? keys
        : request.method === 'POST' ? { id: 'rig_new' }
        : options.rigs ?? []
      return new Response(JSON.stringify(body), { status: request.method === 'POST' ? 202 : 200 })
    }) as typeof fetch,
  }
  return { commands, deps, home, logs, requests, root, setKeys: (next: unknown[]) => { keys = next } }
}

describe('making this Mac reachable through Amika', () => {
  it('sets the daemon up once, starts it as the signed-in person, and creates this Mac\'s rig', async () => {
    const t = rig()
    try {
      assert.equal(await ensureAmikaHost(t.deps), 'ready')
      assert.deepEqual(t.commands.map((command) => command.args[0]), ['status', 'setup', 'up'])
      const [, setup, up] = t.commands
      assert.deepEqual(setup.args, ['setup', '--non-interactive', '--hostname', 'studio', '--enable', 'bare_metal', '--disable', 'smol'])
      // The token is piped or passed in the environment: never an argument.
      assert.equal(setup.stdin, `${TOKEN}\n`)
      assert.equal(up.env.AMIKA_HOSTD_API_KEY, TOKEN)
      assert.ok(t.commands.every((command) => !command.args.join(' ').includes(TOKEN)))
      // Its files live under Radius's folder, with secrets in files rather than the keychain.
      assert.deepEqual(setup.env, amikaHostEnvironment(t.home))
      assert.equal(setup.env.AMIKA_HOSTD_SECRET_STORE, 'file')
      // The bundled amikad is where the daemon looks before downloading one.
      assert.ok(existsSync(path.join(t.home, 'data/amikad/0.5.0/amikad')))
      assert.deepEqual(t.requests.find((request) => request.method === 'POST'), {
        method: 'POST',
        path: '/api/rigs',
        auth: `Bearer ${TOKEN}`,
        body: { name: 'studio', host_id: 'host_1', runtime: 'bare_metal' },
      })
    } finally {
      rmSync(t.root, { force: true, recursive: true })
    }
  })

  it('leaves a Mac that is already reachable alone, and restarts its rig only when another Mac registers a key', async () => {
    const laptop = { id: 'k1', name: 'laptop', public_key: 'ssh-ed25519 AAAAlaptop laptop' }
    const t = rig({ running: true, rigs: [{ id: 'rig_1', name: 'studio', host_id: 'host_1' }], keys: [laptop] })
    try {
      const posts = () => t.requests.filter((request) => request.method === 'POST').map((request) => request.path)
      // First sight of an existing rig: it may predate the keys, so it is restarted once.
      assert.equal(await ensureAmikaHost(t.deps), 'ready')
      assert.deepEqual(posts(), ['/api/rigs/rig_1/stop', '/api/rigs/rig_1/start'])
      assert.deepEqual(t.commands.map((command) => command.args[0]), ['status'])

      // Nothing changed: nothing is touched, and a renamed comment is not a change.
      t.setKeys([{ ...laptop, public_key: 'ssh-ed25519 AAAAlaptop renamed' }])
      assert.equal(await ensureAmikaHost(t.deps), 'ready')
      assert.equal(posts().length, 2)

      // A second Mac registers its key: the rig restarts so it is accepted.
      t.setKeys([laptop, { id: 'k2', name: 'air', public_key: 'ssh-ed25519 AAAAair air' }])
      assert.equal(await ensureAmikaHost(t.deps), 'ready')
      assert.deepEqual(posts().slice(2), ['/api/rigs/rig_1/stop', '/api/rigs/rig_1/start'])
    } finally {
      rmSync(t.root, { force: true, recursive: true })
    }
  })

  it('tells cheaply whether another Mac registered a key the rig has not taken in', async () => {
    const laptop = { id: 'k1', name: 'laptop', public_key: 'ssh-ed25519 AAAAlaptop laptop' }
    const t = rig({ running: true, rigs: [{ id: 'rig_1', host_id: 'host_1' }], keys: [laptop] })
    try {
      // Not set up as a host yet: the full check does that, so there is nothing to compare.
      assert.equal(await amikaHostKeysChanged(t.deps, TOKEN), false)
      assert.equal(t.requests.length, 0)
      assert.equal(await ensureAmikaHost(t.deps), 'ready')
      t.requests.length = 0
      assert.equal(await amikaHostKeysChanged(t.deps, TOKEN), false)
      t.setKeys([laptop, { id: 'k2', name: 'air', public_key: 'ssh-ed25519 AAAAair air' }])
      assert.equal(await amikaHostKeysChanged(t.deps, TOKEN), true)
      // One read of the key list per check, as the signed-in person; never a stop or start.
      assert.deepEqual(t.requests.map((request) => `${request.method} ${request.path}`), [
        'GET /api/secrets/ssh-public-keys',
        'GET /api/secrets/ssh-public-keys',
      ])
      assert.ok(t.requests.every((request) => request.auth === `Bearer ${TOKEN}`))
    } finally {
      rmSync(t.root, { force: true, recursive: true })
    }
  })

  it('does nothing without a token, and reports a failed start without leaking the token', async () => {
    const signedOut = rig()
    const failing = rig({ upCode: 1 })
    try {
      assert.equal(await ensureAmikaHost({ ...signedOut.deps, token: () => null }), 'no_token')
      assert.equal(signedOut.commands.length, 0)
      assert.equal(existsSync(signedOut.home), false)

      assert.equal(await ensureAmikaHost(failing.deps), 'failed')
      assert.equal(failing.requests.length, 0)
      assert.equal(failing.logs.length, 1)
      assert.ok(!failing.logs[0].includes(TOKEN))
    } finally {
      rmSync(signedOut.root, { force: true, recursive: true })
      rmSync(failing.root, { force: true, recursive: true })
    }
  })

  it('does not host on anything but a Mac', async () => {
    const r = rig()
    try {
      assert.equal(await ensureAmikaHost({ ...r.deps, platform: 'linux' }), 'unsupported')
      assert.equal(r.commands.length, 0)
    } finally {
      rmSync(r.root, { force: true, recursive: true })
    }
  })

  it('stops hosting and forgets whose Mac it was, so the next account sets it up as theirs', async () => {
    const r = rig()
    try {
      assert.equal(await ensureAmikaHost(r.deps), 'ready')
      setAmikaHostOwner(r.home, 'acct_a')
      assert.equal(amikaHostOwner(r.home), 'acct_a')
      const before = r.commands.length

      await stopAmikaHost({ home: r.home, run: r.deps.run })
      assert.deepEqual(r.commands.slice(before).map((command) => command.args[0]), ['down'])
      assert.equal(existsSync(path.join(r.home, 'config')), false)
      assert.equal(existsSync(path.join(r.home, 'state')), false)
      assert.equal(amikaHostOwner(r.home), null)
      // The installed engine stays, so the next setup needs no download.
      assert.equal(existsSync(path.join(r.home, 'data', 'amikad')), true)
    } finally {
      rmSync(r.root, { force: true, recursive: true })
    }
  })

  it('names a Mac the way Amika accepts', () => {
    assert.equal(amikaHostname('Michael’s Mac Studio.local'), 'michael-s-mac-studio')
    assert.equal(amikaHostname('Studio-Mac-Mini'), 'studio-mac-mini')
    assert.equal(amikaHostname('💻'), 'mac')
  })
})
