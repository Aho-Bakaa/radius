import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const radiusRoot = path.resolve(testDir, '../..')
const scriptPath = path.join(radiusRoot, 'scripts', 'verify-packaged-runtime.mjs')

test('packaged runtime verifier accepts an app with native dependencies and an on-demand agent manifest', () => {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-runtime-'))
  const appPath = createFixture(fixtureRoot, 'arm64')

  const output = execFileSync(process.execPath, [
    scriptPath,
    appPath,
    '--arch',
    'arm64',
    '--skip-execute',
  ], {
    encoding: 'utf8',
  })

  assert.match(output, /Verified packaged Radius native runtime/)
})

for (const arch of ['arm64', 'x64']) {
  for (const { sizeMiB, accepted } of [
    { sizeMiB: 115.9, accepted: true },
    { sizeMiB: 129.9, accepted: true },
    { sizeMiB: 131, accepted: false },
  ]) {
    test(`packaged runtime verifier ${accepted ? 'accepts' : 'rejects'} ${sizeMiB} MiB unpacked payload (${arch})`, (context) => {
      const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-runtime-'))
      context.after(() => rmSync(fixtureRoot, { recursive: true, force: true }))
      const appPath = createFixture(fixtureRoot, arch)
      const payloadPath = path.join(appPath, 'Contents', 'Resources', 'app.asar.unpacked', 'payload.bin')
      writeFileSync(payloadPath, '')
      truncateSync(payloadPath, Math.ceil(sizeMiB * 1024 * 1024))

      const result = spawnSync(process.execPath, [
        scriptPath,
        appPath,
        '--arch',
        arch,
        '--skip-execute',
      ], {
        encoding: 'utf8',
      })

      if (accepted) {
        assert.equal(result.status, 0, result.stderr)
        assert.ok(result.stdout.includes(`unpacked=${sizeMiB.toFixed(1)} MiB`), result.stdout)
        assert.match(result.stdout, /Verified packaged Radius native runtime/)
      } else {
        assert.equal(result.status, 1, result.stderr)
        assert.match(result.stderr, /app\.asar\.unpacked exceeds package budget: 131\.0 MiB > 130\.0 MiB/)
      }
    })
  }
}

for (const { label, arch, sharedMiB, nativeMiB, duplicateMiB = 0, error } of [
  { label: 'accepts the measured ARM release payload', arch: 'arm64', sharedMiB: 123.9, nativeMiB: 42.8 },
  { label: 'accepts independent component limits', arch: 'arm64', sharedMiB: 129.9, nativeMiB: 45 },
  { label: 'rejects shared growth despite unused native headroom', arch: 'arm64', sharedMiB: 131, nativeMiB: 40, error: /app\.asar\.unpacked exceeds package budget: 131\.0 MiB > 130\.0 MiB/ },
  { label: 'rejects native growth despite unused shared headroom', arch: 'arm64', sharedMiB: 100, nativeMiB: 45.1, error: /native ONNX runtime exceeds package budget: 45\.1 MiB > 45\.0 MiB/ },
  { label: 'rejects the duplicate versioned native library', arch: 'arm64', sharedMiB: 100, nativeMiB: 42.8, duplicateMiB: 42.5, error: /native ONNX runtime exceeds package budget: 85\.3 MiB > 45\.0 MiB/ },
  { label: 'rejects native binaries in the x64 WASM package', arch: 'x64', sharedMiB: 100, nativeMiB: 42.8, error: /native ONNX runtime exceeds package budget: 42\.8 MiB > 0\.0 MiB/ },
]) {
  test(`packaged runtime verifier ${label}`, (context) => {
    const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-onnx-'))
    context.after(() => rmSync(fixtureRoot, { recursive: true, force: true }))
    const appPath = createFixture(fixtureRoot, arch)
    const unpacked = path.join(appPath, 'Contents', 'Resources', 'app.asar.unpacked')
    const nativeDirectory = path.join(unpacked, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6', 'darwin', 'arm64')
    mkdirSync(nativeDirectory, { recursive: true })
    for (const [file, sizeMiB] of [
      [path.join(unpacked, 'payload.bin'), sharedMiB],
      [path.join(nativeDirectory, 'libonnxruntime.1.dylib'), nativeMiB],
      [path.join(nativeDirectory, 'libonnxruntime.1.30.0.dylib'), duplicateMiB],
    ]) {
      if (!sizeMiB) continue
      writeFileSync(file, '')
      truncateSync(file, Math.ceil(sizeMiB * 1024 * 1024))
    }
    const result = spawnSync(process.execPath, [
      scriptPath, appPath, '--arch', arch, '--skip-execute',
    ], { encoding: 'utf8' })
    if (error) {
      assert.equal(result.status, 1, result.stderr)
      assert.match(result.stderr, error)
    } else {
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /Verified packaged Radius native runtime/)
      assert.ok(result.stdout.includes(`unpacked=${(sharedMiB + nativeMiB).toFixed(1)} MiB`), result.stdout)
      assert.ok(result.stdout.includes(`shared=${sharedMiB.toFixed(1)} MiB`), result.stdout)
      assert.ok(result.stdout.includes(`native-onnx=${nativeMiB.toFixed(1)} MiB`), result.stdout)
    }
  })
}

