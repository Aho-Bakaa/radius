import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  createLoginShellEnvProtocolParser,
  getEnhancedPath,
  getShellEnhancedProcessEnv,
  mergePathValues,
  resetLoginShellEnvCache,
} from '../../src/main/lib/process-env.ts'

/**
 * A stand-in for the user's login shell. It chatters on stdout the way a real
 * rc file does, prepends toolchain directories the GUI process could never
 * know about, records whether it was invoked interactively, and then runs the
 * probe command it was handed.
 */
async function writeFakeShell(options: { shellName: string; extraPath: string }): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'radius-login-shell-'))
  const shellPath = join(directory, options.shellName)
  await writeFile(shellPath, [
    '#!/bin/sh',
    'echo "Last login: some time ago"',
    'interactive=',
    'cmd=',
    'while [ $# -gt 0 ]; do',
    '  case "$1" in',
    '    -i) interactive=1 ;;',
    '    -c) shift; cmd="$1" ;;',
    '  esac',
    '  shift',
    'done',
    `PATH="${options.extraPath}:$PATH"`,
    'export PATH',
    'if [ -n "$interactive" ]; then',
    '  RADIUS_TEST_INTERACTIVE=1',
    '  export RADIUS_TEST_INTERACTIVE',
    'fi',
    'exec /bin/sh -c "$cmd"',
    '',
  ].join('\n'))
  await chmod(shellPath, 0o755)
  return shellPath
}

async function withEnv<T>(
  overrides: Record<string, string>,
  run: () => Promise<T>,
): Promise<T> {
  const previous = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key])
    process.env[key] = value
  }
  resetLoginShellEnvCache()
  try {
    return await run()
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    resetLoginShellEnvCache()
  }
}

function withPlatform<T>(platform: NodeJS.Platform, run: () => T): T {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: platform })
  try {
    return run()
  } finally {
    if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform)
  }
}

test('mergePathValues keeps first occurrence and drops duplicates and blanks', () => {
  withPlatform('darwin', () => {
    assert.equal(
      mergePathValues('/a:/b', '/b:/c', '', undefined, '/a:/d'),
      '/a:/b:/c:/d',
    )
    assert.equal(mergePathValues(undefined, null), '')
  })
})

test('mergePathValues uses the Windows delimiter and keeps drive colons', () => {
  withPlatform('win32', () => {
    assert.equal(
      mergePathValues('C:\\a;C:\\b', 'C:\\b;D:\\c', '', undefined, 'C:\\a'),
      'C:\\a;C:\\b;D:\\c',
    )
  })
})

test('getEnhancedPath adds no POSIX fallback directories on Windows', () => {
  const previousPath = process.env.PATH
  const previousBun = process.env.BUN_INSTALL
  process.env.PATH = 'C:\\x;D:\\y'
  delete process.env.BUN_INSTALL
  try {
    withPlatform('win32', () => {
      const result = getEnhancedPath()
      assert.ok(!result.includes('/opt/homebrew/bin'), `unexpected POSIX fallback in ${result}`)
      assert.equal(result, 'C:\\x;D:\\y')
    })
  } finally {
    if (previousPath === undefined) delete process.env.PATH
    else process.env.PATH = previousPath
    if (previousBun === undefined) delete process.env.BUN_INSTALL
    else process.env.BUN_INSTALL = previousBun
  }
})

test('login shell protocol completes only on its end frame across arbitrary chunks', () => {
  const parser = createLoginShellEnvProtocolParser('frame-start', 'frame-end')

  assert.equal(parser.push('ignored startup chatter\0frame-st'), null)
  assert.equal(parser.push('art\0PATH=/from/shell\0HOME=/users'), null)
  assert.deepEqual(parser.push('/x\0frame-end\0ignored trailing output'), {
    PATH: '/from/shell',
    HOME: '/users/x',
  })
})

test('login shell protocol does not accept a partial payload', () => {
  const parser = createLoginShellEnvProtocolParser('frame-start', 'frame-end')

  assert.equal(parser.push('frame-start\0PATH=/from/shell\0'), null)
})

