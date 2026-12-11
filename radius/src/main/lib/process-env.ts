const FALLBACK_PATH_DIRECTORIES = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin',
]

const LOGIN_SHELL_ENV_FRAME_PREFIX = '__RADIUS_LOGIN_SHELL_ENV__'
// Framed output makes successful probes deterministic; this is only the
// circuit breaker for a startup file that never lets the shell command run.
const LOGIN_SHELL_TIMEOUT_MS = 5_000

/**
 * Join PATH-shaped values into one list, first occurrence wins. Callers pass
 * the most authoritative source first. Entries are split and joined on the
 * platform PATH delimiter (';' on Windows, ':' elsewhere).
 */
export function mergePathValues(...values: (string | undefined | null)[]): string {
  const delimiter = process.platform === 'win32' ? ';' : ':'
  const seen = new Set<string>()
  const merged: string[] = []
  for (const value of values) {
    for (const entry of (value ?? '').split(delimiter)) {
      if (!entry || seen.has(entry)) continue
      seen.add(entry)
      merged.push(entry)
    }
  }
  return merged.join(delimiter)
}

function fallbackPathDirectories(env: NodeJS.ProcessEnv): string {
  if (process.platform === 'win32') return ''
  return mergePathValues(
    env.BUN_INSTALL ? `${env.BUN_INSTALL}/bin` : '',
    ...FALLBACK_PATH_DIRECTORIES,
  )
}

export function getEnhancedPath(): string {
  return mergePathValues(process.env.PATH, fallbackPathDirectories(process.env))
}

export function getBrowserShellGitEnv(): NodeJS.ProcessEnv {
  const keys = [
    'GIT_EXEC_PATH',
    'GIT_TEMPLATE_DIR',
    'GIT_CONFIG_NOSYSTEM',
    'GIT_SSL_CAINFO',
  ]
  const env: NodeJS.ProcessEnv = {}
  for (const key of keys) {
    const value = process.env[key]
    if (value) env[key] = value
  }
  return env
}

/**
 * Incrementally parse the NUL-delimited probe protocol. Completion is an
 * explicit end frame, not a stream close or a guess about how long stdout
 * needs to drain. Environment entries cannot contain NUL, so chunk boundaries
 * and values containing newlines are both unambiguous.
 */
export function createLoginShellEnvProtocolParser(
  startFrame: string,
  endFrame: string,
): { push: (chunk: string) => NodeJS.ProcessEnv | null } {
  let pending = ''
  let started = false
  let completed = false
  const parsed: NodeJS.ProcessEnv = {}

  return {
    push(chunk: string): NodeJS.ProcessEnv | null {
      if (completed) return null
      const records = `${pending}${chunk}`.split('\0')
      pending = records.pop() ?? ''

      for (const record of records) {
        if (!started) {
          if (record === startFrame) started = true
          continue
        }
        if (record === endFrame) {
          completed = true
          return Object.keys(parsed).length > 0 ? parsed : null
        }
        const separatorIndex = record.indexOf('=')
        if (separatorIndex <= 0) continue
        parsed[record.slice(0, separatorIndex)] = record.slice(separatorIndex + 1)
      }
      return null
    },
  }
}

/**
 * zsh and bash only read the rc file that user toolchains install themselves
 * into (`.zshrc` / `.bashrc`) for *interactive* shells — `.zprofile` covers
 * Homebrew, but nvm-managed node and corepack-shimmed pnpm live in the rc file.
 * A login-only probe therefore misses exactly the binaries agents shell out to,
 * which is why the terminal spawns `-il` (see terminal-session.ts).
 */
function loginShellCommandArgs(shellName: string): string[] {
  if (shellName === 'bash' || shellName === 'zsh') return ['-i', '-l', '-c']
  return ['-l', '-c']
}

let loginShellEnvPromise: Promise<NodeJS.ProcessEnv | null> | null = null

async function loadLoginShellEnv(env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv | null> {
  if (process.platform === 'win32') return null
  const [{ randomUUID }, { homedir }, { basename }, { spawn }] = await Promise.all([
    import('node:crypto'),
    import('node:os'),
    import('node:path'),
    import('node:child_process'),
  ])
  const shell = env.SHELL?.trim() || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh')
  const frameId = `${LOGIN_SHELL_ENV_FRAME_PREFIX}${randomUUID()}`
  const startFrame = `${frameId}_START`
  const endFrame = `${frameId}_END`
  const args = [
    ...loginShellCommandArgs(basename(shell)),
    [
      `/usr/bin/printf '%s\\0' '${startFrame}' >&3`,
      '/usr/bin/env -0 >&3',
      `/usr/bin/printf '%s\\0' '${endFrame}' >&3`,
    ].join(' && '),
  ]
  return await new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(shell, args, {
        cwd: homedir(),
        env,
        // There is no tty behind an interactive probe, so keep stdin closed.
        // Shell startup chatter goes to ignored stdout/stderr; fd 3 is a
        // dedicated framed protocol that background daemons do not write to.
        stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
      })
    } catch {
      resolve(null)
      return
    }
    const protocolStream = child.stdio[3]
    const parser = createLoginShellEnvProtocolParser(startFrame, endFrame)
    let settled = false
    const settle = (value: NodeJS.ProcessEnv | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      // Release our read end of the pipe and the process handle so a
      // descendant that inherited fd 3 can't keep this process's event
      // loop pinned for its own lifetime.
      protocolStream?.destroy()
      child.unref()
      resolve(value)
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      settle(null)
    }, LOGIN_SHELL_TIMEOUT_MS)
    timer.unref?.()
    protocolStream?.setEncoding('utf8')
    protocolStream?.on('data', (chunk: string) => {
      const parsed = parser.push(chunk)
      if (parsed) settle(parsed)
    })
    child.once('error', () => settle(null))
    protocolStream?.once('error', () => settle(null))
    // A clean close without an end frame is an incomplete protocol response.
    child.once('close', () => settle(null))
  })
}

/** Test seam: drop the memoized probe so the next call re-runs it. */
export function resetLoginShellEnvCache(): void {
  loginShellEnvPromise = null
}

export async function getShellEnhancedProcessEnv(
  env: NodeJS.ProcessEnv = process.env,
): Promise<NodeJS.ProcessEnv> {
  if (env !== process.env) return { ...env }
  loginShellEnvPromise ??= loadLoginShellEnv(env).catch(() => null)
  const shellEnv = await loginShellEnvPromise
  return {
    ...(shellEnv ?? {}),
    ...env,
    // PATH is the one variable the login shell has to win. A GUI launch
    // inherits launchd's bare `/usr/bin:/bin:/usr/sbin:/sbin`, so spreading
    // `env` last would discard every user-managed toolchain the probe just
    // resolved and leave agents unable to find node, pnpm, eslint, or gh.
    // Union rather than replace so anything Radius injected itself survives,
    // and keep the Homebrew fallbacks as a floor for when the probe fails.
    PATH: mergePathValues(shellEnv?.PATH, env.PATH, fallbackPathDirectories(env)),
  }
}
