#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
  symlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const sharpRuntimeByArch = {
  arm64: {
    bindingPackage: '@img/sharp-darwin-arm64',
    bindingPath: path.join('node_modules', '@img', 'sharp-darwin-arm64', 'lib', 'sharp-darwin-arm64.node'),
    libvipsPackage: '@img/sharp-libvips-darwin-arm64',
    libvipsPath: path.join('node_modules', '@img', 'sharp-libvips-darwin-arm64', 'lib', 'libvips-cpp.8.17.3.dylib'),
  },
  x64: {
    bindingPackage: '@img/sharp-darwin-x64',
    bindingPath: path.join('node_modules', '@img', 'sharp-darwin-x64', 'lib', 'sharp-darwin-x64.node'),
    libvipsPackage: '@img/sharp-libvips-darwin-x64',
    libvipsPath: path.join('node_modules', '@img', 'sharp-libvips-darwin-x64', 'lib', 'libvips-cpp.8.17.3.dylib'),
  },
}

const packagingSizeBudgets = {
  app: 1050 * 1024 * 1024,
  asar: 500 * 1024 * 1024,
  unpacked: 130 * 1024 * 1024,
  // ORT 1.30's ARM CPU provider adds 42.8 MiB to the shared runtime payload.
  // Budget it separately so its headroom cannot hide growth elsewhere. x64
  // uses WASM and must not ship any of these native binaries.
  nativeOnnxArm64: 45 * 1024 * 1024,
}

function fail(message) {
  console.error(`Packaged runtime verification failed: ${message}`)
  process.exit(1)
}

function assertFile(filePath, label, minBytes = 1) {
  if (!existsSync(filePath)) {
    fail(`${label} is missing at ${filePath}`)
  }

  const stat = statSync(filePath)
  if (!stat.isFile()) {
    fail(`${label} is not a file at ${filePath}`)
  }

  if (stat.size < minBytes) {
    fail(`${label} is unexpectedly small (${stat.size} bytes) at ${filePath}`)
  }

  return stat
}

function assertDirectory(directoryPath, label) {
  if (!existsSync(directoryPath)) {
    fail(`${label} is missing at ${directoryPath}`)
  }

  const stat = statSync(directoryPath)
  if (!stat.isDirectory()) {
    fail(`${label} is not a directory at ${directoryPath}`)
  }

  return stat
}

function assertMissing(targetPath, label) {
  if (existsSync(targetPath)) {
    fail(`${label} must not be packaged at ${targetPath}`)
  }
}

function logicalSize(targetPath) {
  const stat = statSync(targetPath)
  if (stat.isSymbolicLink()) return 0
  if (stat.isFile()) return stat.size
  if (!stat.isDirectory()) return 0
  return readdirSync(targetPath).reduce(
    (total, entry) => total + logicalSize(path.join(targetPath, entry)),
    0,
  )
}

function assertSizeAtMost(targetPath, label, maxBytes, excludedBytes = 0) {
  const bytes = logicalSize(targetPath) - excludedBytes
  if (bytes > maxBytes) {
    fail(
      `${label} exceeds package budget: ${(bytes / 1024 / 1024).toFixed(1)} MiB > ` +
        `${(maxBytes / 1024 / 1024).toFixed(1)} MiB`,
    )
  }
  return bytes
}

function findAppBundles(root, depth = 2) {
  if (depth < 0 || !existsSync(root)) return []

  const stat = statSync(root)
  if (stat.isDirectory() && root.endsWith('.app')) {
    return [root]
  }

  if (!stat.isDirectory()) return []

  const bundles = []
  for (const entry of readdirSync(root)) {
    const child = path.join(root, entry)
    if (entry.endsWith('.app') && statSync(child).isDirectory()) {
      bundles.push(child)
      continue
    }
    if (depth > 0) {
      bundles.push(...findAppBundles(child, depth - 1))
    }
  }
  return bundles
}

function resolveAppPath(inputPath) {
  const resolved = path.resolve(projectRoot, inputPath)
  if (!existsSync(resolved)) {
    fail(`app path does not exist: ${resolved}`)
  }

  if (resolved.endsWith('.app') && statSync(resolved).isDirectory()) {
    return resolved
  }

  const bundles = findAppBundles(resolved)
  if (bundles.length === 0) {
    fail(`no .app bundle found under ${resolved}`)
  }
  if (bundles.length > 1) {
    fail(`multiple .app bundles found under ${resolved}: ${bundles.join(', ')}`)
  }
  return bundles[0]
}

function parseArgs(argv) {
  const args = {
    appPathOrDirectory: null,
    arch: '',
    skipExecute: false,
    makeFixture: '',
    fixtureAsarFiles: [],
  }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--skip-execute') {
      args.skipExecute = true
      continue
    }
    if (arg === '--arch') {
      args.arch = argv[++index] ?? ''
      continue
    }
    if (arg.startsWith('--arch=')) {
      args.arch = arg.slice('--arch='.length)
      continue
    }
    if (arg === '--make-fixture') {
      args.makeFixture = argv[++index] ?? ''
      continue
    }
    if (arg.startsWith('--make-fixture=')) {
      args.makeFixture = arg.slice('--make-fixture='.length)
      continue
    }
    if (arg === '--fixture-asar-file') {
      args.fixtureAsarFiles.push(argv[++index] ?? '')
      continue
    }
    if (arg.startsWith('-')) {
      fail(`unknown option: ${arg}`)
    }
    if (args.appPathOrDirectory) {
      fail(`unexpected extra argument: ${arg}`)
    }
    args.appPathOrDirectory = arg
  }

  return args
}

