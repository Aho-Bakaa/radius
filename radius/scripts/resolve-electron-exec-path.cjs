#!/usr/bin/env node

const { spawnSync } = require('node:child_process')
const { accessSync, constants } = require('node:fs')
const { resolve } = require('node:path')

const overridePath = process.env.RADIUS_ELECTRON_EXEC_PATH
if (overridePath) {
  const resolvedOverridePath = resolve(overridePath)
  try {
    accessSync(resolvedOverridePath, constants.X_OK)
  } catch {
    console.error(
      `RADIUS_ELECTRON_EXEC_PATH must point to an executable Electron binary: ${resolvedOverridePath}`,
    )
    process.exit(1)
  }
  process.stdout.write(resolvedOverridePath)
  process.exit(0)
}

// Callers capture stdout as the path. Requiring electron downloads the binary
// when it is missing and logs that to stdout, so trigger it first in a child
// whose stdout is our stderr. The require below then finds the binary in place.
const warmup = spawnSync(process.execPath, ['-e', "require('electron')"], {
  cwd: __dirname,
  stdio: ['ignore', 2, 2],
})
if (warmup.status !== 0) process.exit(warmup.status ?? 1)

const electronPath = require('electron')

process.stdout.write(electronPath)