test('packaged runtime verifier rejects an app missing the Dock repair binding', () => {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-runtime-'))
  try {
    const appPath = createFixture(fixtureRoot, 'arm64')
    rmSync(path.join(appPath, 'Contents', 'Resources', 'native', 'macos-dock', 'build', 'Release', 'dock_bridge.node'))
    const result = spawnSync(process.execPath, [scriptPath, appPath, '--arch', 'arm64', '--skip-execute'], { encoding: 'utf8' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /macOS Dock repair native binding.*missing/)
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
})

test('packaged runtime verifier rejects an app missing the target sharp binding', () => {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-runtime-'))
  const appPath = createFixture(fixtureRoot, 'x64')
  rmSync(
    path.join(
      appPath,
      'Contents',
      'Resources',
      'app.asar.unpacked',
      'node_modules',
      '@img',
      'sharp-darwin-x64',
      'lib',
      'sharp-darwin-x64.node',
    ),
  )

  const result = spawnSync(process.execPath, [
    scriptPath,
    appPath,
    '--arch',
    'x64',
    '--skip-execute',
  ], {
    encoding: 'utf8',
  })

  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /sharp-darwin-x64 native binding.*missing/)
})

for (const { arch, accepted } of [{ arch: 'arm64', accepted: false }, { arch: 'x64', accepted: true }]) {
  test(`packaged runtime verifier ${accepted ? 'accepts' : 'rejects'} the WASM ONNX runtime (${arch})`, () => {
    const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-runtime-'))
    try {
      const appPath = createFixture(fixtureRoot, arch)
      const wasmPath = path.join(
        appPath,
        'Contents',
        'Resources',
        'app.asar.unpacked',
        'node_modules',
        'onnxruntime-web',
        'dist',
        'ort-wasm-simd-threaded.wasm',
      )
      mkdirSync(path.dirname(wasmPath), { recursive: true })
      writeFileSync(wasmPath, 'fake wasm runtime')

      const result = spawnSync(process.execPath, [scriptPath, appPath, '--arch', arch, '--skip-execute'], { encoding: 'utf8' })
      if (accepted) {
        assert.equal(result.status, 0, result.stderr)
      } else {
        assert.notEqual(result.status, 0)
        assert.match(result.stderr, /WASM ONNX runtime \(Intel-only fallback\) must not be packaged/)
      }
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true })
    }
  })
}

for (const { label, files, error } of [
  {
    label: 'rejects a browser-only tesseract.js-core build',
    files: ['node_modules/tesseract.js-core/tesseract-core.wasm', 'node_modules/tesseract.js-core/tesseract-core.wasm.js'],
    error: /browser-only tesseract\.js-core builds must not be present in app\.asar \(node_modules\/tesseract\.js-core\/tesseract-core\.wasm\.js\)/,
  },
  {
    label: 'accepts the tesseract.js-core engines the Node loader reads',
    files: ['node_modules/tesseract.js-core/tesseract-core.js', 'node_modules/tesseract.js-core/tesseract-core.wasm'],
  },
]) {
  test(`packaged runtime verifier ${label}`, () => {
    const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-runtime-'))
    try {
      const appPath = createFixture(fixtureRoot, 'arm64', files)
      const result = spawnSync(process.execPath, [scriptPath, appPath, '--arch', 'arm64', '--skip-execute'], { encoding: 'utf8' })
      if (error) {
        assert.notEqual(result.status, 0)
        assert.match(result.stderr, error)
      } else {
        assert.equal(result.status, 0, result.stderr)
      }
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true })
    }
  })
}

