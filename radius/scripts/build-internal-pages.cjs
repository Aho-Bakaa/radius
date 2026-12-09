#!/usr/bin/env node

const {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} = require('node:fs')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const path = require('node:path')
const { buildConcurrency, mapLimited } = require('./lib/build-concurrency.cjs')

// Bump when the build args/inputs or stamp shape change so all callers
// invalidate their caches on next run.
// 5: inputs are fingerprinted by content, not mtime, so a fresh checkout or a
// restored CI cache with the same sources keeps its pages.
// 6: the inputs cover every workspace package, the Vite config helpers, the
// tsconfigs and this script, because CI now reuses pages across commits.
const STAMP_VERSION = 6
const STAMP_FILENAME = '.radius-stamp.json'

const appRoot = path.join(__dirname, '..')
const internalPagesSrc = path.join(appRoot, 'src', 'renderer', 'internal-pages')
const internalPagesOut = path.join(appRoot, 'out', 'internal-pages')
// Run Vite's own JS entry with Node. The node_modules/.bin/vite shim is a
// shell script, which Windows cannot spawn.
function resolveViteBin() {
  try {
    const pkgPath = require.resolve('vite/package.json', { paths: [appRoot] })
    return path.join(path.dirname(pkgPath), require(pkgPath).bin.vite)
  } catch {
    return null
  }
}
const viteBin = resolveViteBin()
const viteConfig = path.join(appRoot, 'internal-pages.vite.config.ts')
const radiusCoreSurfacesConfigPath = path.join(
  appRoot,
  'src',
  'shared',
  'radius-core-surfaces',
  'surfaces.json',
)

if (!viteBin || !existsSync(viteBin)) {
  console.error('[internal-pages] vite is not installed in radius/node_modules. Run `cd radius && pnpm install` first.')
  process.exit(1)
}

if (!existsSync(viteConfig)) {
  console.error(`[internal-pages] missing config at ${viteConfig}`)
  process.exit(1)
}

if (!existsSync(internalPagesSrc)) {
  console.error(`[internal-pages] missing source root at ${internalPagesSrc}`)
  process.exit(1)
}

if (!existsSync(radiusCoreSurfacesConfigPath)) {
  console.error(`[internal-pages] missing Radius Core surfaces config at ${radiusCoreSurfacesConfigPath}`)
  process.exit(1)
}

const forceRebuild = process.env.RADIUS_FORCE_REBUILD_INTERNAL_PAGES === '1'

// Paths resolved relative to `appRoot` (the radius dir). `../` escapes to the
// monorepo root for shared monorepo packages and the pnpm lockfile.
const SHARED_INPUT_DIRS = [
  // Internal pages import broadly from renderer code: chat surface, terminal,
  // project diff UI, Radius Core shims, shared hooks, native tooltip wrappers, etc.
  // Fingerprint the whole renderer tree so extension-owned page bundles are not
  // incorrectly treated as fresh after those dependencies change.
  'src/renderer',
  'src/shared',
  // Pages resolve workspace packages from source, through the aliases in
  // build/radius-vite-aliases.ts or each package's `exports`. Fingerprint all
  // of them so a new alias or import cannot leave a package out.
  '../packages',
  // Helpers imported by internal-pages.vite.config.ts.
  'build',
]

const SHARED_INPUT_FILES = [
  'internal-pages.vite.config.ts',
  'package.json',
  'scripts/build-internal-pages.cjs',
  'src/shared/radius-core-surfaces/surfaces.json',
  'tsconfig.json',
  'tsconfig.node.json',
  'tsconfig.web.json',
  '../pnpm-lock.yaml',
  '../tsconfig.base.json',
  '../tsconfig.json',
]

// Generated or installed output. Its sources are fingerprinted instead.
const EXCLUDED_DIR_NAMES = new Set(['node_modules', 'out', 'build', 'dist', '.turbo', '.git'])

// --- helpers ---

