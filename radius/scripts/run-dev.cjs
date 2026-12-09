#!/usr/bin/env node

// `pnpm dev` launcher. This used to be an inline `sh -c` script in
// package.json, which cannot run on Windows because it has no `sh`.
const { execFileSync, spawn } = require('node:child_process')
const path = require('node:path')

const env = { ...process.env }
delete env.USE_LOCAL_LINK_ELECTRON
delete env.ELECTRON_OVERRIDE_DIST_PATH

const localNodeModules = path.join(process.cwd(), 'node_modules')
env.NODE_PATH = env.NODE_PATH
  ? `${localNodeModules}${path.delimiter}${env.NODE_PATH}`
  : localNodeModules

function runNodeScript(script) {
  try {
    return execFileSync(process.execPath, [script], {
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    }).trim()
  } catch (error) {
    process.exit(error.status ?? 1)
  }
}

env.ELECTRON_EXEC_PATH = runNodeScript('./scripts/resolve-electron-exec-path.cjs')

if (process.platform === 'darwin') {
  env.ELECTRON_OS_CRYPT_APP_NAME = env.ELECTRON_OS_CRYPT_APP_NAME || 'Radius Dev'
  if (!env.BROWSER_SHELL_USER_DATA_DIR) {
    env.BROWSER_SHELL_USER_DATA_DIR = runNodeScript('./scripts/resolve-dev-user-data-dir.cjs')
  }
}

const child = spawn(process.execPath, ['./scripts/run-electron-vite-dev.cjs'], {
  env,
  stdio: 'inherit',
})

// The runner shuts electron-vite down on these signals. Pass them on and wait
// for it, so Ctrl+C does not leave Electron running behind us.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal)
  })
}

child.on('exit', (code, signal) => {
  process.exit(code ?? (signal === 'SIGINT' ? 130 : 143))
})