test('login shell PATH survives the merge instead of being clobbered by process.env', {
  skip: process.platform === 'win32' ? 'POSIX shell probe' : false,
}, async () => {
  const shellPath = await writeFakeShell({
    shellName: 'zsh',
    extraPath: '/fake/nvm/bin:/fake/pnpm/bin',
  })

  const env = await withEnv(
    { SHELL: shellPath, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
    () => getShellEnhancedProcessEnv(),
  )

  const entries = env.PATH?.split(':') ?? []
  // The regression: process.env spread last used to overwrite PATH wholesale,
  // so a GUI launch kept launchd's bare PATH and agents lost every toolchain.
  assert.ok(entries.includes('/fake/nvm/bin'), `expected nvm bin in ${env.PATH}`)
  assert.ok(entries.includes('/fake/pnpm/bin'), `expected pnpm bin in ${env.PATH}`)
  assert.ok(entries.indexOf('/fake/nvm/bin') < entries.indexOf('/usr/bin'))
  // Union, not replace: the process PATH is still reachable.
  assert.ok(entries.includes('/usr/sbin'), `expected process PATH kept in ${env.PATH}`)
  // rc banner text must not leak into any resolved variable.
  assert.ok(!Object.values(env).some((value) => value?.includes('Last login')))
})

test('login shell probe runs interactively so rc-installed toolchains are visible', {
  skip: process.platform === 'win32' ? 'POSIX shell probe' : false,
}, async () => {
  const shellPath = await writeFakeShell({ shellName: 'zsh', extraPath: '/fake/rc/bin' })

  const env = await withEnv(
    { SHELL: shellPath, PATH: '/usr/bin:/bin' },
    () => getShellEnhancedProcessEnv(),
  )

  // zsh sources .zshrc — where nvm and pnpm install themselves — only for
  // interactive shells, so `-i` is what makes node and pnpm resolvable.
  assert.equal(env.RADIUS_TEST_INTERACTIVE, '1')
})

test('an explicit env opts out of the probe and is returned verbatim', {
  skip: process.platform === 'win32' ? 'POSIX shell probe' : false,
}, async () => {
  const shellPath = await writeFakeShell({ shellName: 'zsh', extraPath: '/fake/nvm/bin' })

  const env = await withEnv(
    { SHELL: shellPath, PATH: '/usr/bin:/bin' },
    () => getShellEnhancedProcessEnv({ PATH: '/fixture/bin', FIXTURE: '1' }),
  )

  assert.deepEqual(env, { PATH: '/fixture/bin', FIXTURE: '1' })
})

test('a startup file that backgrounds a daemon does not defeat the probe', {
  skip: process.platform === 'win32' ? 'POSIX shell probe' : false,
}, async () => {
  // ssh-agent / powerlevel10k-gitstatusd pattern: the rc file backgrounds a
  // long-lived process that inherits the shell's descriptors, so `close` is
  // deferred until well past the probe timeout. The explicit end frame must
  // complete the probe without waiting for either process or stream closure.
  const directory = await mkdtemp(join(tmpdir(), 'radius-login-shell-daemon-'))
  const shellPath = join(directory, 'zsh')
  await writeFile(shellPath, [
    '#!/bin/sh',
    'cmd=',
    'while [ $# -gt 0 ]; do',
    '  case "$1" in',
    '    -c) shift; cmd="$1" ;;',
    '  esac',
    '  shift',
    'done',
    'sleep 20 &',
    'PATH="/fake/daemon/bin:$PATH"',
    'export PATH',
    'exec /bin/sh -c "$cmd"',
    '',
  ].join('\n'))
  await chmod(shellPath, 0o755)

  const env = await withEnv(
    { SHELL: shellPath, PATH: '/usr/bin:/bin' },
    () => getShellEnhancedProcessEnv(),
  )

  // The timeout path cannot recover this shell-only entry, so its presence
  // proves the end frame completed the protocol while the pipe remained open.
  assert.ok(
    env.PATH?.split(':').includes('/fake/daemon/bin'),
    `expected the shell toolchain despite the held pipe, got ${env.PATH}`,
  )
})

test('a failed probe still falls back to the Homebrew floor', {
  skip: process.platform === 'win32' ? 'POSIX shell probe' : false,
}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'radius-login-shell-missing-'))

  const env = await withEnv(
    { SHELL: join(directory, 'zsh'), PATH: '/usr/bin:/bin' },
    () => getShellEnhancedProcessEnv(),
  )

  const entries = env.PATH?.split(':') ?? []
  assert.ok(entries.includes('/usr/bin'), `expected process PATH kept in ${env.PATH}`)
  assert.ok(entries.includes('/opt/homebrew/bin'), `expected Homebrew floor in ${env.PATH}`)
})