function walkSync(rootDir) {
  if (!existsSync(rootDir)) return []
  const out = []
  const stack = [rootDir]
  while (stack.length > 0) {
    const dir = stack.pop()
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (EXCLUDED_DIR_NAMES.has(entry.name)) continue
      if (entry.name.startsWith(STAMP_FILENAME)) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.isFile()) {
        out.push(full)
      }
    }
  }
  return out.sort()
}

function contentHashesRelativeTo(absolutePaths, baseDir) {
  const out = {}
  for (const file of absolutePaths) {
    let content
    try {
      content = readFileSync(file)
    } catch {
      continue
    }
    out[path.relative(baseDir, file)] = createHash('sha1').update(content).digest('hex')
  }
  return out
}

function computeSharedFingerprint() {
  const dirInputs = []
  for (const rel of SHARED_INPUT_DIRS) {
    dirInputs.push(...walkSync(path.resolve(appRoot, rel)))
  }
  const fileInputs = []
  for (const rel of SHARED_INPUT_FILES) {
    const abs = path.resolve(appRoot, rel)
    if (existsSync(abs)) fileInputs.push(abs)
  }
  const all = [...dirInputs, ...fileInputs].sort()
  return contentHashesRelativeTo(all, appRoot)
}

function computePageFingerprint(pageName, sharedFp) {
  const pageDir = path.join(internalPagesSrc, pageName)
  const pageInputs = walkSync(pageDir)
  return {
    stampVersion: STAMP_VERSION,
    sourceMaps: Boolean(process.env.SENTRY_AUTH_TOKEN),
    shared: sharedFp,
    page: contentHashesRelativeTo(pageInputs, pageDir),
  }
}

// CI caches out/internal-pages under this key. It hashes the same fingerprints
// that decide freshness, so the key and the skip check cannot drift apart.
function computeCacheKey(pageNames, sharedFp) {
  // Every page shares one `shared` fingerprint, so hash it once.
  const pages = pageNames.map((pageName) => [pageName, computePageFingerprint(pageName, null)])
  return createHash('sha256').update(JSON.stringify({ shared: sharedFp, pages })).digest('hex')
}

function stampPath(pageName) {
  return path.join(internalPagesOut, pageName, STAMP_FILENAME)
}

function readStamp(pageName) {
  const p = stampPath(pageName)
  if (!existsSync(p)) return null
  try {
    return JSON.parse(readFileSync(p, 'utf8'))
  } catch {
    return null
  }
}

function writeStamp(pageName, fingerprint) {
  const p = stampPath(pageName)
  mkdirSync(path.dirname(p), { recursive: true })
  const tmp = `${p}.tmp`
  writeFileSync(tmp, JSON.stringify(fingerprint, null, 2))
  renameSync(tmp, p)
}

function fingerprintsEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

function isFresh(pageName, fingerprint) {
  const stamp = readStamp(pageName)
  if (!stamp) return false
  if (!fingerprintsEqual(stamp, fingerprint)) return false
  const indexHtml = path.join(internalPagesOut, pageName, 'index.html')
  return existsSync(indexHtml)
}

function readRadiusCoreSourcePages() {
  const config = JSON.parse(readFileSync(radiusCoreSurfacesConfigPath, 'utf8'))
  const surfaces = Array.isArray(config.surfaces) ? config.surfaces : []
  const pages = new Set()

  for (const surface of surfaces) {
    const sourcePage = String(surface?.sourcePage ?? '').trim()
    if (!sourcePage) continue
    const indexHtml = path.join(internalPagesSrc, sourcePage, 'index.html')
    if (!existsSync(indexHtml)) {
      throw new Error(
        `Radius Core surface "${surface?.name ?? sourcePage}" references missing internal page source "${sourcePage}" at ${indexHtml}`,
      )
    }
    pages.add(sourcePage)
  }

  return [...pages].sort()
}

function discoverPages() {
  return readRadiusCoreSourcePages()
}

