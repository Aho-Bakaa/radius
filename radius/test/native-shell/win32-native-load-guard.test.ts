import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

const mainRoot = new URL('../../src/main/', import.meta.url)

function readMain(relativePath: string): string {
  return readFileSync(new URL(relativePath, mainRoot), 'utf8')
}

// The loader needs electron at import time, so it is run in a sandbox with
// recording stand-ins for every dependency that could touch the disk.
function runLoader() {
  const source = readMain('lib/native/load-native-module.ts')
  const executable = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const touched: string[] = []
  const errors: unknown[][] = []
  const dependencies: Record<string, unknown> = {
    fs: { existsSync: (path: string) => { touched.push(`existsSync ${path}`); return true } },
    path: { join },
    electron: { app: { isPackaged: false, getAppPath: () => '/app' } },
  }
  const sandboxRequire = (name: string) => {
    if (name in dependencies) return dependencies[name]
    touched.push(`require ${name}`)
    throw new Error(`Cannot find module '${name}'`)
  }
  const exports = {} as typeof import('../../src/main/lib/native/load-native-module')
  const console = { error: (...args: unknown[]) => { errors.push(args) }, warn: (...args: unknown[]) => { errors.push(args) } }
  vm.runInNewContext(executable, { exports, console, process, require: sandboxRequire })
  return { loadNativeModule: exports.loadNativeModule, touched, errors }
}

function withPlatform<T>(platform: NodeJS.Platform, run: () => T): T {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  try {
    return run()
  } finally {
    if (original) Object.defineProperty(process, 'platform', original)
  }
}

test('shared loader returns null on win32 without touching the disk or logging', () => {
  withPlatform('win32', () => {
    const { loadNativeModule, touched, errors } = runLoader()
    for (const [dir, file] of [
      ['macos-settings', 'macos_settings_bridge.node'],
      ['macos-native-browser-shell', 'native_browser_shell_bridge.node'],
      ['macos-auth-session', 'macos_auth_session_bridge.node'],
      ['macos-worktree-delete-dialog', 'worktree_delete_dialog_bridge.node'],
      ['macos-dock', 'dock_bridge.node'],
    ]) {
      assert.equal(loadNativeModule(dir, file), null)
    }
    assert.deepEqual(touched, [])
    assert.deepEqual(errors, [])
  })
})

test('shared loader still probes the disk on darwin', () => {
  withPlatform('darwin', () => {
    const { loadNativeModule, touched } = runLoader()
    assert.equal(loadNativeModule('macos-dock', 'dock_bridge.node'), null)
    assert.ok(touched.some(entry => entry.startsWith('existsSync ')))
    assert.ok(touched.includes(`require ${join('/app', 'native', 'macos-dock', 'build', 'Release', 'dock_bridge.node')}`))
  })
})
