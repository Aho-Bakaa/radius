#!/usr/bin/env node

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSentryBuildEnvironment } from '../build/sentry-build-trust.mjs'

const require = createRequire(import.meta.url)
const scriptDir = path.dirname(fileURLToPath(import.meta.url))

const DEFAULT_ORG = 'inspector-yc-f25'
const DEFAULT_PROJECT = 'radius'
const DEFAULT_PRODUCT_NAME = 'Radius'
// Sentry processes a fresh Electron Framework dSYM in a few minutes; sentry-cli
// reports files still pending at the deadline as failures.
const DEFAULT_WAIT_FOR_SECONDS = '600'
// Re-running an upload skips files Sentry already has and re-polls pending ones.
const DEFAULT_UPLOAD_ATTEMPTS = 3
const DEFAULT_UPLOAD_RETRY_DELAY_MS = 30_000
const ELECTRON_FRAMEWORK_NAME = 'Electron Framework'
const ELECTRON_FRAMEWORK_DSYM = `${ELECTRON_FRAMEWORK_NAME}.dSYM`

function usage() {
  return [
    'Usage: node scripts/upload-sentry-debug-files.mjs <app-out-dir|Radius.app> [--arch <arch>] [--debug-files-dir <dir>] [--wait-for <seconds>] [--upload-attempts <count>] [--dry-run]',
    '',
    'Uploads native debug information files from the packaged Radius macOS app to Sentry.',
  ].join('\n')
}

function readOption(argv, name) {
  const index = argv.indexOf(name)
  if (index === -1) return undefined
  const value = argv[index + 1]
  if (!value || value.startsWith('--')) {
    throw new Error(`${name} requires a value.`)
  }
  argv.splice(index, 2)
  return value
}

function readFlag(argv, name) {
  const index = argv.indexOf(name)
  if (index === -1) return false
  argv.splice(index, 1)
  return true
}

function compact(value) {
  const trimmed = String(value ?? '').trim()
  return trimmed || undefined
}

function readPackageMetadata() {
  const packagePath = path.resolve(scriptDir, '..', 'package.json')
  try {
    return JSON.parse(readFileSync(packagePath, 'utf8'))
  } catch {
    return {}
  }
}

function productName() {
  const metadata = readPackageMetadata()
  return compact(metadata.productName) || compact(metadata.name) || DEFAULT_PRODUCT_NAME
}

function resolveAppBundle(inputPath) {
  const resolved = path.resolve(inputPath)
  if (resolved.endsWith('.app')) return resolved
  return path.join(resolved, `${productName()}.app`)
}

function isDebugCompanion(candidatePath) {
  return candidatePath.endsWith('.dSYM') ||
    candidatePath.endsWith('.sym') ||
    candidatePath.endsWith('.debug')
}

