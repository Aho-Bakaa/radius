const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const { once } = require('node:events')
const { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const test = require('node:test')

const radiusRoot = path.resolve(__dirname, '../..')
const packageJson = JSON.parse(readFileSync(path.join(radiusRoot, 'package.json'), 'utf8'))
const startRunner = path.join(radiusRoot, 'scripts/run-electron-start.cjs')
const devRunner = path.join(radiusRoot, 'scripts/run-electron-vite-dev.cjs')
const electronPathResolver = path.join(radiusRoot, 'scripts/resolve-electron-exec-path.cjs')
const stdioGuard = path.join(radiusRoot, 'src/main/lib/swallow-stdio-epipe.ts')

async function waitFor(predicate, timeoutMs = 3_000) {
  const startedAt = Date.now()
  while (!predicate()) {
    if (Date.now() - startedAt >= timeoutMs) return false
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return true
}

test('all built-output development launches use the protected Electron runner', () => {
  assert.equal(packageJson.scripts.start, 'node ./scripts/run-electron-start.cjs')
  assert.match(packageJson.scripts['start:fresh'], /pnpm start/)

  const extractLivePath = path.join(radiusRoot, 'scripts/tab-context/extract-live.sh')
  if (existsSync(extractLivePath)) {
    const extractLive = readFileSync(extractLivePath, 'utf8')
    assert.match(extractLive, /pnpm start/)
  }
})

test('the built-output runner isolates macOS development from production Safe Storage', () => {
  const env = {
    ...process.env,
    ELECTRON_CLI_ARGS: '["--remote-debugging-port=9444"]',
    ELECTRON_EXEC_PATH: '/tmp/should-be-removed',
    ELECTRON_OS_CRYPT_APP_NAME: 'Radius',
    ELECTRON_RUN_AS_NODE: '1',
    RADIUS_ELECTRON_START_DRY_RUN: '1',
  }
  delete env.BROWSER_SHELL_USER_DATA_DIR
  delete env.RADIUS_DEV_USE_MOCK_KEYCHAIN

  const result = JSON.parse(execFileSync(process.execPath, [startRunner], {
    cwd: radiusRoot,
    env,
    encoding: 'utf8',
  }))

  assert.match(result.command, /node_modules[/\\]\.bin[/\\]electron(?:\.cmd)?$/)
  assert.equal(result.environment.electronExecPathUnset, true)
  assert.equal(result.environment.electronRunAsNodeUnset, true)

  if (process.platform === 'darwin') {
    assert.deepEqual(result.args, ['.', '--remote-debugging-port=9444', '--use-mock-keychain'])
    assert.equal(result.environment.appName, 'Radius Dev')
    assert.match(result.environment.userDataDir, /Application Support[/\\]Radius Dev/)
    assert.doesNotMatch(result.environment.userDataDir, /Application Support[/\\]Radius(?:[/\\]|$)/)
  } else {
    assert.deepEqual(result.args, ['.', '--remote-debugging-port=9444'])
  }
})

test('the Electron path resolver keeps a first-run download off stdout', (t) => {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-electron-path-resolver-'))
  t.after(() => rmSync(fixtureRoot, { recursive: true, force: true }))
  const scriptsDir = path.join(fixtureRoot, 'scripts')
  const electronDir = path.join(fixtureRoot, 'node_modules', 'electron')
  mkdirSync(scriptsDir, { recursive: true })
  mkdirSync(electronDir, { recursive: true })
  copyFileSync(electronPathResolver, path.join(scriptsDir, 'resolve-electron-exec-path.cjs'))
  // Like the real package: the first require downloads the binary and logs it.
  writeFileSync(path.join(electronDir, 'index.js'), `
const fs = require('node:fs')
const path = require('node:path')
const marker = path.join(__dirname, 'downloaded')
if (!fs.existsSync(marker)) {
  console.log('Downloading Electron binary...')
  fs.writeFileSync(marker, '')
}
module.exports = path.join(__dirname, 'dist', 'Electron')
`)
  const env = { ...process.env }
  delete env.RADIUS_ELECTRON_EXEC_PATH

  const stdout = execFileSync(process.execPath, ['./scripts/resolve-electron-exec-path.cjs'], {
    cwd: fixtureRoot,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })

  // realpath: macOS tmpdir is a symlink, and node resolves the module through it.
  assert.equal(stdout, path.join(realpathSync(electronDir), 'dist', 'Electron'))
})

test('the electron-vite dev runner forwards termination before its inherited terminal closes', async (t) => {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-electron-vite-runner-'))
  const binDir = path.join(fixtureRoot, 'node_modules', '.bin')
  const childPidPath = path.join(fixtureRoot, 'child.pid')
  const childSignalPath = path.join(fixtureRoot, 'child.signal')
  const grandchildPidPath = path.join(fixtureRoot, 'grandchild.pid')
  const grandchildSignalPath = path.join(fixtureRoot, 'grandchild.signal')
  mkdirSync(binDir, { recursive: true })
  const fakeElectronVite = path.join(binDir, process.platform === 'win32' ? 'electron-vite.cmd' : 'electron-vite')
  writeFileSync(fakeElectronVite, `#!/usr/bin/env node
const fs = require('node:fs')
const { spawn } = require('node:child_process')
fs.writeFileSync(process.env.CHILD_PID_PATH, String(process.pid))
spawn(process.execPath, ['-e', \`
  const fs = require('node:fs')
  fs.writeFileSync(process.env.GRANDCHILD_PID_PATH, String(process.pid))
  const stop = (signal) => {
    fs.writeFileSync(process.env.GRANDCHILD_SIGNAL_PATH, signal)
    process.exit(0)
  }
  process.once('SIGINT', () => stop('SIGINT'))
  process.once('SIGTERM', () => stop('SIGTERM'))
  setInterval(() => {}, 1_000)
\`], { env: process.env, stdio: 'ignore' })
const stop = (signal) => {
  fs.writeFileSync(process.env.CHILD_SIGNAL_PATH, signal)
  process.exit(0)
}
process.once('SIGINT', () => stop('SIGINT'))
process.once('SIGTERM', () => stop('SIGTERM'))
setInterval(() => {}, 1_000)
`)
  chmodSync(fakeElectronVite, 0o755)

  const runner = spawn(process.execPath, [devRunner], {
    cwd: fixtureRoot,
    env: {
      ...process.env,
      CHILD_PID_PATH: childPidPath,
      CHILD_SIGNAL_PATH: childSignalPath,
      GRANDCHILD_PID_PATH: grandchildPidPath,
      GRANDCHILD_SIGNAL_PATH: grandchildSignalPath,
      ELECTRON_CLI_ARGS: '[]',
    },
    stdio: 'ignore',
  })
  let childPid = 0
  let grandchildPid = 0
  t.after(() => {
    if (!runner.killed) runner.kill('SIGKILL')
    if (childPid > 0) {
      try { process.kill(childPid, 'SIGKILL') } catch {}
    }
    if (grandchildPid > 0) {
      try { process.kill(grandchildPid, 'SIGKILL') } catch {}
    }
    rmSync(fixtureRoot, { recursive: true, force: true })
  })

  assert.equal(await waitFor(() => existsSync(childPidPath)), true, 'the fake electron-vite child started')
  assert.equal(await waitFor(() => existsSync(grandchildPidPath)), true, 'the fake Electron grandchild started')
  childPid = Number(readFileSync(childPidPath, 'utf8'))
  grandchildPid = Number(readFileSync(grandchildPidPath, 'utf8'))
  runner.kill('SIGTERM')
  await once(runner, 'exit')

  assert.equal(
    await waitFor(() => existsSync(childSignalPath)),
    true,
    'the runner should forward SIGTERM instead of exiting while electron-vite still owns inherited stdio',
  )
  assert.equal(readFileSync(childSignalPath, 'utf8'), 'SIGTERM')
  assert.equal(
    await waitFor(() => existsSync(grandchildSignalPath)),
    true,
    'the runner should signal the entire electron-vite process group, including Electron descendants',
  )
  assert.equal(readFileSync(grandchildSignalPath, 'utf8'), 'SIGTERM')
})

test('the electron-vite dev runner survives a repeated interrupt until its child tree closes', async (t) => {
  if (process.platform === 'win32') {
    t.skip('POSIX signal propagation test')
    return
  }
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-electron-vite-runner-'))
  const binDir = path.join(fixtureRoot, 'node_modules', '.bin')
  const childPidPath = path.join(fixtureRoot, 'child.pid')
  const childSignalPath = path.join(fixtureRoot, 'child.signal')
  mkdirSync(binDir, { recursive: true })
  const fakeElectronVite = path.join(binDir, 'electron-vite')
  // Closes slowly, like Electron quitting, so the repeat lands mid-shutdown.
  writeFileSync(fakeElectronVite, `#!/usr/bin/env node
const fs = require('node:fs')
fs.writeFileSync(process.env.CHILD_PID_PATH, String(process.pid))
process.once('SIGINT', () => {
  fs.writeFileSync(process.env.CHILD_SIGNAL_PATH, 'SIGINT')
  setTimeout(() => process.exit(0), 400)
})
setInterval(() => {}, 1_000)
`)
  chmodSync(fakeElectronVite, 0o755)

  const runner = spawn(process.execPath, [devRunner], {
    cwd: fixtureRoot,
    env: {
      ...process.env,
      CHILD_PID_PATH: childPidPath,
      CHILD_SIGNAL_PATH: childSignalPath,
      ELECTRON_CLI_ARGS: '[]',
    },
    stdio: 'ignore',
  })
  let childPid = 0
  t.after(() => {
    if (!runner.killed) runner.kill('SIGKILL')
    if (childPid > 0) {
      try { process.kill(childPid, 'SIGKILL') } catch {}
    }
    rmSync(fixtureRoot, { recursive: true, force: true })
  })

  assert.equal(await waitFor(() => existsSync(childPidPath)), true, 'the fake electron-vite child started')
  childPid = Number(readFileSync(childPidPath, 'utf8'))
  const exited = once(runner, 'exit')
  // A terminal Ctrl+C reaches the runner from its process group and again from
  // a forwarding parent.
  runner.kill('SIGINT')
  assert.equal(await waitFor(() => existsSync(childSignalPath)), true, 'the first interrupt reaches electron-vite')
  runner.kill('SIGINT')
  const [code, signal] = await exited

  assert.equal(signal, null, 'a repeated interrupt must not kill the runner while its child tree is closing')
  assert.equal(code, 130)
  assert.throws(
    () => process.kill(childPid, 0),
    { code: 'ESRCH' },
    'the runner should outlive electron-vite so nothing is orphaned',
  )
})

test('the electron-vite dev runner preserves a child-initiated termination signal', async (t) => {
  if (process.platform === 'win32') {
    t.skip('POSIX signal propagation test')
    return
  }

  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'radius-electron-vite-child-signal-'))
  const binDir = path.join(fixtureRoot, 'node_modules', '.bin')
  const childReadyPath = path.join(fixtureRoot, 'child.ready')
  mkdirSync(binDir, { recursive: true })
  const fakeElectronVite = path.join(binDir, 'electron-vite')
  writeFileSync(fakeElectronVite, `#!/usr/bin/env node
const fs = require('node:fs')
fs.writeFileSync(process.env.CHILD_READY_PATH, String(process.pid))
setTimeout(() => process.kill(process.pid, 'SIGTERM'), 50)
setInterval(() => {}, 1_000)
`)
  chmodSync(fakeElectronVite, 0o755)

  const runner = spawn(process.execPath, [devRunner], {
    cwd: fixtureRoot,
    env: {
      ...process.env,
      CHILD_READY_PATH: childReadyPath,
      ELECTRON_CLI_ARGS: '[]',
    },
    stdio: 'ignore',
  })
  t.after(() => {
    if (!runner.killed) runner.kill('SIGKILL')
    rmSync(fixtureRoot, { recursive: true, force: true })
  })

  assert.equal(await waitFor(() => existsSync(childReadyPath)), true, 'the fake electron-vite child started')
  const [code, signal] = await once(runner, 'exit')

  assert.equal(code, null)
  assert.equal(signal, 'SIGTERM')
})