function cleanupStaleOutputs(pageNames) {
  if (!existsSync(internalPagesOut)) return
  const activePages = new Set(pageNames)
  for (const entry of readdirSync(internalPagesOut, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    if (activePages.has(entry.name)) continue
    rmSync(path.join(internalPagesOut, entry.name), { recursive: true, force: true })
    console.log(`[internal-pages] removed stale output ${entry.name}`)
  }
}

function runOne(pageName) {
  return new Promise((resolve) => {
    const start = Date.now()
    const child = spawn(process.execPath, [viteBin, 'build', '--config', viteConfig], {
      cwd: appRoot,
      env: { ...process.env, INTERNAL_PAGE: pageName },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const chunks = []
    child.stdout.on('data', (c) => chunks.push(c))
    child.stderr.on('data', (c) => chunks.push(c))
    child.on('error', (err) => {
      resolve({
        pageName,
        status: 1,
        durationMs: Date.now() - start,
        output: String(err.stack || err),
      })
    })
    child.on('close', (code) => {
      resolve({
        pageName,
        status: code ?? 1,
        durationMs: Date.now() - start,
        output: Buffer.concat(chunks).toString('utf8'),
      })
    })
  })
}

function flushPageOutput(result) {
  process.stdout.write(`--- ${result.pageName} ---\n`)
  if (result.output.length > 0) {
    process.stdout.write(result.output)
    if (!result.output.endsWith('\n')) process.stdout.write('\n')
  }
  const verdict = result.status === 0 ? 'done' : 'FAILED'
  process.stdout.write(`--- ${result.pageName} ${verdict} in ${result.durationMs}ms ---\n`)
}

// --- main ---

async function main() {
  const pages = discoverPages()
  if (process.argv.includes('--print-cache-key')) {
    console.log(computeCacheKey(pages, computeSharedFingerprint()))
    return
  }
  cleanupStaleOutputs(pages)
  if (pages.length === 0) {
    console.log('[internal-pages] no internal pages found')
    return
  }

  const sharedFp = computeSharedFingerprint()

  const skipped = []
  const toBuild = []
  const fingerprints = new Map()

  for (const pageName of pages) {
    const fingerprint = computePageFingerprint(pageName, sharedFp)
    fingerprints.set(pageName, fingerprint)
    if (!forceRebuild && isFresh(pageName, fingerprint)) {
      console.log(`[internal-pages] ${pageName} up-to-date, skipping`)
      skipped.push(pageName)
      continue
    }
    toBuild.push(pageName)
  }

  if (toBuild.length === 0) {
    console.log(`[internal-pages] all ${pages.length} page(s) up-to-date`)
    return
  }

  for (const pageName of toBuild) {
    console.log(`[internal-pages] rebuilding ${pageName}`)
  }
  const concurrency = buildConcurrency(process.env.RADIUS_PAGE_BUILD_CONCURRENCY)
  console.log(`[internal-pages] building ${toBuild.length} page(s), concurrency ${concurrency}...`)

  const results = await mapLimited(toBuild, concurrency, async pageName => {
    rmSync(stampPath(pageName), { force: true })
    const result = await runOne(pageName)
    flushPageOutput(result)
    if (result.status === 0) writeStamp(pageName, fingerprints.get(pageName))
    return result
  })

  const failures = results.filter((r) => r.status !== 0)

  console.log('')
  console.log('[internal-pages] summary:')
  for (const pageName of skipped) {
    console.log(`  skipped  ${pageName}`)
  }
  for (const result of results) {
    const label = result.status === 0 ? 'built    ' : 'FAILED   '
    console.log(`  ${label}${result.pageName} (${result.durationMs}ms)`)
  }

  if (failures.length > 0) {
    console.error(`[internal-pages] ${failures.length} page(s) failed to build`)
    process.exit(1)
  }
}

main().catch((err) => {
  console.error('[internal-pages] unexpected error:', err)
  process.exit(1)
})