test('packaged runtime verifier rejects an app missing the Radius Core extension', () => {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-runtime-'))
  const appPath = createFixture(fixtureRoot, 'arm64')
  rmSync(
    path.join(
      appPath,
      'Contents',
      'Resources',
      'app.asar.unpacked',
      'out',
      'radius-core-extension',
    ),
    { recursive: true, force: true },
  )

  const result = spawnSync(process.execPath, [
    scriptPath,
    appPath,
    '--arch',
    'arm64',
    '--skip-execute',
  ], {
    encoding: 'utf8',
  })

  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Radius Core extension.*missing/)
})

test('packaged runtime verifier rejects a Radius WebUI page with a missing referenced script', () => {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-runtime-'))
  const appPath = createFixture(fixtureRoot, 'arm64')
  rmSync(
    path.join(
      appPath,
      'Contents',
      'Resources',
      'app.asar.unpacked',
      'out',
      'radius-webui-resources',
      'pages',
      'chat',
      'assets',
      'index.js',
    ),
  )

  const result = spawnSync(process.execPath, [
    scriptPath,
    appPath,
    '--arch',
    'arm64',
    '--skip-execute',
  ], {
    encoding: 'utf8',
  })

  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Radius WebUI chat page referenced asset.*index\.js.*missing/)
})

test('packaged runtime verifier rejects an app missing the on-demand agent manifest', () => {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-runtime-'))
  const appPath = createFixture(fixtureRoot, 'arm64')
  rmSync(
    path.join(
      appPath,
      'Contents',
      'Resources',
      'agent-runtimes',
    ),
    { recursive: true, force: true },
  )

  const result = spawnSync(process.execPath, [
    scriptPath,
    appPath,
    '--arch',
    'arm64',
    '--skip-execute',
  ], {
    encoding: 'utf8',
  })

  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /agent runtime manifest.*missing/)
})

test('packaged runtime verifier rejects an agent manifest without executable file integrities', () => {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-runtime-'))
  const appPath = createFixture(fixtureRoot, 'arm64')
  const manifestPath = path.join(
    appPath,
    'Contents',
    'Resources',
    'agent-runtimes',
    'manifest.yaml',
  )
  const manifest = readFileSync(manifestPath, 'utf8').replace(
    /\n {10}fileIntegrities:\n(?: {12}.+\n)+/gu,
    '\n',
  )
  writeFileSync(manifestPath, manifest)

  const result = spawnSync(process.execPath, [
    scriptPath,
    appPath,
    '--arch',
    'arm64',
    '--skip-execute',
  ], {
    encoding: 'utf8',
  })

  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /missing pinned codex executable file integrities/)
})

test('packaged runtime verifier rejects an app missing bundled Radius CLI', () => {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-runtime-'))
  const appPath = createFixture(fixtureRoot, 'arm64')
  rmSync(path.join(appPath, 'Contents', 'Resources', 'cli'), { recursive: true, force: true })

  const result = spawnSync(process.execPath, [
    scriptPath,
    appPath,
    '--arch',
    'arm64',
    '--skip-execute',
  ], { encoding: 'utf8' })

  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /bundled Radius CLI launcher.*missing/)
})

test('packaged runtime verifier rejects a legacy Sol backend URL', () => {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-runtime-'))
  const appPath = createFixture(fixtureRoot, 'arm64')
  const asarPath = path.join(appPath, 'Contents', 'Resources', 'app.asar')
  const asar = readFileSync(asarPath)
  writeFileSync(asarPath, Buffer.from(
    asar.toString().replace('https://radius.computer', 'https://solbrowser.com///'),
  ))

  const result = spawnSync(process.execPath, [
    scriptPath,
    appPath,
    '--arch',
    'arm64',
    '--skip-execute',
  ], {
    encoding: 'utf8',
  })

  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /must be baked as https:\/\/radius\.computer/)
})