function executablePathForApp(appPath) {
  const macosPath = path.join(appPath, 'Contents', 'MacOS')
  if (!existsSync(macosPath)) {
    fail(`MacOS executable directory is missing at ${macosPath}`)
  }

  const executables = readdirSync(macosPath)
    .map((entry) => path.join(macosPath, entry))
    .filter((candidate) => statSync(candidate).isFile())

  if (executables.length === 0) {
    fail(`no executable found in ${macosPath}`)
  }

  const namedRadius = executables.find((candidate) => path.basename(candidate) === 'Radius')
  return namedRadius ?? executables[0]
}

function normalizeArch(value) {
  if (value === 'x64' || value === 'arm64') return value
  if (value === 'x86_64' || value === 'amd64') return 'x64'
  if (value === 'aarch64') return 'arm64'
  return ''
}

const MACHO_MAGIC_64_LE = 0xfeedfacf
const MACHO_FAT_MAGIC = 0xcafebabe
const MACHO_FAT_MAGIC_64 = 0xcafebabf
const CPU_TYPE_X86_64 = 0x01000007
const CPU_TYPE_ARM64 = 0x0100000c
const DYLIB_LOAD_COMMANDS = new Set([0x0c, 0x80000018, 0x8000001f, 0x20])

function archFromCpuType(cpuType) {
  if (cpuType === CPU_TYPE_ARM64) return 'arm64'
  if (cpuType === CPU_TYPE_X86_64) return 'x64'
  return ''
}

function parseThinMachO64(buffer, offset, sliceSize) {
  if (offset + 32 > buffer.length || sliceSize < 32) return null
  if (buffer.readUInt32LE(offset) !== MACHO_MAGIC_64_LE) return null
  const arch = archFromCpuType(buffer.readUInt32LE(offset + 4))
  const ncmds = buffer.readUInt32LE(offset + 16)
  const sizeofcmds = buffer.readUInt32LE(offset + 20)
  const dylibs = []
  let cmdOffset = offset + 32
  const cmdEnd = Math.min(offset + 32 + sizeofcmds, offset + sliceSize, buffer.length)
  for (let i = 0; i < ncmds && cmdOffset + 8 <= cmdEnd; i += 1) {
    const cmd = buffer.readUInt32LE(cmdOffset)
    const cmdsize = buffer.readUInt32LE(cmdOffset + 4)
    if (cmdsize < 8 || cmdOffset + cmdsize > cmdEnd) break
    if (DYLIB_LOAD_COMMANDS.has(cmd) && cmdsize >= 24) {
      const nameOffset = buffer.readUInt32LE(cmdOffset + 8)
      if (nameOffset >= 24 && nameOffset < cmdsize) {
        const start = cmdOffset + nameOffset
        const end = buffer.indexOf(0, start)
        const limit = end === -1 || end > cmdOffset + cmdsize ? cmdOffset + cmdsize : end
        dylibs.push(buffer.subarray(start, limit).toString('utf8'))
      }
    }
    cmdOffset += cmdsize
  }
  return { arch, dylibs }
}

function inspectMachO(filePath) {
  const buffer = readFileSync(filePath)
  if (buffer.length < 32) return null
  const magicLE = buffer.readUInt32LE(0)
  if (magicLE === MACHO_MAGIC_64_LE) {
    const parsed = parseThinMachO64(buffer, 0, buffer.length)
    if (!parsed || !parsed.arch) return null
    return {
      arches: new Set([parsed.arch]),
      dylibsByArch: new Map([[parsed.arch, parsed.dylibs]]),
    }
  }
  const magicBE = buffer.readUInt32BE(0)
  if (magicBE === MACHO_FAT_MAGIC || magicBE === MACHO_FAT_MAGIC_64) {
    const isFat64 = magicBE === MACHO_FAT_MAGIC_64
    const entrySize = isFat64 ? 32 : 20
    const nfatArch = buffer.readUInt32BE(4)
    const arches = new Set()
    const dylibsByArch = new Map()
    for (let i = 0; i < nfatArch; i += 1) {
      const entryOffset = 8 + i * entrySize
      if (entryOffset + entrySize > buffer.length) break
      const sliceOffset = isFat64
        ? Number(buffer.readBigUInt64BE(entryOffset + 8))
        : buffer.readUInt32BE(entryOffset + 8)
      const sliceSize = isFat64
        ? Number(buffer.readBigUInt64BE(entryOffset + 16))
        : buffer.readUInt32BE(entryOffset + 12)
      const parsed = parseThinMachO64(buffer, sliceOffset, sliceSize)
      if (parsed?.arch) {
        arches.add(parsed.arch)
        dylibsByArch.set(parsed.arch, parsed.dylibs)
      }
    }
    return arches.size > 0 ? { arches, dylibsByArch } : null
  }
  return null
}

function walkFiles(rootDir) {
  if (!existsSync(rootDir)) return []
  const files = []
  const stack = [rootDir]
  while (stack.length > 0) {
    const dir = stack.pop()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.isFile()) {
        files.push(full)
      }
    }
  }
  return files.sort()
}

