import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

import { installBundledAmikaTools } from '@main/lib/remote-macs/amika-tools.ts'

function bundle(root: string, options: { cli?: string; fingerprint?: string; hostdBody?: string } = {}): string {
  const bundled = path.join(root, 'bundled')
  rmSync(bundled, { force: true, recursive: true })
  for (const [folder, name] of [['cli', 'amika'], ['amikad', 'amikad']] as const) {
    mkdirSync(path.join(bundled, folder, 'darwin-arm64'), { recursive: true })
    writeFileSync(path.join(bundled, folder, 'darwin-arm64', name), `#!/bin/sh\necho ${name}-${options.cli ?? '0.29.1'}\n`)
    chmodSync(path.join(bundled, folder, 'darwin-arm64', name), 0o644)
  }
  mkdirSync(path.join(bundled, 'hostd', 'node_modules', 'ws'), { recursive: true })
  writeFileSync(path.join(bundled, 'hostd', 'amika-hostd.mjs'), options.hostdBody ?? 'console.log("hostd")\n')
  writeFileSync(path.join(bundled, 'hostd', 'node_modules', 'ws', 'index.js'), 'module.exports = {}\n')
  writeFileSync(path.join(bundled, 'manifest.json'), JSON.stringify({
    schemaVersion: 1,
    cli: options.cli ?? '0.29.1',
    amikad: '0.5.0',
    hostd: '0.9.1',
    hostdEntry: 'amika-hostd.mjs',
    fingerprint: options.fingerprint ?? 'fp-1',
  }))
  return bundled
}

describe('Amika tools that ship inside the app', () => {
  it('are installed where the Radius CLI and the host daemon run them from, executable, once per version', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'radius-amika-tools-'))
    try {
      const radiusHome = path.join(root, 'home')
      const tools = installBundledAmikaTools({ bundledRoot: bundle(root), radiusHome, platform: 'darwin-arm64' })
      assert.deepEqual(tools, {
        cli: path.join(radiusHome, 'tools/amika/0.29.1/darwin-arm64/amika'),
        amikad: path.join(radiusHome, 'tools/amikad/0.5.0/darwin-arm64/amikad'),
        hostdEntry: path.join(radiusHome, 'tools/amika-hostd/0.9.1/amika-hostd.mjs'),
        versions: { amikad: '0.5.0', cli: '0.29.1', hostd: '0.9.1' },
      })
      assert.equal(statSync(tools!.cli!).mode & 0o111, 0o111)
      assert.equal(statSync(tools!.amikad!).mode & 0o111, 0o111)
      assert.ok(existsSync(path.join(radiusHome, 'tools/amika-hostd/0.9.1/node_modules/ws/index.js')))

      // A second launch copies nothing again.
      const before = statSync(tools!.cli!).mtimeMs
      installBundledAmikaTools({ bundledRoot: path.join(root, 'bundled'), radiusHome, platform: 'darwin-arm64' })
      assert.equal(statSync(tools!.cli!).mtimeMs, before)

      // An app update with a newer CLI adds it beside the old one; a changed daemon replaces its tree.
      const updated = installBundledAmikaTools({
        bundledRoot: bundle(root, { cli: '0.30.0', fingerprint: 'fp-2', hostdBody: 'console.log("hostd v2")\n' }),
        radiusHome,
        platform: 'darwin-arm64',
      })
      assert.equal(updated!.cli, path.join(radiusHome, 'tools/amika/0.30.0/darwin-arm64/amika'))
      assert.ok(existsSync(path.join(radiusHome, 'tools/amika/0.29.1/darwin-arm64/amika')))
      assert.match(readFileSync(updated!.hostdEntry!, 'utf8'), /hostd v2/u)
    } finally {
      rmSync(root, { force: true, recursive: true })
    }
  })

  it('install nothing from an app that carries none, or for a platform it has no build for', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'radius-amika-tools-'))
    try {
      const radiusHome = path.join(root, 'home')
      assert.equal(installBundledAmikaTools({ bundledRoot: path.join(root, 'missing'), radiusHome }), null)
      assert.equal(existsSync(radiusHome), false)

      const other = installBundledAmikaTools({ bundledRoot: bundle(root), radiusHome, platform: 'linux-x64' })
      assert.equal(other!.cli, null)
      assert.equal(other!.amikad, null)
      // The daemon is plain JavaScript: the same on every platform.
      assert.ok(other!.hostdEntry)

      // A manifest that names a version like a path is ignored.
      writeFileSync(path.join(root, 'bundled', 'manifest.json'), JSON.stringify({ cli: '../../x', amikad: '0.5.0', hostd: '0.9.1', hostdEntry: 'amika-hostd.mjs', fingerprint: 'fp' }))
      assert.equal(installBundledAmikaTools({ bundledRoot: path.join(root, 'bundled'), radiusHome }), null)
    } finally {
      rmSync(root, { force: true, recursive: true })
    }
  })
})