test('the main-process stdio guard treats a closed PTY as a normal shutdown condition', () => {
  const source = readFileSync(stdioGuard, 'utf8')
  assert.match(source, /error\.code === 'EPIPE' \|\| error\.code === 'EIO'/)
})

test('dev compiler receives no source-map publishing token while runtime reporting remains configured', {
  skip: process.platform === 'win32',
}, (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'radius-dev-sentry-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bin = path.join(root, 'node_modules', '.bin', 'electron-vite')
  mkdirSync(path.dirname(bin), { recursive: true })
  writeFileSync(bin, `#!/usr/bin/env node
console.log(JSON.stringify({ hasPublishingToken: Boolean(process.env.SENTRY_AUTH_TOKEN), dsn: process.env.SENTRY_DSN }))
`, { mode: 0o755 })
  const output = execFileSync(process.execPath, [devRunner], {
    cwd: root,
    env: { ...process.env, SENTRY_AUTH_TOKEN: 'fixture-token', SENTRY_DSN: 'fixture-dsn',
      RADIUS_ELECTRON_VITE_DEV_DRY_RUN: '', ELECTRON_CLI_ARGS: '[]' },
    encoding: 'utf8',
  })
  assert.deepEqual(JSON.parse(output), { hasPublishingToken: false, dsn: 'fixture-dsn' })
})
