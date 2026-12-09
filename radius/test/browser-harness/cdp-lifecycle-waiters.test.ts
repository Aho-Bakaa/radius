import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'

import { CdpTransport } from '../../src/main/features/browser-harness/page-session/cdp-transport.ts'

class FakeDebugger extends EventEmitter {
  attached = false
  isAttached(): boolean { return this.attached }
  attach(): void { this.attached = true }
  detach(): void { this.attached = false }
  async sendCommand(): Promise<Record<string, unknown>> { return {} }
}

function makeTransport() {
  const dbg = new FakeDebugger()
  const wc = { id: 1, debugger: dbg, isDestroyed: () => false } as unknown as WebContents
  return { dbg, transport: new CdpTransport(wc) }
}

function pendingWaiters(transport: CdpTransport): number {
  return (transport as unknown as { lifecycleWaiters: Set<unknown> }).lifecycleWaiters.size
}

// Long enough that the test would hang visibly if the waiter were left to its timer.
const LONG_TIMEOUT_MS = 30_000

async function settlesQuickly(promise: Promise<void>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const result = await Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 200) }),
  ])
  clearTimeout(timer)
  return result
}

test('detach() releases pending lifecycle waiters', async () => {
  const { transport } = makeTransport()
  await transport.attach()

  const loadWait = transport.waitForLifecycleOrDelay('load', LONG_TIMEOUT_MS)
  const domWait = transport.waitForLifecycleOrDelay('domcontentloaded', LONG_TIMEOUT_MS)
  assert.equal(pendingWaiters(transport), 2)

  await transport.detach()

  assert.equal(await settlesQuickly(loadWait), true, 'load waiter should resolve on detach')
  assert.equal(await settlesQuickly(domWait), true, 'domcontentloaded waiter should resolve on detach')
  assert.equal(pendingWaiters(transport), 0)
})

test('debugger detach event releases pending lifecycle waiters', async () => {
  const { dbg, transport } = makeTransport()
  await transport.attach()

  const loadWait = transport.waitForLifecycleOrDelay('load', LONG_TIMEOUT_MS)
  assert.equal(pendingWaiters(transport), 1)

  // Chromium-side detach (tab closed, renderer crashed).
  dbg.attached = false
  dbg.emit('detach', {}, 'target closed')

  assert.equal(await settlesQuickly(loadWait), true, 'waiter should resolve on debugger detach')
  assert.equal(pendingWaiters(transport), 0)
})

test('main-frame navigation still keeps waiters pending until the lifecycle event', async () => {
  const { dbg, transport } = makeTransport()
  await transport.attach()

  const loadWait = transport.waitForLifecycleOrDelay('load', LONG_TIMEOUT_MS)
  dbg.emit('message', {}, 'Page.frameStartedLoading', { frameId: 'main-frame' })
  assert.equal(await settlesQuickly(loadWait), false, 'navigation reset must not release the waiter')
  assert.equal(pendingWaiters(transport), 1)

  dbg.emit('message', {}, 'Page.loadEventFired', {})
  assert.equal(await settlesQuickly(loadWait), true)
  assert.equal(pendingWaiters(transport), 0)
})
