/**
 * Puts the Amika tools that ship inside the app where they are run from.
 *
 * The app bundles Amika's CLI (reaches a person's other Macs), its host daemon
 * and amikad (make this Mac reachable). They are copied into Radius's own
 * tools folder rather than run from the app bundle, for two reasons: the
 * Radius CLI in a terminal looks for Amika's CLI there, and a running host
 * daemon must not be pulled out from under itself when the app updates.
 */
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface AmikaTools {
  /** Amika's CLI, where `amikaBinary()` in the Radius CLI finds it. */
  cli: string | null
  /** The amikad a bare-metal host runs. */
  amikad: string | null
  /** The host daemon's script: run with Node. */
  hostdEntry: string | null
  versions: { amikad: string; cli: string; hostd: string }
}

interface StagedManifest {
  amikad: string
  cli: string
  fingerprint: string
  hostd: string
  hostdEntry: string
}

const VERSION = /^\d+\.\d+\.\d+$/u
const MARKER = '.radius-installed'

function readStagedManifest(bundledRoot: string): StagedManifest | null {
  try {
    const parsed = JSON.parse(readFileSync(join(bundledRoot, 'manifest.json'), 'utf8')) as Partial<StagedManifest>
    const versions = [parsed.cli, parsed.amikad, parsed.hostd]
    if (!versions.every((value) => typeof value === 'string' && VERSION.test(value))) return null
    if (typeof parsed.fingerprint !== 'string' || typeof parsed.hostdEntry !== 'string' || parsed.hostdEntry.includes('/')) return null
    return parsed as StagedManifest
  } catch {
    return null
  }
}

/** Copies to a sibling first, so nothing ever runs a half-written file. */
function installFile(source: string, target: string): string | null {
  if (!existsSync(source)) return null
  try {
    if (statSync(target).size === statSync(source).size) return target
  } catch {
    // Not there yet.
  }
  mkdirSync(dirname(target), { mode: 0o700, recursive: true })
  const temporary = `${target}.${process.pid}.tmp`
  cpSync(source, temporary)
  chmodSync(temporary, 0o755)
  renameSync(temporary, target)
  return target
}

function installTree(source: string, target: string, fingerprint: string): boolean {
  if (!existsSync(source)) return false
  try {
    if (readFileSync(join(target, MARKER), 'utf8').trim() === fingerprint) return true
  } catch {
    // Not there yet, or left half-copied: replace it.
  }
  mkdirSync(dirname(target), { mode: 0o700, recursive: true })
  const temporary = `${target}.${process.pid}.tmp`
  rmSync(temporary, { force: true, recursive: true })
  cpSync(source, temporary, { recursive: true })
  writeFileSync(join(temporary, MARKER), `${fingerprint}\n`)
  rmSync(target, { force: true, recursive: true })
  renameSync(temporary, target)
  return true
}

/**
 * Installs the bundled tools for this Mac under `<radiusHome>/tools`, once per
 * version. Returns null when the app carries none (a development run that
 * never staged them): Radius then uses whatever Amika CLI is on PATH, as before.
 */
export function installBundledAmikaTools(options: {
  bundledRoot: string
  radiusHome: string
  platform?: string
}): AmikaTools | null {
  const manifest = readStagedManifest(options.bundledRoot)
  if (!manifest) return null
  const platform = options.platform ?? `${process.platform}-${process.arch}`
  const tools = join(options.radiusHome, 'tools')
  const cli = installFile(
    join(options.bundledRoot, 'cli', platform, 'amika'),
    join(tools, 'amika', manifest.cli, platform, 'amika'),
  )
  const amikad = installFile(
    join(options.bundledRoot, 'amikad', platform, 'amikad'),
    join(tools, 'amikad', manifest.amikad, platform, 'amikad'),
  )
  const hostdHome = join(tools, 'amika-hostd', manifest.hostd)
  const hostd = installTree(join(options.bundledRoot, 'hostd'), hostdHome, manifest.fingerprint)
  return {
    cli,
    amikad,
    hostdEntry: hostd ? join(hostdHome, manifest.hostdEntry) : null,
    versions: { amikad: manifest.amikad, cli: manifest.cli, hostd: manifest.hostd },
  }
}