function assertPackagedNativeAddons(resourcesPath, arch) {
  const nativeRoot = path.join(resourcesPath, 'native')
  const requiredFiles = [
    ['macos-dock/build/Release/dock_bridge.node', 'macOS Dock repair native binding'],
    ['macos-native-browser-shell/build/Release/native_browser_shell_bridge.node', 'macOS native browser shell binding'],
    ['macos-native-browser-shell/build/Release/libRadiusNativeTabs.dylib', 'macOS native browser shell Swift library'],
    ['macos-settings/build/Release/macos_settings_bridge.node', 'macOS Settings native binding'],
    ['macos-settings/build/Release/libradius-nux-preview.dylib', 'macOS NUX preview Swift library'],
  ]
  for (const [relativePath, label] of requiredFiles) {
    assertFile(path.join(nativeRoot, relativePath), label, 32)
  }

  // macos-settings loads libradius-nux-preview.dylib via dlopen/dlsym, so only
  // macos-native-browser-shell links its Swift dylib at build time.
  const requiredDylibLinks = new Map([
    ['macos-native-browser-shell/build/Release/native_browser_shell_bridge.node', '@rpath/libRadiusNativeTabs.dylib'],
  ])

  const binaries = walkFiles(nativeRoot).filter((filePath) => (
    filePath.endsWith('.node') || filePath.endsWith('.dylib')
  ))
  for (const binaryPath of binaries) {
    const relativePath = path.relative(nativeRoot, binaryPath).split(path.sep).join('/')
    const info = inspectMachO(binaryPath)
    if (!info) {
      fail(`packaged native binary is not a valid 64-bit Mach-O file: native/${relativePath}`)
    }
    if (!info.arches.has(arch)) {
      fail(
        `packaged native binary native/${relativePath} has architecture(s) [${[...info.arches].join(', ')}], ` +
          `expected ${arch}`,
      )
    }
    const expectedDylib = requiredDylibLinks.get(relativePath)
    if (expectedDylib) {
      const dylibs = info.dylibsByArch.get(arch) ?? []
      if (!dylibs.includes(expectedDylib)) {
        fail(
          `packaged native addon native/${relativePath} (${arch}) does not link ${expectedDylib} ` +
            `(found: ${dylibs.join(', ') || 'none'})`,
        )
      }
    }
  }
}

