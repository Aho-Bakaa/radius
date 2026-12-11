/**
 * Keeps this Mac signed in to Amika as the person signed in to Radius.
 *
 * Radius users have no Amika account. The Radius control plane gives the app a
 * short-lived Amika token scoped to that person's own Macs; it is saved where
 * the Radius CLI's machine support finds it (readable by this user only) and
 * renewed here before it runs out. Nothing is asked for unless this Mac
 * actually reaches a Mac through Amika.
 */

/** Renew once less than this is left, so a connection never starts on a token about to lapse. */
export const AMIKA_TOKEN_RENEW_BEFORE_MS = 20 * 60_000
/** How often a running app looks at whether the token needs renewing. */
export const AMIKA_TOKEN_CHECK_INTERVAL_MS = 5 * 60_000

export type AmikaAccessOutcome =
  /** This Mac reaches nothing through Amika: no token is asked for. */
  | 'idle'
  /** The saved token is good for a while yet. */
  | 'fresh'
  | 'renewed'
  /** Nobody is signed in to Radius: the saved token was removed. */
  | 'signed_out'
  /** The control plane does not offer this (not rolled out to this person, or not set up). */
  | 'unavailable'
  /** Could not renew this time; a token that is still good keeps working. */
  | 'failed'

export interface AmikaAccessDeps {
  /** Asks the control plane for a new token. Rejects with `{ status, code }` when it says no. */
  mint(signal?: AbortSignal): Promise<{ expiresAt: number; token: string }>
  /** True when this Mac reaches at least one Mac through Amika. */
  wanted(): boolean
  /** When the saved token runs out (epoch ms), or null when none is saved. */
  expiry(): number | null
  /** A label for the account signed in to Radius right now, or null when nobody is. */
  account(): Promise<string | null>
  /** The label the saved token was saved under, or null. */
  owner(): string | null
  save(token: { expiresAt: number; owner: string; token: string }): void
  clear(): void
  now?: () => number
  onError?: (error: unknown) => void
}

function failureOf(error: unknown): { code: string; status: number } | null {
  const candidate = error as { code?: unknown; status?: unknown } | null
  return candidate && typeof candidate.status === 'number' && typeof candidate.code === 'string'
    ? { code: candidate.code, status: candidate.status }
    : null
}

/** Signed out of Radius, as opposed to the control plane being unreachable. */
const SIGNED_OUT_CODES = new Set(['workos_token_missing', 'unauthorized', 'session_revoked'])

export function createAmikaAccess(deps: AmikaAccessDeps) {
  const now = deps.now ?? Date.now
  let inFlight: Promise<AmikaAccessOutcome> | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  let stopping: AbortController | null = null
  /** Bumped on every sign-in change, so a request started before it never saves. */
  let generation = 0

  async function refreshOnce(signal?: AbortSignal): Promise<AmikaAccessOutcome> {
    const started = generation
    const account = await deps.account()
    if (account === null) {
      // Signed out: the last account's token must not keep working here.
      if (deps.expiry() !== null) deps.clear()
      return 'signed_out'
    }
    let expiry = deps.expiry()
    if (expiry !== null && deps.owner() !== account) {
      // Another account's token (or one saved before tokens were labelled).
      deps.clear()
      expiry = null
    }
    // A token saved earlier is kept going even after the last Amika Mac is removed and re-added.
    if (!deps.wanted() && expiry === null) return 'idle'
    if (expiry !== null && expiry - now() > AMIKA_TOKEN_RENEW_BEFORE_MS) return 'fresh'
    try {
      const minted = await deps.mint(signal)
      if (signal?.aborted) return 'failed'
      // The account changed while the control plane was answering: this token
      // is for whoever was signed in before, so it is dropped, not saved.
      if (started !== generation || (await deps.account()) !== account) return 'failed'
      deps.save({ expiresAt: minted.expiresAt, owner: account, token: minted.token })
      return 'renewed'
    } catch (error) {
      // Answered for whoever was signed in before: it says nothing about the account now.
      if (started !== generation) return 'failed'
      const failure = failureOf(error)
      if (failure?.status === 401 && SIGNED_OUT_CODES.has(failure.code)) {
        deps.clear()
        return 'signed_out'
      }
      if (failure && (failure.status === 403 || failure.status === 503)) return 'unavailable'
      if (!signal?.aborted) deps.onError?.(error)
      return 'failed'
    }
  }

  /** Renews the token if it is needed and running low. Concurrent callers share one request. */
  function refresh(): Promise<AmikaAccessOutcome> {
    if (!inFlight) {
      const attempt = refreshOnce(stopping?.signal).finally(() => {
        if (inFlight === attempt) inFlight = null
      })
      inFlight = attempt
    }
    return inFlight
  }

  return {
    refresh,
    /**
     * Someone signed in, out, or switched account: drop what the last account
     * left and get the new one its own token. A request already under way is
     * not waited on and never saves.
     */
    accountChanged(): Promise<AmikaAccessOutcome> {
      generation += 1
      inFlight = null
      return refresh()
    },
    /** Renews now, then keeps checking while the app runs. */
    start(): void {
      if (timer) return
      stopping = new AbortController()
      void refresh()
      timer = setInterval(() => { void refresh() }, AMIKA_TOKEN_CHECK_INTERVAL_MS)
      timer.unref?.()
    },
    stop(): void {
      if (timer) clearInterval(timer)
      timer = null
      stopping?.abort()
      stopping = null
    },
  }
}

export type AmikaAccess = ReturnType<typeof createAmikaAccess>
