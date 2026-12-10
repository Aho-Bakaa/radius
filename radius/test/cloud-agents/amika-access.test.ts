import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createCloudAgentsClient, CloudAgentsClientError } from '@main/lib/cloud-agents/client.ts'
import type { PopKeyStorage } from '@main/lib/cloud-agents/device-pop.ts'
import { AMIKA_TOKEN_RENEW_BEFORE_MS, createAmikaAccess, type AmikaAccessDeps } from '@main/lib/remote-macs/amika-access.ts'

function memoryStorage(): PopKeyStorage {
  const map = new Map<string, string>()
  return {
    read: async (s) => map.get(s) ?? null,
    write: async (s, v) => { map.set(s, v) },
    delete: async (s) => { map.delete(s) },
  }
}

const NOW = 1_800_000_000_000

/** A token store in memory, plus a mint that the test scripts. */
function rig(options: { wanted?: boolean; saved?: { expiresAt: number; token: string } | null; mint?: AmikaAccessDeps['mint'] } = {}) {
  let saved = options.saved ?? null
  let mints = 0
  const errors: unknown[] = []
  const access = createAmikaAccess({
    mint: async (signal) => {
      mints += 1
      if (options.mint) return await options.mint(signal)
      return { expiresAt: NOW + 60 * 60_000, token: `amk_pt_v1_minted_${mints}` }
    },
    wanted: () => options.wanted ?? true,
    expiry: () => saved?.expiresAt ?? null,
    save: (token) => { saved = token },
    clear: () => { saved = null },
    now: () => NOW,
    onError: (error) => errors.push(error),
  })
  return { access, errors, mints: () => mints, saved: () => saved }
}

describe('Amika access for the person signed in to Radius', () => {
  it('asks for nothing on a Mac that reaches nothing through Amika', async () => {
    const r = rig({ wanted: false })
    assert.equal(await r.access.refresh(), 'idle')
    assert.equal(r.mints(), 0)
    assert.equal(r.saved(), null)
  })

  it('gets a token the first time, leaves a good one alone, and renews one that is running low', async () => {
    const first = rig()
    assert.equal(await first.access.refresh(), 'renewed')
    assert.deepEqual(first.saved(), { expiresAt: NOW + 60 * 60_000, token: 'amk_pt_v1_minted_1' })
    assert.equal(await first.access.refresh(), 'fresh')
    assert.equal(first.mints(), 1)

    const low = rig({ saved: { expiresAt: NOW + AMIKA_TOKEN_RENEW_BEFORE_MS - 1, token: 'amk_pt_v1_old' } })
    assert.equal(await low.access.refresh(), 'renewed')
    assert.equal(low.saved()?.token, 'amk_pt_v1_minted_1')

    // A Mac whose last Amika machine was removed keeps its saved token going.
    const kept = rig({ wanted: false, saved: { expiresAt: NOW + 1_000, token: 'amk_pt_v1_old' } })
    assert.equal(await kept.access.refresh(), 'renewed')
  })

  it('shares one request between callers that ask at the same moment', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const r = rig({ mint: async () => { await gate; return { expiresAt: NOW + 60 * 60_000, token: 'amk_pt_v1_once' } } })
    const both = Promise.all([r.access.refresh(), r.access.refresh()])
    release()
    assert.deepEqual(await both, ['renewed', 'renewed'])
    assert.equal(r.mints(), 1)
  })

  it('removes the token when nobody is signed in, and keeps a good one through other failures', async () => {
    const saved = { expiresAt: NOW + 5 * 60_000, token: 'amk_pt_v1_still_good' }

    for (const code of ['workos_token_missing', 'unauthorized', 'session_revoked']) {
      const out = rig({ saved, mint: async () => { throw new CloudAgentsClientError(401, code) } })
      assert.equal(await out.access.refresh(), 'signed_out')
      assert.equal(out.saved(), null)
    }

    for (const [status, code] of [[403, 'cloud_agents_not_enabled'], [503, 'amika_not_configured']] as const) {
      const off = rig({ saved, mint: async () => { throw new CloudAgentsClientError(status, code) } })
      assert.equal(await off.access.refresh(), 'unavailable')
      assert.deepEqual(off.saved(), saved)
      assert.equal(off.errors.length, 0)
    }

    const down = rig({ saved, mint: async () => { throw new Error('network down') } })
    assert.equal(await down.access.refresh(), 'failed')
    assert.deepEqual(down.saved(), saved)
  })
})

describe('Cloud Agents client: mintAmikaPrincipalToken', () => {
  it('asks with the Radius sign-in alone, with no device key, and returns the token', async () => {
    const requests: Array<{ body: string; headers: Record<string, string>; url: string }> = []
    const client = createCloudAgentsClient({
      baseUrl: 'https://cloud-agents.radiusbrowser.com',
      getWorkOSAccessToken: async () => 'workos_radius_jwt',
      deviceKeyStorage: memoryStorage(),
      fetchImpl: async (url, init) => {
        const request = { body: String(init?.body), headers: (init?.headers ?? {}) as Record<string, string>, url: String(url) }
        requests.push(request)
        if (request.url.endsWith('/v1/control')) {
          return new Response(JSON.stringify({ version: 1, devices: [], machines: [], credentials: [], vms: [], audit: [] }), { status: 200 })
        }
        return new Response(JSON.stringify({ version: 1, token: 'amk_pt_v1_from_server', tokenId: 'pt_1', expiresAt: NOW }), { status: 200 })
      },
    })
    const minted = await client.mintAmikaPrincipalToken()
    assert.deepEqual(minted, { version: 1, token: 'amk_pt_v1_from_server', tokenId: 'pt_1', expiresAt: NOW })

    // No device key is registered or used: a second Mac works from the sign-in alone.
    assert.equal(requests.length, 1)
    const mint = requests[0]
    assert.equal(mint.url, 'https://cloud-agents.radiusbrowser.com/v1/amika/principal-tokens')
    assert.equal(mint.body, '{"version":1}')
    assert.equal(mint.headers.authorization, 'Bearer workos_radius_jwt')
    assert.equal(mint.headers['x-radius-device-id'], undefined)
    assert.equal(mint.headers['x-radius-pop'], undefined)
  })

  it('reports the server\'s refusal and rejects an answer with no token', async () => {
    const answer = (status: number, body: unknown) => createCloudAgentsClient({
      baseUrl: 'https://cloud-agents.radiusbrowser.com',
      getWorkOSAccessToken: async () => 'workos_radius_jwt',
      deviceKeyStorage: memoryStorage(),
      fetchImpl: async (url) => String(url).endsWith('/v1/control')
        ? new Response(JSON.stringify({ version: 1, devices: [], machines: [], credentials: [], vms: [], audit: [] }), { status: 200 })
        : new Response(JSON.stringify(body), { status }),
    })
    await assert.rejects(answer(503, { error: 'amika_not_configured' }).mintAmikaPrincipalToken(), { status: 503, code: 'amika_not_configured' })
    await assert.rejects(answer(200, { version: 1 }).mintAmikaPrincipalToken(), { status: 502, code: 'amika_token_invalid' })

    const signedOut = createCloudAgentsClient({
      baseUrl: 'https://cloud-agents.radiusbrowser.com',
      getWorkOSAccessToken: async () => null,
      deviceKeyStorage: memoryStorage(),
      fetchImpl: async () => { throw new Error('must not be called') },
    })
    await assert.rejects(signedOut.mintAmikaPrincipalToken(), { status: 401, code: 'workos_token_missing' })
  })
})
