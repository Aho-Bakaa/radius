import { execFile } from 'node:child_process'
import { homedir, userInfo } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { buildClaudeEgressEnv, readEgressSessionTokens } from '@main/lib/cloud-agents/egress-env.ts'
import { remoteClaudePreferences } from '@main/lib/remote-macs/preferences.ts'

const execFileAsync = promisify(execFile)

/**
 * Sign-in for a Claude Code process on another Mac. Nothing is stored there:
 * the credential is handed to the process when it starts (on stdin, see
 * remote-spawn.ts) and is gone when it exits.
 *
 * In order:
 * 1. Whatever this Radius already signs Claude Code in with through the
 *    environment (an API key from Settings, a gateway token, an OAuth token).
 * 2. The one-year sign-in for other Macs, made in Settings (the token
 *    `claude setup-token` prints) and kept in this Mac's keychain under
 *    `Radius Remote Claude Code`.
 * 3. When the person allowed it in Settings (or `RADIUS_CLAUDE_REMOTE_LEND_LOGIN=1`),
 *    this Mac's current Claude login access token. It is short-lived and the
 *    refresh token never leaves here.
 */
export const REMOTE_TOKEN_KEYCHAIN_SERVICE = 'Radius Remote Claude Code'
const CLAUDE_LOGIN_KEYCHAIN_SERVICE = 'Claude Code-credentials'

/** Sign-in variables that mean the same thing on any Mac. */
const PORTABLE_AUTH_VARIABLES = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'] as const

export interface RemoteClaudeAuth {
  env: Record<string, string>
  /** `host-login`: nothing is handed over; the other Mac's own Claude Code login is used. */
  source: 'session-environment' | 'cloud-egress-proxy' | 'stored-token' | 'lent-login' | 'host-login'
}

export interface RemoteAuthDependencies {
  /** Reads this user's generic password for a service from this Mac's keychain; null when there is none. */
  readKeychain?: (service: string) => Promise<string | null>
  /** Whether this Mac's own Claude login may be handed over; the setting when omitted. */
  lendSignIn?: () => Promise<boolean>
  now?: () => number
}

export interface StoredRemoteToken {
  token: string
  /** Milliseconds since the epoch; absent for a token pasted in by hand. */
  expiresAt?: number
  /** Milliseconds since the epoch when this Mac saved the token; used to prevent pre-sign-out backfills. */
  savedAt?: number
}

/**
 * The keychain item holds either the bare token (stored by hand with
 * `security add-generic-password`) or what Settings writes: the token with
 * the date it stops working.
 */
export function parseStoredRemoteToken(value: string | null): StoredRemoteToken | null {
  const text = value?.trim()
  if (!text) return null
  if (!text.startsWith('{')) return { token: text }
  try {
    const parsed = JSON.parse(text) as { token?: unknown; expiresAt?: unknown; savedAt?: unknown }
    if (typeof parsed.token !== 'string' || !parsed.token) return null
    return {
      token: parsed.token,
      ...(typeof parsed.expiresAt === 'number' && Number.isFinite(parsed.expiresAt) ? { expiresAt: parsed.expiresAt } : {}),
      ...(typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt) ? { savedAt: parsed.savedAt } : {}),
    }
  } catch {
    return null
  }
}

export function serializeStoredRemoteToken(stored: StoredRemoteToken): string {
  return JSON.stringify(stored)
}

/**
 * Items are looked up by service and account, as Claude Code stores its login:
 * a service can hold entries for other accounts, and the first match by
 * service alone need not be this user's.
 *
 * Null means there is no such item. A keychain that could not be read throws,
 * so a caller about to replace or remove the item can tell the two apart.
 */
export async function readKeychainItem(service: string): Promise<string | null> {
  if (process.platform !== 'darwin') return null
  const account = userInfo().username
  try {
    const { stdout } = await execFileAsync('/usr/bin/security', ['find-generic-password', '-s', service, '-a', account, '-w'], {
      timeout: 10_000,
      maxBuffer: 1024 * 1024,
    })
    return stdout.trim() || null
  } catch (error) {
    // 44 is errSecItemNotFound; anything else (locked, timed out, denied) is not an answer.
    if ((error as { code?: unknown }).code === 44) return null
    throw error
  }
}

/** For choosing a sign-in: an item that cannot be read is the same as none. */
export async function readKeychainPassword(service: string): Promise<string | null> {
  try {
    return await readKeychainItem(service)
  } catch {
    return null
  }
}

function isLocalEndpoint(url: string): boolean {
  try {
    const host = new URL(url).hostname
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  } catch {
    return true
  }
}