test('packaged runtime verifier rejects the legacy Sol auth callback protocol', () => {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-runtime-'))
  const appPath = createFixture(fixtureRoot, 'arm64')
  const asarPath = path.join(appPath, 'Contents', 'Resources', 'app.asar')
  const asar = readFileSync(asarPath)
  writeFileSync(asarPath, Buffer.from(
    asar.toString().replace('radius-workos-auth://callback', 'sol-workos-auth://callback///'),
  ))

  const result = spawnSync(process.execPath, [
    scriptPath,
    appPath,
    '--arch',
    'arm64',
    '--skip-execute',
  ], {
    encoding: 'utf8',
  })

  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /radius-workos-auth callback protocol is not baked/)
})

test('packaged runtime verifier rejects a wrong-architecture Swift dylib in an x64 app', (context) => {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-arch-'))
  context.after(() => rmSync(fixtureRoot, { recursive: true, force: true }))
  const appPath = createFixture(fixtureRoot, 'x64')
  const arm64FixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-arm64-'))
  context.after(() => rmSync(arm64FixtureRoot, { recursive: true, force: true }))
  const arm64AppPath = createFixture(arm64FixtureRoot, 'arm64')

  const rel = path.join('Contents', 'Resources', 'native', 'macos-native-browser-shell', 'build', 'Release', 'libRadiusNativeTabs.dylib')
  writeFileSync(path.join(appPath, rel), readFileSync(path.join(arm64AppPath, rel)))

  const result = spawnSync(process.execPath, [
    scriptPath, appPath, '--arch', 'x64', '--skip-execute',
  ], { encoding: 'utf8' })

  assert.equal(result.status, 1)
  assert.match(result.stderr, /native\/macos-native-browser-shell\/build\/Release\/libRadiusNativeTabs\.dylib.*\[arm64\].*expected x64/)
})

test('packaged runtime verifier rejects native_browser_shell_bridge.node that dropped libRadiusNativeTabs.dylib', (context) => {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-packaged-dylib-'))
  context.after(() => rmSync(fixtureRoot, { recursive: true, force: true }))
  const appPath = createFixture(fixtureRoot, 'x64')

  const relAddon = path.join('Contents', 'Resources', 'native', 'macos-native-browser-shell', 'build', 'Release', 'native_browser_shell_bridge.node')
  const relPlain = path.join('Contents', 'Resources', 'native', 'macos-dock', 'build', 'Release', 'dock_bridge.node')
  // Overwrite with an x64 Mach-O that has no LC_LOAD_DYLIB for libRadiusNativeTabs.dylib
  writeFileSync(path.join(appPath, relAddon), readFileSync(path.join(appPath, relPlain)))

  const result = spawnSync(process.execPath, [
    scriptPath, appPath, '--arch', 'x64', '--skip-execute',
  ], { encoding: 'utf8' })

  assert.equal(result.status, 1)
  assert.match(result.stderr, /native_browser_shell_bridge\.node.*does not link @rpath\/libRadiusNativeTabs\.dylib/)
})

test('macos-native-browser-shell forwards target_arch and cross-compiles SwiftPM with --triple', () => {
  const bindingGyp = readFileSync(
    path.join(radiusRoot, 'native', 'macos-native-browser-shell', 'binding.gyp'),
    'utf8',
  )
  const buildScript = readFileSync(
    path.join(radiusRoot, 'native', 'macos-native-browser-shell', 'src', 'swift', 'build-for-node.sh'),
    'utf8',
  )

  assert.match(bindingGyp, /build-for-node\.sh",\s*"<\(module_root_dir\)\/build\/swift",\s*"<\(target_arch\)"/)
  assert.match(buildScript, /--triple "\$target_triple"/)
  assert.match(buildScript, /lipo -archs/)
})

function createFixture(root, arch, asarFiles = []) {
  return execFileSync(process.execPath, [
    scriptPath,
    '--make-fixture',
    root,
    '--arch',
    arch,
    ...asarFiles.flatMap((relativePath) => ['--fixture-asar-file', relativePath]),
  ], {
    encoding: 'utf8',
  }).trim()
}
