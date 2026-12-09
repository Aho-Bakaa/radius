#!/usr/bin/env node

const { spawn } = require('node:child_process')
const path = require('node:path')
const { resolveDevElectronCliArgs } = require('./resolve-dev-electron-cli-args.cjs')

const electronArgs = resolveDevElectronCliArgs()
// On Windows, run electron-vite's own JS entry with Node: Node refuses to
// spawn the .cmd shim without a shell.
function resolveElectronViteEntry() {
  const pkgPath = require.resolve('electron-vite/package.json', { paths: [process.cwd()] })
  return path.join(path.dirname(pkgPath), require(pkgPath).bin['electron-vite'])
}
const electronViteBin = process.platform === 'win32'
  ? resolveElectronViteEntry()
  : path.join(process.cwd(), 'node_modules', '.bin', 'electron-vite')
const args = ['dev']

if (electronArgs.length > 0) {
  args.push('--', ...electronArgs)
}

if (process.env.RADIUS_ELECTRON_VITE_DEV_DRY_RUN === '1') {
  process.stdout.write(JSON.stringify({ command: electronViteBin, args }))
  process.exit(0)
}

const [command, commandArgs] = process.platform === 'win32'
  ? [process.execPath, [electronViteBin, ...args]]
  : [electronViteBin, args]
const child = spawn(command, commandArgs, {
  stdio: 'inherit',
  // Dev rebuilds must not upload release source maps from a token in .env.
  env: { ...process.env, SENTRY_AUTH_TOKEN: '' },
  detached: process.platform !== 'win32',
})

let shutdownSignal = null
let forceExitTimer = null

function signalChildTree(signal) {
  if (process.platform === 'win32') {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal)
    return
  }
  try {
    process.kill(-child.pid, signal)
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error
  }
}

function childProcessGroupIsAlive() {
  if (process.platform === 'win32') return child.exitCode === null && child.signalCode === null
  try {
    process.kill(-child.pid, 0)
    return true
  } catch (error) {
    if (error?.code === 'ESRCH') return false
    throw error
  }
}

function exitAfterChildTreeCloses() {
  if (!childProcessGroupIsAlive()) {
    process.exit(shutdownSignal === 'SIGINT' ? 130 : 143)
    return
  }
  setTimeout(exitAfterChildTreeCloses, 25)
}

function forwardShutdownSignal(signal) {
  if (shutdownSignal) return
  shutdownSignal = signal
  signalChildTree(signal)
  forceExitTimer = setTimeout(() => {
    signalChildTree('SIGKILL')
  }, 5_000)
}

function handleSigint() {
  forwardShutdownSignal('SIGINT')
}

function handleSigterm() {
  forwardShutdownSignal('SIGTERM')
}

function exitWithChildSignal(signal) {
  // Restore the default disposition before propagating a signal that originated
  // in electron-vite. Otherwise our shutdown listener intercepts the self-signal
  // and the runner eventually falls off the event loop with a successful exit.
  process.off('SIGINT', handleSigint)
  process.off('SIGTERM', handleSigterm)
  process.kill(process.pid, signal)
}

// Keep listening after the first signal. A terminal Ctrl+C reaches this runner
// more than once (the foreground process group, plus the forward from its
// parent); `once` would restore the default disposition and let the repeat kill
// the runner before the child tree has closed.
process.on('SIGINT', handleSigint)
process.on('SIGTERM', handleSigterm)

child.on('exit', (code, signal) => {
  if (shutdownSignal) {
    exitAfterChildTreeCloses()
    return
  }
  if (forceExitTimer) clearTimeout(forceExitTimer)
  if (signal) {
    exitWithChildSignal(signal)
    return
  }
  process.exit(code ?? 1)
})

child.on('error', (error) => {
  console.error(error)
  process.exit(1)
})
