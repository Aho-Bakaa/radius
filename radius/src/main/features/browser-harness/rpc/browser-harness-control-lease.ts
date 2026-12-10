import { randomUUID } from 'node:crypto'

import type { RadiusAgentHostBrowserHarnessControlLease } from '@shared/agent-runtime/agent-host-contracts'

export const BROWSER_HARNESS_CONTROL_LEASE_GRACE_MS = 20_000

export type BrowserHarnessControlLeaseState = 'active' | 'stale' | 'user-takeover'

type BrowserHarnessControlLeaseRecord = {
  requestId: string
  turnId: string
  token: string
  lastRefreshAt: number
  state: BrowserHarnessControlLeaseState
  provider?: string
  profileId?: string | null
}

// A stale lease remains addressable while its turn is active so an authorized
// chat subscription can reactivate it. Turn disposal synchronously releases
// and deletes the record, keeping the map bounded by live turns/sessions.
const leasesByKey = new Map<string, BrowserHarnessControlLeaseRecord>()

function leaseKey(lease: Pick<RadiusAgentHostBrowserHarnessControlLease, 'requestId' | 'turnId'>): string {
  return `${lease.requestId}:${lease.turnId}`
}

function isLeaseRecordExpired(record: BrowserHarnessControlLeaseRecord, now: number): boolean {
  return now - record.lastRefreshAt > BROWSER_HARNESS_CONTROL_LEASE_GRACE_MS
}

function getLeaseRecord(
  lease: RadiusAgentHostBrowserHarnessControlLease | undefined,
): BrowserHarnessControlLeaseRecord | null {
  if (!lease?.requestId || !lease.turnId || !lease.token) return null
  const record = leasesByKey.get(leaseKey(lease))
  if (!record || record.token !== lease.token) return null
  return record
}

export function createBrowserHarnessControlLease(input: {
  requestId: string
  turnId: string
  now?: number
  provider?: string
  profileId?: string | null
}): RadiusAgentHostBrowserHarnessControlLease {
  const now = input.now ?? Date.now()
  const lease: RadiusAgentHostBrowserHarnessControlLease = {
    requestId: input.requestId,
    turnId: input.turnId,
    token: randomUUID(),
  }
  leasesByKey.set(leaseKey(lease), {
    ...lease,
    lastRefreshAt: now,
    state: 'active',
    provider: input.provider,
    profileId: input.profileId,
  })
  return lease
}

export function refreshBrowserHarnessControlLease(
  lease: RadiusAgentHostBrowserHarnessControlLease | undefined,
  now = Date.now(),
): boolean {
  const record = getLeaseRecord(lease)
  if (!record || record.state !== 'active' || isLeaseRecordExpired(record, now)) return false
  record.lastRefreshAt = now
  return true
}

/**
 * Reactivate a stale lease after Radius has authenticated a new chat
 * subscription for the lease's still-running turn. Browser tool RPC calls must
 * never call this directly: stale leases remain fail-closed until the chat
 * surface reconnects through the trusted main-process subscription path.
 */
export function reactivateBrowserHarnessControlLease(
  lease: RadiusAgentHostBrowserHarnessControlLease | undefined,
  now = Date.now(),
): boolean {
  const record = getLeaseRecord(lease)
  if (!record || record.state === 'user-takeover') return false
  record.state = 'active'
  record.lastRefreshAt = now
  return true
}

export function deactivateBrowserHarnessControlLease(
  lease: RadiusAgentHostBrowserHarnessControlLease | undefined,
): boolean {
  const record = getLeaseRecord(lease)
  if (!record || record.state === 'user-takeover') return false
  record.state = 'stale'
  return true
}

/** Sticky until turn disposal: reconnect/refresh cannot undo a user's takeover. */
export function takeOverBrowserHarnessControlLease(
  lease: RadiusAgentHostBrowserHarnessControlLease | undefined,
): boolean {
  const record = getLeaseRecord(lease)
  if (!record) return false
  record.state = 'user-takeover'
  return true
}

export function releaseBrowserHarnessControlLease(
  lease: RadiusAgentHostBrowserHarnessControlLease | undefined,
  _now = Date.now(),
): void {
  const record = getLeaseRecord(lease)
  if (!record) return
  leasesByKey.delete(leaseKey(record))
}

export function isBrowserHarnessControlLeaseActive(
  lease: RadiusAgentHostBrowserHarnessControlLease | undefined,
  now = Date.now(),
): boolean {
  const record = getLeaseRecord(lease)
  return Boolean(record && record.state === 'active' && !isLeaseRecordExpired(record, now))
}

export function assertBrowserHarnessControlLeaseActive(
  lease: RadiusAgentHostBrowserHarnessControlLease | undefined,
  method: string,
  now = Date.now(),
): void {
  if (isBrowserHarnessControlLeaseActive(lease, now)) return
  if (getLeaseRecord(lease)?.state === 'user-takeover') {
    throw new Error('The user took control of the browser. Browser interaction is disabled for this turn. Stop interacting with the page and wait for the user to resume the task.')
  }
  throw new Error(
    `${method} requires an active visible chat connection. Reopen the chat so Radius can resume the turn before continuing browser actions.`,
  )
}

export function forgetBrowserHarnessControlLeaseForTest(
  lease: RadiusAgentHostBrowserHarnessControlLease,
): void {
  leasesByKey.delete(leaseKey(lease))
}

/** True when this Radius process is an eval-harness worker (INSPECTOR_AGENT_HARNESS=1). */
export function isAgentHarnessMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.INSPECTOR_AGENT_HARNESS === '1'
}

/**
 * Whether a heartbeat timeout should keep the lease alive instead of expiring
 * it. In harness mode there is no human whose closed chat the timeout would be
 * protecting; a missed heartbeat means the renderer was starved. Holding is
 * bounded by the host window: once it is gone, the lease expires as usual.
 */
export function shouldHoldBrowserControlOnHeartbeatTimeout(input: { harnessMode: boolean; hostAlive: boolean }): boolean {
  return input.harnessMode && input.hostAlive
}

/** Read trusted host metadata, never an agent-supplied provider field. */
export function browserHarnessLeaseProvider(lease: RadiusAgentHostBrowserHarnessControlLease | undefined): string | undefined {
  return getLeaseRecord(lease)?.provider
}

/** The profile bound by the host when it created the turn, never an RPC override. */
export function activeBrowserHarnessLeaseProfileId(
  lease: RadiusAgentHostBrowserHarnessControlLease | undefined,
  now = Date.now(),
): string | null {
  const record = getLeaseRecord(lease)
  if (!record || record.state !== 'active' || isLeaseRecordExpired(record, now)) return null
  return record.profileId ?? null
}