function detectExecutableArch(executablePath) {
  if (process.platform !== 'darwin') return ''

  try {
    const output = execFileSync('/usr/bin/lipo', ['-archs', executablePath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const arches = output.trim().split(/\s+/).map(normalizeArch).filter(Boolean)
    if (arches.length === 1) return arches[0]
  } catch {
    return ''
  }

  return ''
}

function expectedArch({ requestedArch, executablePath }) {
  return normalizeArch(requestedArch)
    || normalizeArch(process.env.RELEASE_KIT_ARCH || '')
    || normalizeArch(process.env.npm_config_arch || '')
    || detectExecutableArch(executablePath)
    || normalizeArch(process.arch)
}

function assertPackagedSharpRuntime(resourcesPath, arch) {
  const runtime = sharpRuntimeByArch[arch]
  if (!runtime) {
    fail(`unsupported macOS architecture "${arch}". Expected one of: ${Object.keys(sharpRuntimeByArch).join(', ')}`)
  }

  const asarPath = path.join(resourcesPath, 'app.asar')
  const unpackedPath = path.join(resourcesPath, 'app.asar.unpacked')
  assertFile(asarPath, 'app.asar', 1024)

  if (!existsSync(unpackedPath) || !statSync(unpackedPath).isDirectory()) {
    fail(`app.asar.unpacked is missing at ${unpackedPath}`)
  }

  assertFile(
    path.join(unpackedPath, runtime.bindingPath),
    `${runtime.bindingPackage} native binding`,
    1024,
  )
  assertFile(
    path.join(unpackedPath, runtime.libvipsPath),
    `${runtime.libvipsPackage} libvips dylib`,
    1024,
  )

  const otherArch = arch === 'arm64' ? 'x64' : 'arm64'
  const otherRuntime = sharpRuntimeByArch[otherArch]
  assertMissing(
    path.join(unpackedPath, otherRuntime.bindingPath),
    `${otherArch} Sharp binding in ${arch} package`,
  )
  assertMissing(
    path.join(unpackedPath, otherRuntime.libvipsPath),
    `${otherArch} libvips runtime in ${arch} package`,
  )
}

function assertPackagedRadiusCoreExtension(resourcesPath) {
  const extensionPath = path.join(resourcesPath, 'app.asar.unpacked', 'out', 'radius-core-extension')
  assertDirectory(extensionPath, 'Radius Core extension')

  for (const [relativePath, label] of [
    ['manifest.json', 'Radius Core extension manifest'],
    ['radius.json', 'Radius Core surface manifest'],
    ['radius-core-contentview-bridge.js', 'Radius Core contentview bridge'],
    ['radius-core-contentview-preload.js', 'Radius Core contentview preload bridge'],
    ['radius-core-surface-redirect.js', 'Radius Core legacy surface redirect'],
    [path.join('pages', 'chat', 'index.html'), 'Radius Core chat page'],
    [path.join('pages', 'terminal', 'index.html'), 'Radius Core terminal page'],
    [path.join('pages', 'diffs', 'index.html'), 'Radius Core diffs page'],
    [path.join('pages', 'files', 'index.html'), 'Radius Core files page'],
  ]) {
    assertFile(path.join(extensionPath, relativePath), label)
  }

  const extensionBytes = logicalSize(extensionPath)
  if (extensionBytes > 2 * 1024 * 1024) {
    fail(
      `Radius Core compatibility extension contains duplicated page bundles: ` +
        `${(extensionBytes / 1024 / 1024).toFixed(1)} MiB > 2.0 MiB`,
    )
  }

  for (const page of ['chat', 'newtab', 'terminal', 'diffs', 'files', 'project-settings']) {
    const html = readFileSync(path.join(extensionPath, 'pages', page, 'index.html'), 'utf8')
    if (!html.includes('radius-core-surface-redirect.js')) {
      fail(`Radius Core ${page} compatibility page does not load the shared radius:// redirect`)
    }
    if (/\bassets\//u.test(html)) {
      fail(`Radius Core ${page} compatibility page still references a duplicated implementation bundle`)
    }
  }
}

function assertPackagedHtmlAssetReferences(pageDirectory, label) {
  const indexPath = path.join(pageDirectory, 'index.html')
  const html = readFileSync(indexPath, 'utf8')
  const references = [...html.matchAll(/\b(?:src|href)=["']([^"']+)["']/giu)]
    .map((match) => match[1]?.trim() || '')
    .filter((reference) => (
      reference &&
      !reference.startsWith('#') &&
      !reference.startsWith('data:') &&
      !/^[a-z][a-z\d+.-]*:/iu.test(reference)
    ))

  for (const reference of references) {
    const withoutQuery = reference.split(/[?#]/u, 1)[0]
    const relativePath = decodeURIComponent(withoutQuery).replace(/^\.\//u, '')
    const assetPath = path.resolve(pageDirectory, relativePath)
    const pagePrefix = `${path.resolve(pageDirectory)}${path.sep}`
    if (assetPath !== indexPath && !assetPath.startsWith(pagePrefix)) {
      fail(`${label} references an asset outside its page directory: ${reference}`)
    }
    assertFile(assetPath, `${label} referenced asset ${reference}`)
  }
}

function assertPackagedRadiusWebUiResources(resourcesPath) {
  const resourcesRoot = path.join(resourcesPath, 'app.asar.unpacked', 'out', 'radius-webui-resources')
  assertDirectory(resourcesRoot, 'Radius WebUI resources')

  for (const [relativePath, label] of [
    ['manifest.json', 'Radius WebUI resource manifest'],
    [path.join('pages', 'chat', 'index.html'), 'Radius WebUI chat page'],
    [path.join('pages', 'terminal', 'index.html'), 'Radius WebUI terminal page'],
    [path.join('pages', 'diffs', 'index.html'), 'Radius WebUI diffs page'],
  ]) {
    assertFile(path.join(resourcesRoot, relativePath), label)
  }

  for (const page of ['chat', 'terminal', 'diffs']) {
    assertPackagedHtmlAssetReferences(
      path.join(resourcesRoot, 'pages', page),
      `Radius WebUI ${page} page`,
    )
  }
}

function assertPackagedAgentRuntimeManifest(resourcesPath, arch) {
  const manifestPath = path.join(resourcesPath, 'agent-runtimes', 'manifest.yaml')
  assertFile(manifestPath, 'agent runtime manifest', 100)
  const manifest = YAML.parse(readFileSync(manifestPath, 'utf8'))
  const expectedTeams = {
    codex: '2DC432GLL2',
    'claude-code': 'Q6L2SF6YDW',
    antigravity: 'EQHXZ8M8AV',
  }
  for (const [agentId, expectedTeam] of Object.entries(expectedTeams)) {
    const agent = manifest?.agents?.[agentId]
    const download = agent?.platforms?.[`darwin-${arch}`]?.download
    if (!agent?.version || !download) fail(`agent runtime manifest is missing ${agentId} darwin-${arch}`)
    const trustedUrl = agentId === 'antigravity'
      ? /^https:\/\/storage\.googleapis\.com\/antigravity-public\/antigravity-cli\//u
      : /^https:\/\/registry\.npmjs\.org\//u
    if (!trustedUrl.test(download.url ?? '')) {
      fail(`agent runtime manifest has an untrusted ${agentId} download URL`)
    }
    if (!/^sha512-[A-Za-z0-9+/]+={0,2}$/u.test(download.integrity ?? '')) {
      fail(`agent runtime manifest is missing pinned ${agentId} SHA-512 integrity`)
    }
    const fileIntegrities = download.fileIntegrities
    if (!fileIntegrities || typeof fileIntegrities !== 'object' || Array.isArray(fileIntegrities)) {
      fail(`agent runtime manifest is missing pinned ${agentId} executable file integrities`)
    }
    if (!/^sha512-[A-Za-z0-9+/]+={0,2}$/u.test(fileIntegrities[download.executablePath] ?? '')) {
      fail(`agent runtime manifest is missing pinned ${agentId} executable SHA-512 integrity`)
    }
    for (const [filePath, integrity] of Object.entries(fileIntegrities)) {
      if (path.isAbsolute(filePath) || filePath.split(/[\\/]/u).includes('..')) {
        fail(`agent runtime manifest has an unsafe ${agentId} executable file path`)
      }
      if (!/^sha512-[A-Za-z0-9+/]+={0,2}$/u.test(integrity ?? '')) {
        fail(`agent runtime manifest has an invalid ${agentId} executable file integrity`)
      }
    }
    if (download.teamIdentifier !== expectedTeam) {
      fail(`agent runtime manifest has an unexpected ${agentId} Team Identifier`)
    }
  }
  assertMissing(path.join(resourcesPath, 'codex'), 'bundled Codex runtime')
  assertMissing(path.join(resourcesPath, 'claude-code'), 'bundled Claude Code runtime')
  assertMissing(path.join(resourcesPath, 'antigravity'), 'bundled Antigravity runtime')
}

function pinnedRadiusCliVersion() {
  const manifest = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))
  const raw = manifest.dependencies?.['@sandbox-technologies/radius-cli']
    ?? manifest.devDependencies?.['@sandbox-technologies/radius-cli']
  const version = typeof raw === 'string' ? raw.replace(/^workspace:/u, '') : ''
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) {
    fail('Radius package.json must pin an exact @sandbox-technologies/radius-cli version')
  }
  return version
}

function assertPackagedRadiusCli(resourcesPath) {
  const cliRoot = path.join(resourcesPath, 'cli')
  const launcher = path.join(cliRoot, 'radius')
  const runtime = path.join(cliRoot, 'radius-node')
  const metadataPath = path.join(cliRoot, 'metadata.json')
  for (const [candidate, label] of [[launcher, 'launcher'], [runtime, 'runtime']]) {
    const stat = assertFile(candidate, `bundled Radius CLI ${label}`, 100)
    if ((stat.mode & 0o111) === 0) fail(`bundled Radius CLI ${label} is not executable at ${candidate}`)
  }
  const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'))
  const expectedVersion = pinnedRadiusCliVersion()
  if (metadata.package !== '@sandbox-technologies/radius-cli' || metadata.version !== expectedVersion) {
    fail(`bundled Radius CLI metadata does not match pinned version ${expectedVersion}`)
  }
  return { expectedVersion, launcher }
}

function alignAsarPickleInt(value) {
  return value + ((4 - (value % 4)) % 4)
}

function readAsarHeader(asarPath) {
  const fd = openSync(asarPath, 'r')
  try {
    const sizePickle = Buffer.alloc(8)
    if (readSync(fd, sizePickle, 0, sizePickle.length, 0) !== sizePickle.length) {
      fail(`could not read app.asar header size at ${asarPath}`)
    }

    const headerSize = sizePickle.readUInt32LE(4)
    const headerPickle = Buffer.alloc(headerSize)
    if (readSync(fd, headerPickle, 0, headerPickle.length, sizePickle.length) !== headerPickle.length) {
      fail(`could not read app.asar header at ${asarPath}`)
    }

    const payloadSize = headerPickle.readUInt32LE(0)
    const payloadOffset = headerPickle.length - payloadSize
    const headerStringLength = headerPickle.readInt32LE(payloadOffset)
    const headerStringOffset = payloadOffset + 4
    const headerString = headerPickle.slice(headerStringOffset, headerStringOffset + headerStringLength).toString()
    return {
      header: JSON.parse(headerString),
      headerSize,
    }
  } catch (error) {
    fail(`could not parse app.asar header: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    closeSync(fd)
  }
}

function getAsarEntry(header, relativePath) {
  const parts = relativePath.split('/').filter(Boolean)
  let entry = { files: header.files }
  for (const part of parts) {
    entry = entry.files?.[part]
    if (!entry) return null
  }
  return entry
}

function listAsarFiles(header, relativePath = '') {
  const entry = relativePath ? getAsarEntry(header, relativePath) : { files: header.files }
  if (!entry?.files) return []

  const files = []
  for (const [name, child] of Object.entries(entry.files)) {
    const childPath = relativePath ? `${relativePath}/${name}` : name
    if (child.files) {
      files.push(...listAsarFiles(header, childPath))
    } else {
      files.push(childPath)
    }
  }
  return files
}

function readAsarFile(asarPath, headerInfo, relativePath) {
  const entry = getAsarEntry(headerInfo.header, relativePath)
  if (!entry || entry.files) {
    fail(`app.asar file is missing: ${relativePath}`)
  }

  if (entry.unpacked) {
    return readFileSync(path.join(`${asarPath}.unpacked`, relativePath))
  }

  const size = Number(entry.size ?? 0)
  const buffer = Buffer.alloc(size)
  if (size <= 0) return buffer

  const fd = openSync(asarPath, 'r')
  try {
    const offset = 8 + headerInfo.headerSize + Number.parseInt(String(entry.offset ?? '0'), 10)
    if (readSync(fd, buffer, 0, size, offset) !== size) {
      fail(`could not read app.asar file: ${relativePath}`)
    }
    return buffer
  } finally {
    closeSync(fd)
  }
}

function assertPackagingHygiene(resourcesPath, arch) {
  const asarPath = path.join(resourcesPath, 'app.asar')
  const headerInfo = readAsarHeader(asarPath)
  for (const [relativePath, label] of [
    ['node_modules/app-builder-bin', 'build-only app-builder-bin package'],
    ['node_modules/@inspector/brand', 'raw @inspector/brand workspace package'],
    ['out/internal-pages', 'staging-only internal page output'],
  ]) {
    if (getAsarEntry(headerInfo.header, relativePath)) {
      fail(`${label} must not be present in app.asar (${relativePath})`)
    }
    assertMissing(path.join(`${asarPath}.unpacked`, relativePath), label)
  }

  // tesseract.js loads the plain .wasm engines in Node; the .wasm.js twins are
  // browser builds of the same binaries.
  const browserOcrBuilds = listAsarFiles(headerInfo.header, 'node_modules/tesseract.js-core')
    .filter((relativePath) => relativePath.endsWith('.wasm.js'))
  if (browserOcrBuilds.length > 0) {
    fail(`browser-only tesseract.js-core builds must not be present in app.asar (${browserOcrBuilds.join(', ')})`)
  }

  // Apple Silicon runs Rampart on the native ONNX runtime. Only Intel loads the WASM one.
  if (arch === 'arm64') {
    assertMissing(
      path.join(`${asarPath}.unpacked`, 'node_modules', 'onnxruntime-web'),
      'WASM ONNX runtime (Intel-only fallback)',
    )
  }
}

function assertPackagingSizeBudgets(appPath, resourcesPath, arch) {
  const appBytes = assertSizeAtMost(appPath, 'Radius.app', packagingSizeBudgets.app)
  const asarBytes = assertSizeAtMost(
    path.join(resourcesPath, 'app.asar'),
    'app.asar',
    packagingSizeBudgets.asar,
  )
  const unpackedPath = path.join(resourcesPath, 'app.asar.unpacked')
  const nativeOnnxPath = path.join(unpackedPath, 'node_modules', 'onnxruntime-node', 'bin')
  const nativeOnnxBytes = existsSync(nativeOnnxPath)
    ? assertSizeAtMost(
      nativeOnnxPath,
      'native ONNX runtime',
      arch === 'arm64' ? packagingSizeBudgets.nativeOnnxArm64 : 0,
    )
    : 0
  const sharedUnpackedBytes = assertSizeAtMost(
    unpackedPath,
    'app.asar.unpacked',
    packagingSizeBudgets.unpacked,
    nativeOnnxBytes,
  )
  const unpackedBytes = sharedUnpackedBytes + nativeOnnxBytes
  console.log(
    `Verified package size budgets: app=${(appBytes / 1024 / 1024).toFixed(1)} MiB ` +
      `asar=${(asarBytes / 1024 / 1024).toFixed(1)} MiB ` +
      `unpacked=${(unpackedBytes / 1024 / 1024).toFixed(1)} MiB ` +
      `(shared=${(sharedUnpackedBytes / 1024 / 1024).toFixed(1)} MiB, ` +
      `native-onnx=${(nativeOnnxBytes / 1024 / 1024).toFixed(1)} MiB)`,
  )
}

function assertPackagedRadiusAuthConfig(resourcesPath) {
  const asarPath = path.join(resourcesPath, 'app.asar')
  const headerInfo = readAsarHeader(asarPath)
  const mainSource = listAsarFiles(headerInfo.header, 'out/main')
    .filter((relativePath) => relativePath.endsWith('.js'))
    .map((relativePath) => readAsarFile(asarPath, headerInfo, relativePath).toString())
    .join('\n')

  // radius.computer is the canonical backend. radiusbrowser.com is still
  // accepted while the ReleaseKit build value moves over; installed builds
  // keep calling it and the backend keeps serving /api there.
  if (!/"MAIN_VITE_INSPECTOR_API_BASE_URL"\s*:\s*"https:\/\/(?:radius\.computer|radiusbrowser\.com)\/?"/.test(mainSource)) {
    fail('MAIN_VITE_INSPECTOR_API_BASE_URL must be baked as https://radius.computer')
  }

  if (!mainSource.includes('radius-workos-auth')) {
    fail('radius-workos-auth callback protocol is not baked into the packaged Electron main bundle')
  }

  if (mainSource.includes('sol-workos-auth')) {
    fail('legacy sol-workos-auth callback protocol is baked into the packaged Electron main bundle')
  }
}

function runSharpRequireSmoke({ appPath, executablePath, arch, skipExecute }) {
  if (skipExecute) {
    console.log('Skipped packaged sharp require smoke (--skip-execute).')
    return
  }

  if (process.platform !== 'darwin') {
    console.log('Skipped packaged sharp require smoke (not running on macOS).')
    return
  }

  if (normalizeArch(process.arch) !== arch) {
    console.log(`Skipped packaged sharp require smoke (runner is ${process.arch}, app is ${arch}).`)
    return
  }

  const resourcesPath = path.join(appPath, 'Contents', 'Resources')
  const code = [
    "const path = require('node:path')",
    `const resourcesPath = ${JSON.stringify(resourcesPath)}`,
    "const sharp = require(path.join(resourcesPath, 'app.asar', 'node_modules', 'sharp'))",
    "if (!sharp.versions?.sharp || !sharp.versions?.vips) throw new Error('sharp loaded without version metadata')",
    "console.log(`sharp=${sharp.versions.sharp} vips=${sharp.versions.vips}`)",
  ].join(';')

  try {
    const output = execFileSync(executablePath, ['-e', code], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
    console.log(`Verified packaged sharp require smoke: ${output}`)
  } catch (error) {
    const stderr = error?.stderr ? String(error.stderr).trim() : ''
    const stdout = error?.stdout ? String(error.stdout).trim() : ''
    fail(`packaged Electron could not require sharp${stdout ? `\nstdout:\n${stdout}` : ''}${stderr ? `\nstderr:\n${stderr}` : ''}`)
  }
}

function runRadiusCliVersionSmoke({ expectedVersion, launcher, skipExecute }) {
  if (skipExecute) {
    console.log('Skipped packaged Radius CLI version smoke (--skip-execute).')
    return
  }
  if (process.platform !== 'darwin') {
    console.log('Skipped packaged Radius CLI version smoke (not running on macOS).')
    return
  }
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'radius-cli-packaged-smoke-'))
  const linkedLauncher = path.join(temporaryRoot, 'radius')
  try {
    symlinkSync(launcher, linkedLauncher)
    const output = execFileSync(linkedLauncher, ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
    if (output !== expectedVersion) {
      fail(`bundled Radius CLI reported version ${JSON.stringify(output)}, expected ${expectedVersion}`)
    }
    console.log(`Verified packaged Radius CLI: ${output}`)
  } catch (error) {
    const stderr = error?.stderr ? String(error.stderr).trim() : ''
    fail(`bundled Radius CLI could not execute through a symlink${stderr ? `\nstderr:\n${stderr}` : ''}`)
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true })
  }
}

function verifyPackagedRuntime({ appPathOrDirectory, arch: requestedArch, skipExecute }) {
  if (!appPathOrDirectory) {
    fail('usage: node scripts/verify-packaged-runtime.mjs <path-to-Radius.app-or-output-dir> [--arch arm64|x64] [--skip-execute]')
  }

  const appPath = resolveAppPath(appPathOrDirectory)
  const executablePath = executablePathForApp(appPath)
  const arch = expectedArch({ requestedArch, executablePath })
  const resourcesPath = path.join(appPath, 'Contents', 'Resources')

  assertPackagedNativeAddons(resourcesPath, arch)
  const radiusCli = assertPackagedRadiusCli(resourcesPath)
  assertPackagedSharpRuntime(resourcesPath, arch)
  assertPackagedRadiusCoreExtension(resourcesPath)
  assertPackagedRadiusWebUiResources(resourcesPath)
  assertPackagedAgentRuntimeManifest(resourcesPath, arch)
  assertPackagingHygiene(resourcesPath, arch)
  assertPackagingSizeBudgets(appPath, resourcesPath, arch)
  assertPackagedRadiusAuthConfig(resourcesPath)
  runRadiusCliVersionSmoke({ ...radiusCli, skipExecute })
  runSharpRequireSmoke({ appPath, executablePath, arch, skipExecute })
  console.log(`Verified packaged Radius native runtime: ${path.relative(projectRoot, appPath)} (${arch})`)
}

function createAsarPickleForUInt32(value) {
  const buffer = Buffer.alloc(8)
  buffer.writeUInt32LE(4, 0)
  buffer.writeUInt32LE(value, 4)
  return buffer
}

function createAsarPickleForString(value) {
  const text = Buffer.from(value)
  const payloadSize = 4 + alignAsarPickleInt(text.length)
  const buffer = Buffer.alloc(4 + payloadSize)
  buffer.writeUInt32LE(payloadSize, 0)
  buffer.writeInt32LE(text.length, 4)
  text.copy(buffer, 8)
  return buffer
}

function writeFixtureAsar(asarPath, files) {
  let offset = 0
  const root = { files: {} }
  const payloads = []

  for (const [relativePath, content] of Object.entries(files)) {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content))
    const parts = relativePath.split('/').filter(Boolean)
    let directory = root
    for (const part of parts.slice(0, -1)) {
      directory.files[part] ??= { files: {} }
      directory = directory.files[part]
    }
    directory.files[parts.at(-1)] = {
      size: buffer.length,
      offset: String(offset),
    }
    payloads.push(buffer)
    offset += buffer.length
  }

  const headerPickle = createAsarPickleForString(JSON.stringify(root))
  writeFileSync(asarPath, Buffer.concat([
    createAsarPickleForUInt32(headerPickle.length),
    headerPickle,
    ...payloads,
  ]))
}

function createFixtureMachO(arch, dylibs = []) {
  const cpuType = arch === 'x64' ? CPU_TYPE_X86_64 : CPU_TYPE_ARM64
  const commands = dylibs.map((installName) => {
    const nameBytes = Buffer.from(`${installName}\0`, 'utf8')
    const unaligned = 24 + nameBytes.length
    const cmdsize = (unaligned + 7) & ~7
    const cmd = Buffer.alloc(cmdsize)
    cmd.writeUInt32LE(0x0c, 0) // LC_LOAD_DYLIB
    cmd.writeUInt32LE(cmdsize, 4)
    cmd.writeUInt32LE(24, 8) // dylib.name.offset
    nameBytes.copy(cmd, 24)
    return cmd
  })
  const commandsBuffer = Buffer.concat(commands)
  const header = Buffer.alloc(32)
  header.writeUInt32LE(MACHO_MAGIC_64_LE, 0)
  header.writeUInt32LE(cpuType, 4)
  header.writeUInt32LE(commands.length, 16)
  header.writeUInt32LE(commandsBuffer.length, 20)
  return Buffer.concat([header, commandsBuffer])
}

function makeFixture(root, arch, extraAsarFiles = []) {
  const runtime = sharpRuntimeByArch[arch]
  if (!runtime) fail(`unsupported fixture architecture: ${arch}`)

  const appPath = path.resolve(root, 'Radius.app')
  const resourcesPath = path.join(appPath, 'Contents', 'Resources')
  const executablePath = path.join(appPath, 'Contents', 'MacOS', 'Radius')

  mkdirSync(path.dirname(executablePath), { recursive: true })
  mkdirSync(resourcesPath, { recursive: true })
  writeFileSync(executablePath, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  writeFixtureAsar(path.join(resourcesPath, 'app.asar'), {
    'out/main/main.js': 'const __vite_import_meta_env__ = { "MAIN_VITE_INSPECTOR_API_BASE_URL": "https://radius.computer", "MAIN_VITE_WORKOS_CLIENT_ID": "client_radius_fixture" };\n'
      + 'const WORKOS_AUTH_REDIRECT_URI = "radius-workos-auth://callback";\n'
      + 'console.log("fixture");\n'.repeat(80),
    ...Object.fromEntries(extraAsarFiles.map((relativePath) => [relativePath, 'fixture packaged file'])),
  })
  writeFileSync(path.join(resourcesPath, 'Info.plist'), '<plist></plist>')

  for (const [relativePath, dylibs] of [
    ['macos-dock/build/Release/dock_bridge.node', []],
    ['macos-native-browser-shell/build/Release/native_browser_shell_bridge.node', ['@rpath/libRadiusNativeTabs.dylib']],
    ['macos-native-browser-shell/build/Release/libRadiusNativeTabs.dylib', []],
    ['macos-settings/build/Release/macos_settings_bridge.node', []],
    ['macos-settings/build/Release/libradius-nux-preview.dylib', []],
  ]) {
    const filePath = path.join(resourcesPath, 'native', relativePath)
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(filePath, createFixtureMachO(arch, dylibs))
  }

  for (const relativePath of [runtime.bindingPath, runtime.libvipsPath]) {
    const filePath = path.join(resourcesPath, 'app.asar.unpacked', relativePath)
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(filePath, 'fake native runtime'.repeat(200))
  }

  for (const relativePath of [
    path.join('out', 'radius-core-extension', 'manifest.json'),
    path.join('out', 'radius-core-extension', 'radius.json'),
    path.join('out', 'radius-core-extension', 'radius-core-contentview-bridge.js'),
    path.join('out', 'radius-core-extension', 'radius-core-contentview-preload.js'),
    path.join('out', 'radius-core-extension', 'radius-core-surface-redirect.js'),
    path.join('out', 'radius-core-extension', 'pages', 'chat', 'index.html'),
    path.join('out', 'radius-core-extension', 'pages', 'terminal', 'index.html'),
    path.join('out', 'radius-core-extension', 'pages', 'diffs', 'index.html'),
    path.join('out', 'radius-core-extension', 'pages', 'files', 'index.html'),
    path.join('out', 'radius-webui-resources', 'manifest.json'),
    path.join('out', 'radius-webui-resources', 'pages', 'chat', 'index.html'),
    path.join('out', 'radius-webui-resources', 'pages', 'terminal', 'index.html'),
    path.join('out', 'radius-webui-resources', 'pages', 'diffs', 'index.html'),
  ]) {
    const filePath = path.join(resourcesPath, 'app.asar.unpacked', relativePath)
    mkdirSync(path.dirname(filePath), { recursive: true })
    writeFileSync(filePath, 'fake Radius Core extension file')
  }


  const extensionRoot = path.join(resourcesPath, 'app.asar.unpacked', 'out', 'radius-core-extension')
  for (const page of ['chat', 'newtab', 'terminal', 'diffs', 'files', 'project-settings']) {
    const pageDirectory = path.join(extensionRoot, 'pages', page)
    mkdirSync(pageDirectory, { recursive: true })
    writeFileSync(
      path.join(pageDirectory, 'index.html'),
      '<!doctype html><script src="../../radius-core-surface-redirect.js"></script>',
    )
  }

  for (const resourceRoot of ['radius-webui-resources']) {
    for (const page of ['chat', 'terminal', 'diffs']) {
      const pageDirectory = path.join(
        resourcesPath,
        'app.asar.unpacked',
        'out',
        resourceRoot,
        'pages',
        page,
      )
      const assetsDirectory = path.join(pageDirectory, 'assets')
      mkdirSync(assetsDirectory, { recursive: true })
      writeFileSync(
        path.join(pageDirectory, 'index.html'),
        '<!doctype html><link rel="stylesheet" href="./assets/index.css"><script type="module" src="./assets/index.js"></script>',
      )
      writeFileSync(path.join(assetsDirectory, 'index.css'), 'body { color: black; }')
      writeFileSync(path.join(assetsDirectory, 'index.js'), 'document.body.dataset.fixture = "ready";')
    }
  }

  const runtimeManifestPath = path.join(resourcesPath, 'agent-runtimes', 'manifest.yaml')
  mkdirSync(path.dirname(runtimeManifestPath), { recursive: true })
  writeFileSync(
    runtimeManifestPath,
    readFileSync(path.join(projectRoot, 'resources', 'agent-binaries.yaml'), 'utf8'),
  )

  const cliRoot = path.join(resourcesPath, 'cli')
  mkdirSync(cliRoot, { recursive: true })
  writeFileSync(path.join(cliRoot, 'radius'), '#!/bin/sh\n'.repeat(20), { mode: 0o755 })
  writeFileSync(path.join(cliRoot, 'radius-node'), '#!/bin/sh\n'.repeat(200), { mode: 0o755 })
  writeFileSync(path.join(cliRoot, 'metadata.json'), `${JSON.stringify({
    package: '@sandbox-technologies/radius-cli',
    version: pinnedRadiusCliVersion(),
    source: 'fixture',
  })}\n`)

  console.log(appPath)
}

const args = parseArgs(process.argv.slice(2))
if (args.makeFixture) {
  makeFixture(args.makeFixture, normalizeArch(args.arch) || 'arm64', args.fixtureAsarFiles.filter(Boolean))
} else {
  verifyPackagedRuntime(args)
}