function usesDefaultClaudeHome(sessionEnv: NodeJS.ProcessEnv): boolean {
  const configured = sessionEnv.CLAUDE_CONFIG_DIR?.trim()
  return !configured || path.resolve(configured) === path.join(homedir(), '.claude')
}

export async function resolveRemoteClaudeAuth(
  sessionEnv: NodeJS.ProcessEnv,
  processEnv: NodeJS.ProcessEnv = process.env,
  dependencies: RemoteAuthDependencies = {},
): Promise<RemoteClaudeAuth | null> {
  const readKeychain = dependencies.readKeychain ?? readKeychainPassword
  const now = dependencies.now ?? Date.now

  const explicit = processEnv.RADIUS_CLAUDE_REMOTE_OAUTH_TOKEN?.trim()
  if (explicit) return { env: { CLAUDE_CODE_OAUTH_TOKEN: explicit }, source: 'session-environment' }

  // Prefer the short-lived external GCP Egress Gateway session when running in
  // a cloud VM or unattended Amika Mac (raw 365-day tokens never enter the host).
  const egressSession = readEgressSessionTokens(processEnv, now)
  if (egressSession) {
    return { env: buildClaudeEgressEnv(egressSession), source: 'cloud-egress-proxy' }
  }

  const fromSession: Record<string, string> = {}
  for (const name of PORTABLE_AUTH_VARIABLES) {
    const value = sessionEnv[name]?.trim()
    if (value) fromSession[name] = value
  }
  if (Object.keys(fromSession).length > 0) {
    // A gateway on this Mac's loopback is not reachable from another Mac.
    const baseUrl = sessionEnv.ANTHROPIC_BASE_URL?.trim()
    if (baseUrl && isLocalEndpoint(baseUrl)) return null
    if (baseUrl) fromSession.ANTHROPIC_BASE_URL = baseUrl
    return { env: fromSession, source: 'session-environment' }
  }

  const stored = parseStoredRemoteToken(await readKeychain(REMOTE_TOKEN_KEYCHAIN_SERVICE))
  // An expired token would only produce a confusing failure on the other Mac.
  if (stored && (stored.expiresAt === undefined || stored.expiresAt > now() + 60_000)) {
    return { env: { CLAUDE_CODE_OAUTH_TOKEN: stored.token }, source: 'stored-token' }
  }

  const lendSignIn = dependencies.lendSignIn ?? (async () => (await remoteClaudePreferences(processEnv)).lendSignIn)
  if (usesDefaultClaudeHome(sessionEnv) && await lendSignIn()) {
    const login = await readKeychain(CLAUDE_LOGIN_KEYCHAIN_SERVICE)
    if (login) {
      try {
        const parsed = JSON.parse(login) as { claudeAiOauth?: { accessToken?: unknown; expiresAt?: unknown } }
        const token = parsed.claudeAiOauth?.accessToken
        const expiresAt = parsed.claudeAiOauth?.expiresAt
        if (typeof token === 'string' && token && (typeof expiresAt !== 'number' || expiresAt > now() + 60_000)) {
          return { env: { CLAUDE_CODE_OAUTH_TOKEN: token }, source: 'lent-login' }
        }
      } catch {
        // Not the shape Claude Code writes: nothing to lend.
      }
    }
  }
  return null
}

export const REMOTE_AUTH_MISSING_MESSAGE =
  'Claude Code has no sign-in to use on another Mac. Tell the person to open Radius Settings, AI, Other Macs and choose Sign In, or to sign in to Claude Code on that Mac.'

/**
 * Runs on the other Mac: whether Radius's Claude Code there is signed in on
 * its own (`claude auth status`). Prints `signed-in` when it is. Reads no
 * credential and prints none.
 */
export const HOST_LOGIN_CHECK_SCRIPT = [
  'version=$1; relative=$2;',
  'case "$(uname -m)" in arm64) arch=arm64 ;; x86_64) arch=x64 ;; *) arch=$(uname -m) ;; esac;',
  'claude="${RADIUS_AGENT_RUNTIME_ROOT:-$HOME/.radius/agent-runtimes}/claude-code/$version/darwin-$arch/$relative";',
  '[ -x "$claude" ] || exit 127;',
  'unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN CLAUDE_CODE_OAUTH_TOKEN CLAUDE_CONFIG_DIR;',
  '"$claude" auth status --json 2>/dev/null | grep -Eq \'"loggedIn"[[:space:]]*:[[:space:]]*true\' && echo signed-in',
].join(' ')
