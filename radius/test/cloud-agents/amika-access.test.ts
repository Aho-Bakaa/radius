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
function rig(options: { wanted?: boolean; saved?: { expiresAt: number; owner?: string; token: string } | null; mint?: AmikaAccessDeps['mint']; account?: string | null } = {}) {
  let saved: { expiresAt: number; owner?: string; token: string } | null = options.saved ? { owner: 'acct_a', ...options.saved } : null
  let account: string | null = options.account === undefined ? 'acct_a' : options.account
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
    account: async () => account,
    owner: () => saved?.owner ?? null,
    save: (token) => { saved = token },
    clear: () => { saved = null },
    now: () => NOW,
    onError: (error) => errors.push(error),
  })
  return { access, errors, mints: () => mints, saved: () => saved, signIn: (next: string | null) => { account = next } }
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
    assert.deepEqual(first.saved(), { expiresAt: NOW + 60 * 60_000, owner: 'acct_a', token: 'amk_pt_v1_minted_1' })
    assert.equal(await first.access.refresh(), 'fresh')
    assert.equal(first.mints(), 1)

    const low = rig({ saved: { expiresAt: NOW + AMIKA_TOKEN_RENEW_BEFORE_MS - 1, token: 'amk_pt_v1_old' } })
    assert.equal(await low.access.refresh(), 'renewed')
    assert.equal(low.saved()?.token, 'amk_pt_v1_minted_1')

    // A Mac whose last Amika machine was removed keeps its saved token going.
    const kept = rig({ wanted: false, saved: { expiresAt: NOW + 1_000, token: 'amk_pt_v1_old' } })
    assert.equal(await kept.access.refresh(), 'renewed')
  })

  it('never lets one account use the token another left behind', async () => {
    const good = { expiresAt: NOW + 50 * 60_000, token: 'amk_pt_v1_account_a' }

    // Signed out: the token goes, and nothing is asked for.
    const out = rig({ saved: good })
    out.signIn(null)
    assert.equal(await out.access.accountChanged(), 'signed_out')
    assert.equal(out.saved(), null)
    assert.equal(out.mints(), 0)

    // Another account signs in: a good token is still replaced with theirs.
    const switched = rig({ saved: good })
    switched.signIn('acct_b')
    assert.equal(await switched.access.accountChanged(), 'renewed')
    assert.deepEqual(switched.saved(), { expiresAt: NOW + 60 * 60_000, owner: 'acct_b', token: 'amk_pt_v1_minted_1' })

    // The same holds on the next ordinary check, without a change notice.
    const unnoticed = rig({ saved: good })
    unnoticed.signIn('acct_b')
    assert.equal(await unnoticed.access.refresh(), 'renewed')
    assert.equal(unnoticed.saved()?.owner, 'acct_b')

    // A token saved before tokens were labelled belongs to nobody known.
    const unlabelled = rig({ saved: { ...good, owner: undefined } })
    assert.equal(await unlabelled.access.refresh(), 'renewed')
    assert.equal(unlabelled.saved()?.token, 'amk_pt_v1_minted_1')
  })

  it('drops a token that arrives after the account changed', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    const r = rig({
      mint: async () => {
        calls += 1
        if (calls === 1) { await gate; return { expiresAt: NOW + 60 * 60_000, token: 'amk_pt_v1_for_account_a' } }
        return { expiresAt: NOW + 60 * 60_000, token: 'amk_pt_v1_for_account_b' }
      },
    })
    const slow = r.access.refresh()
    await new Promise((resolve) => setImmediate(resolve))
    r.signIn('acct_b')
    assert.equal(await r.access.accountChanged(), 'renewed')
    release()
    assert.equal(await slow, 'failed')
    assert.deepEqual(r.saved(), { expiresAt: NOW + 60 * 60_000, owner: 'acct_b', token: 'amk_pt_v1_for_account_b' })

    // A sign-out answer for the old account never erases the new account's token.
    let reject!: (error: unknown) => void
    const refused = new Promise<never>((_, no) => { reject = no })
    let tries = 0
    const swap = rig({
      mint: async () => {
        tries += 1
        if (tries === 1) return await refused
        return { expiresAt: NOW + 60 * 60_000, token: 'amk_pt_v1_new_account' }
      },
    })
    const old = swap.access.refresh()
    await new Promise((resolve) => setImmediate(resolve))
    swap.signIn('acct_b')
    assert.equal(await swap.access.accountChanged(), 'renewed')
    reject(new CloudAgentsClientError(401, 'session_revoked'))
    assert.equal(await old, 'failed')
    assert.equal(swap.saved()?.token, 'amk_pt_v1_new_account')

    // Signing out mid-request leaves nothing behind either.
    let free!: () => void
    const held = new Promise<void>((resolve) => { free = resolve })
    const leaving = rig({ mint: async () => { await held; return { expiresAt: NOW + 60 * 60_000, token: 'amk_pt_v1_late' } } })
    const pending = leaving.access.refresh()
    await new Promise((resolve) => setImmediate(resolve))
    leaving.signIn(null)
    assert.equal(await leaving.access.accountChanged(), 'signed_out')
    free()
    assert.equal(await pending, 'failed')
    assert.equal(leaving.saved(), null)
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
    const saved = { expiresAt: NOW + 5 * 60_000, owner: 'acct_a', token: 'amk_pt_v1_still_good' }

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