function collectDebugCompanions(outputDir, appBundle) {
  const appBundlePath = path.resolve(appBundle)
  const companions = []
  const pendingDirs = [outputDir]

  while (pendingDirs.length > 0) {
    const currentDir = pendingDirs.pop()
    let entries = []
    try {
      entries = readdirSync(currentDir, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      const entryPath = path.join(currentDir, entry.name)
      const resolvedEntryPath = path.resolve(entryPath)
      if (resolvedEntryPath === appBundlePath) continue

      if (isDebugCompanion(entryPath)) {
        companions.push(entryPath)
        continue
      }

      if (entry.isDirectory()) pendingDirs.push(entryPath)
    }
  }

  return companions.sort()
}

function collectUploadPaths(appBundle, { debugFilesDir, includeOutputCompanions }) {
  const outputDir = path.dirname(appBundle)
  return Array.from(new Set([
    appBundle,
    ...(includeOutputCompanions ? collectDebugCompanions(outputDir, appBundle) : []),
    ...(debugFilesDir ? collectDebugCompanions(debugFilesDir, appBundle) : []),
  ]))
}

function parsePositiveInteger(name, value) {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer (received ${value}).`)
  }
  return parsed
}

function sleepSync(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

function normalizeArch(value) {
  const arch = compact(value)?.toLowerCase()
  if (arch === 'arm64' || arch === 'arm64e' || arch === 'aarch64') return 'arm64'
  if (arch === 'x64' || arch === 'x86_64' || arch === 'amd64') return 'x64'
  throw new Error(`Unsupported native debug-file architecture: ${value ?? '(missing)'}.`)
}

function installedElectronVersion() {
  const override = compact(process.env.RADIUS_ELECTRON_VERSION)
  if (override) return override
  try {
    const packagePath = require.resolve('@sandbox-technologies/electron/package.json')
    return compact(JSON.parse(readFileSync(packagePath, 'utf8')).version)
  } catch {
    return undefined
  }
}

function packagedElectronFramework(appBundle) {
  const frameworkRoot = path.join(appBundle, 'Contents', 'Frameworks', `${ELECTRON_FRAMEWORK_NAME}.framework`)
  const candidates = [
    path.join(frameworkRoot, ELECTRON_FRAMEWORK_NAME),
    path.join(frameworkRoot, 'Versions', 'A', ELECTRON_FRAMEWORK_NAME),
    path.join(frameworkRoot, 'Versions', 'Current', ELECTRON_FRAMEWORK_NAME),
  ]
  return candidates.find((candidate) => existsSync(candidate))
}

function readDebugFileReceipt(debugFilesDir, arch) {
  const receiptPath = path.join(debugFilesDir, 'electron-debug-files.json')
  if (!existsSync(receiptPath)) {
    throw new Error(`Electron debug-file receipt not found: ${receiptPath}`)
  }

  let receipt
  try {
    receipt = JSON.parse(readFileSync(receiptPath, 'utf8'))
  } catch {
    throw new Error(`Electron debug-file receipt is invalid: ${receiptPath}`)
  }

  if (receipt.schemaVersion !== 1) {
    throw new Error(`Electron debug-file receipt has unsupported schema version ${receipt.schemaVersion}.`)
  }
  if (normalizeArch(receipt.arch) !== arch) {
    throw new Error(`Electron debug-file receipt architecture ${receipt.arch} does not match ${arch}.`)
  }
  const expectedVersion = installedElectronVersion()
  if (expectedVersion && compact(receipt.version) !== expectedVersion) {
    throw new Error(`Electron debug-file receipt version ${receipt.version} does not match installed Electron ${expectedVersion}.`)
  }
  const expectedArtifactName = `electron-v${receipt.version}-darwin-${arch}-dsym.tar.xz`
  if (compact(receipt.artifactName) !== expectedArtifactName) {
    throw new Error(`Electron debug-file receipt artifact ${receipt.artifactName} does not match ${expectedArtifactName}.`)
  }
  return receipt
}

function readMachOUuids(filePath) {
  const dwarfdump = compact(process.env.DWARFDUMP_BIN) || 'dwarfdump'
  const result = spawnSync(dwarfdump, ['--uuid', filePath], { encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`dwarfdump failed for ${filePath}: ${result.stderr.trim() || `exit ${result.status ?? 'unknown'}`}`)
  }

  const uuids = []
  for (const line of result.stdout.split(/\r?\n/)) {
    const match = /UUID:\s*([a-fA-F0-9-]+)\s*\(([^)]+)\)/.exec(line)
    if (!match) continue
    uuids.push({
      uuid: match[1].replaceAll('-', '').toLowerCase(),
      arch: normalizeArch(match[2]),
    })
  }
  if (uuids.length === 0) throw new Error(`dwarfdump did not report a Mach-O UUID for ${filePath}.`)
  return uuids
}

function uuidForArch(filePath, arch) {
  const match = readMachOUuids(filePath).find((entry) => entry.arch === arch)
  if (!match) throw new Error(`No ${arch} Mach-O UUID found in ${filePath}.`)
  return match.uuid
}

function validateElectronDebugFiles(appBundle, debugFilesDir, arch) {
  readDebugFileReceipt(debugFilesDir, arch)

  const frameworkBinary = packagedElectronFramework(appBundle)
  if (!frameworkBinary) {
    throw new Error(`Packaged Electron Framework binary not found in ${appBundle}.`)
  }

  const frameworkDsym = path.join(debugFilesDir, ELECTRON_FRAMEWORK_DSYM)
  const frameworkDwarf = path.join(frameworkDsym, 'Contents', 'Resources', 'DWARF', ELECTRON_FRAMEWORK_NAME)
  if (!existsSync(frameworkDwarf)) {
    throw new Error(`Electron Framework dSYM not found: ${frameworkDwarf}`)
  }

  const binaryUuid = uuidForArch(frameworkBinary, arch)
  const debugUuid = uuidForArch(frameworkDwarf, arch)
  if (binaryUuid !== debugUuid) {
    throw new Error(`Electron Framework dSYM UUID ${debugUuid} does not match packaged framework UUID ${binaryUuid}.`)
  }

  return { frameworkDsym, frameworkDwarf, uuid: binaryUuid }
}

function checkDebugFileWithSentry(debugFilePath, env) {
  const result = spawnSync(resolveSentryCli(), ['debug-files', 'check', debugFilePath], {
    env,
    encoding: 'utf8',
  })
  if (result.status !== 0) {
    throw new Error(`sentry-cli debug-files check failed: ${result.stderr.trim() || `exit ${result.status ?? 'unknown'}`}`)
  }
  const debugInformation = /Contained debug information:\s*\r?\n\s*>\s*([^\r\n]+)/.exec(result.stdout)?.[1]
  const features = debugInformation?.split(',').map((feature) => feature.trim().toLowerCase()) ?? []
  if (!features.includes('debug')) {
    throw new Error(`Electron Framework dSYM does not contain private debug information (${debugInformation || 'none reported'}).`)
  }
  process.stdout.write(result.stdout)
}

function isProductionRelease() {
  return compact(process.env.RELEASE_KIT_LANE)?.toLowerCase() === 'production' ||
    compact(process.env.RELEASE_KIT_CHANNEL)?.toLowerCase() === 'stable'
}

function resolveSentryCli() {
  const override = compact(process.env.SENTRY_CLI_BIN)
  if (override) return override
  return require.resolve('@sentry/cli/bin/sentry-cli')
}

function main() {
  const argv = process.argv.slice(2)
  const dryRun = readFlag(argv, '--dry-run')
  const includeSources = readFlag(argv, '--include-sources')
  const arch = readOption(argv, '--arch')
  const debugFilesDirOption = readOption(argv, '--debug-files-dir')
  const waitFor = String(parsePositiveInteger('--wait-for', readOption(argv, '--wait-for') || DEFAULT_WAIT_FOR_SECONDS))
  const uploadAttempts = parsePositiveInteger('--upload-attempts', readOption(argv, '--upload-attempts') || DEFAULT_UPLOAD_ATTEMPTS)
  const uploadRetryDelayMs = Number(compact(process.env.RADIUS_SENTRY_UPLOAD_RETRY_DELAY_MS) ?? DEFAULT_UPLOAD_RETRY_DELAY_MS)
  if (!Number.isFinite(uploadRetryDelayMs) || uploadRetryDelayMs < 0) {
    throw new Error('RADIUS_SENTRY_UPLOAD_RETRY_DELAY_MS must be a non-negative number of milliseconds.')
  }
  const org = compact(process.env.SENTRY_ORG) || DEFAULT_ORG
  const project = compact(process.env.RADIUS_BROWSER_SENTRY_PROJECT) || compact(process.env.SENTRY_PROJECT) || DEFAULT_PROJECT

  if (readFlag(argv, '--help') || readFlag(argv, '-h')) {
    console.log(usage())
    return
  }

  const inputPath = argv[0]
  if (!inputPath) throw new Error(usage())

  const appBundle = resolveAppBundle(inputPath)
  if (!existsSync(appBundle)) {
    throw new Error(`Packaged app bundle not found: ${appBundle}`)
  }

  const debugFilesDir = debugFilesDirOption ? path.resolve(debugFilesDirOption) : undefined
  const includeOutputCompanions = !path.resolve(inputPath).endsWith('.app')
  const uploadPaths = collectUploadPaths(appBundle, { debugFilesDir, includeOutputCompanions })
  const token = compact(process.env.SENTRY_AUTH_TOKEN)
  const production = isProductionRelease()
  if (!token && production && !dryRun) {
    throw new Error('SENTRY_AUTH_TOKEN is required for Release Kit production/stable builds so native crash reports can be symbolicated.')
  }

  const details = [
    `app=${appBundle}`,
    `org=${org}`,
    `project=${project}`,
    arch ? `arch=${arch}` : undefined,
    debugFilesDir ? `debugFiles=${debugFilesDir}` : undefined,
    `paths=${uploadPaths.length}`,
  ].filter(Boolean).join(' ')

  if (dryRun) {
    console.log(`[radius:sentry-debug-files] dry run ${details}`)
    for (const uploadPath of uploadPaths) console.log(uploadPath)
    return
  }

  if (!token) {
    console.warn(`[radius:sentry-debug-files] SENTRY_AUTH_TOKEN is not set; skipping native debug file upload for non-production Release Kit build. ${details}`)
    return
  }

  if (production && !debugFilesDir) {
    throw new Error('A matching Electron debug-file directory is required for Release Kit production/stable builds.')
  }

  const sentryEnv = createSentryBuildEnvironment()

  let validatedElectronDebugFiles
  if (debugFilesDir) {
    validatedElectronDebugFiles = validateElectronDebugFiles(appBundle, debugFilesDir, normalizeArch(arch))
    checkDebugFileWithSentry(validatedElectronDebugFiles.frameworkDwarf, sentryEnv)
    console.log(`[radius:sentry-debug-files] validated Electron Framework UUID ${validatedElectronDebugFiles.uuid}`)
  }

  const args = [
    'debug-files',
    'upload',
    '--org',
    org,
    '--project',
    project,
    '--wait-for',
    waitFor,
  ]
  if (includeSources) args.push('--include-sources')
  args.push(...uploadPaths)

  console.log(`[radius:sentry-debug-files] uploading native debug files ${details} waitFor=${waitFor}s attempts=${uploadAttempts}`)
  let retryDelayMs = uploadRetryDelayMs
  for (let attempt = 1; ; attempt += 1) {
    const result = spawnSync(resolveSentryCli(), args, {
      env: sentryEnv,
      stdio: 'inherit',
    })
    if (result.status === 0) return
    // Only retry sentry-cli's own failures; a missing binary or a signal will not recover.
    if (result.error) {
      throw new Error(`sentry-cli debug-files upload could not run: ${result.error.message}`)
    }
    if (result.status === null) {
      throw new Error(`sentry-cli debug-files upload was terminated by ${result.signal ?? 'an unknown signal'}.`)
    }
    if (attempt >= uploadAttempts) {
      throw new Error(`sentry-cli debug-files upload failed with exit code ${result.status} after ${attempt} attempt(s).`)
    }
    console.warn(`[radius:sentry-debug-files] sentry-cli debug-files upload failed with exit code ${result.status} (attempt ${attempt}/${uploadAttempts}); retrying in ${Math.round(retryDelayMs / 1000)}s.`)
    sleepSync(retryDelayMs)
    retryDelayMs *= 2
  }
}

try {
  main()
} catch (error) {
  console.error(`[radius:sentry-debug-files] ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
