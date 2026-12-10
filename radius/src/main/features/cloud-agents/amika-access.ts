import { app } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  amikaBinary,
  amikaTokenDirectory,
  clearRadiusAmikaToken,
  addRemoteMachine,
  listRemoteMachines,
  radiusAmikaToken,
  radiusAmikaTokenExpiry,
  saveRadiusAmikaToken,
} from '@sandbox-technologies/radius-cli/machines'

import { amikaControlPlaneUrl, createCloudAgentsClient } from '@main/lib/cloud-agents/client'
import { createAmikaAccess, type AmikaAccess } from '@main/lib/remote-macs/amika-access'
import { ensureAmikaClientKey } from '@main/lib/remote-macs/amika-client-key'
import { AMIKA_API_BASE_URL, amikaHostname, ensureAmikaHost } from '@main/lib/remote-macs/amika-host'
import { installBundledAmikaTools, type AmikaTools } from '@main/lib/remote-macs/amika-tools'
import { getWorkOSAuthAccessToken } from '@main/lib/workos-auth'

let access: AmikaAccess | null = null
let tools: AmikaTools | null = null
let upkeep: ReturnType<typeof setInterval> | null = null
let upkeepRunning = false
let keyRegistered = false

/** How often a host checks that it is still reachable and accepts the person's newest Mac. */
const AMIKA_UPKEEP_INTERVAL_MS = 5 * 60_000

/**
 * Whether this Mac lets the person's other Macs reach it. On for everyone
 * signed in to Radius; `RADIUS_AMIKA_HOST=0` keeps a Mac unreachable.
 */
function hostsThisMac(): boolean {
  return process.env.RADIUS_AMIKA_HOST !== '0'
}

function bundledAmikaRoot(): string {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  return app.isPackaged && resourcesPath ? join(resourcesPath, 'amika') : resolve(app.getAppPath(), 'resources', 'amika')
}

function heldToken(): string | null {
  const held = radiusAmikaToken()
  if (held.state !== 'ready') return null
  try {
    return readFileSync(held.path, 'utf8').trim() || null
  } catch {
    return null
  }
}

function runWithToken(program: string, args: string[], env: Record<string, string>, stdin?: string): Promise<{ code: number; output: string }> {
  return new Promise((done) => {
    const child = spawn(program, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
    let output = ''
    const collect = (chunk: Buffer) => { output = (output + chunk.toString('utf8')).slice(-8_192) }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    child.stdin.on('error', () => {})
    child.stdin.end(stdin ?? '')
    const timer = setTimeout(() => child.kill('SIGKILL'), 120_000)
    child.on('error', (error) => { clearTimeout(timer); done({ code: 127, output: error.message }) })
    child.on('close', (code) => { clearTimeout(timer); done({ code: code ?? 1, output }) })
  })
}

function computerName(): Promise<string> {
  return new Promise((done) => {
    execFile('/usr/sbin/scutil', ['--get', 'LocalHostName'], { timeout: 5_000 }, (error, stdout) => {
      done(!error && stdout.trim() ? stdout.trim() : hostname())
    })
  })
}

/**
 * Adds the person's other Macs here, so they show up without being added by
 * hand. A Mac that cannot be reached yet is tried again on the next check.
 */
async function addOtherMacs(token: string, thisMac: string, warn: (what: string) => void): Promise<void> {
  const response = await fetch(`${AMIKA_API_BASE_URL}/rigs`, {
    headers: { authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) return
  const listed = await response.json() as unknown
  const rigs = (Array.isArray(listed) ? listed : []) as Array<{ name?: unknown; provider?: unknown; status?: unknown }>
  const known = new Set(listRemoteMachines().map((machine) => machine.target))
  for (const rig of rigs) {
    // Only Macs: a rig on one of the person's own machines, running now.
    if (typeof rig.name !== 'string' || rig.provider !== 'amika-hostd' || rig.status !== 'running') continue
    const target = `amika:${rig.name}`
    if (rig.name === thisMac || known.has(target)) continue
    const added = await addRemoteMachine({ target })
    if (!added.ok) warn(`could not add ${rig.name} yet: ${added.message}`)
  }
}

/** After a token is in hand: register this Mac's key, and keep this Mac reachable if it hosts. */
async function keepAmikaWorking(): Promise<void> {
  if (upkeepRunning) return
  const token = heldToken()
  if (!token) return
  upkeepRunning = true
  try {
    const name = amikaHostname(await computerName())
    const warn = (what: string) => console.warn(`[amika-access] ${what}`)
    if (!keyRegistered) {
      keyRegistered = await ensureAmikaClientKey({
        name,
        amika: (args) => runWithToken(amikaBinary(), args, { AMIKA_API_KEY: token }),
      })
      if (!keyRegistered) warn('could not register this Mac\'s key with Amika')
    }
    if (hostsThisMac() && tools?.hostdEntry) {
      const hostdEntry = tools.hostdEntry
      const result = await ensureAmikaHost({
        token: () => token,
        home: join(amikaTokenDirectory(), 'host'),
        hostname: name,
        amikad: tools.amikad ? { path: tools.amikad, version: tools.versions.amikad } : null,
        fetch,
        log: (message) => warn(`host: ${message}`),
        // Amika's daemon is plain JavaScript: Radius runs it on its own Node, so none needs installing.
        run: (args, options) => runWithToken(process.execPath, [hostdEntry, ...args], { ...options.env, ELECTRON_RUN_AS_NODE: '1' }, options.stdin),
      })
      if (result === 'failed') warn('this Mac could not be made reachable')
    }
    await addOtherMacs(token, name, warn)
  } catch (error) {
    console.warn('[amika-access] upkeep failed:', error instanceof Error ? error.message : String(error))
  } finally {
    upkeepRunning = false
  }
}

/**
 * Starts keeping this Mac signed in to Amika as the person signed in to
 * Radius, when the control plane is configured. Runs in the background and
 * never opens a sign-in window: a Mac that is signed out simply has no token.
 */
export function startAmikaAccess(): void {
  if (access) return
  const baseUrl = amikaControlPlaneUrl()
  try {
    // Before anything needs them: the Radius CLI in a terminal uses this copy of Amika's CLI too.
    tools = installBundledAmikaTools({ bundledRoot: bundledAmikaRoot(), radiusHome: dirname(amikaTokenDirectory()) })
  } catch (error) {
    console.warn('[amika-access] could not install the bundled Amika tools:', error instanceof Error ? error.message : String(error))
  }
  if (!baseUrl) return
  const client = createCloudAgentsClient({ baseUrl, getWorkOSAccessToken: getWorkOSAuthAccessToken })
  access = createAmikaAccess({
    mint: (signal) => client.mintAmikaPrincipalToken(signal),
    // Everyone signed in gets one: it is what lets their Macs find and reach each other.
    wanted: () => true,
    expiry: radiusAmikaTokenExpiry,
    save: saveRadiusAmikaToken,
    clear: clearRadiusAmikaToken,
    onError: (error) => {
      console.warn('[amika-access] could not renew access to other Macs:', error instanceof Error ? error.message : String(error))
    },
  })
  access.start()
  const tick = () => { void access?.refresh().then(() => keepAmikaWorking()) }
  tick()
  upkeep = setInterval(tick, AMIKA_UPKEEP_INTERVAL_MS)
  upkeep.unref?.()
}

export function stopAmikaAccess(): void {
  if (upkeep) clearInterval(upkeep)
  upkeep = null
  access?.stop()
  access = null
}
