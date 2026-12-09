import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { BrowserWindow, screen, webContents } from 'electron'
import { AgentTabsController } from '../../../src/main/features/browser-harness/agent-tabs/agent-tabs-controller'
import {
  registerBrowserHarnessTurn,
  unregisterBrowserHarnessTurn,
} from '../../../src/main/features/browser-harness/rpc/browser-harness-turn-registry'
import type { AgentTabsResponse } from '../../../src/shared/tabs/agent-tabs'

/**
 * Run inside the main process of an already isolated, fresh-profile FULL Radius
 * app. This is a deterministic harness turn, not a model conversation or a
 * native fixture UI. Every mutation uses the real controller -> main-owned
 * service -> Chromium path. The caller owns display validation/capture/teardown.
 * Bundle separately (external electron), then invoke through the main debugger.
 */
export async function runAgentTabsVisibilityScenario(hostId: number, holdMs = 4_000) {
  assert.equal(process.env.RADIUS_S08_CAPTURE, '1', 'fresh-profile capture opt-in required')
  assert.ok(process.env.CODEX_VIRTUAL_DISPLAY_ID, 'isolated display lease required')
  assert.ok(process.env.BROWSER_SHELL_USER_DATA_DIR, 'explicit fresh profile required')
  assert.ok(holdMs >= 1_000 && holdMs <= 10_000)
  const host = webContents.fromId(hostId)
  assert.ok(host && !host.isDestroyed())
  const window = BrowserWindow.fromWebContents(host)
  assert.ok(window && !window.isFocused(), 'capture must not take focus')
  const assertContained = () => {
    const displayId = Number(process.env.CODEX_VIRTUAL_DISPLAY_ID)
    assert.notEqual(displayId, screen.getPrimaryDisplay().id, 'capture display must be non-main')
    const display = screen.getAllDisplays().find(candidate => candidate.id === displayId)
    assert.ok(display, 'display lease expired')
    const bounds = window.getBounds(), target = display.bounds
    assert.ok(bounds.x >= target.x && bounds.y >= target.y &&
      bounds.x + bounds.width <= target.x + target.width &&
      bounds.y + bounds.height <= target.y + target.height, 'app escaped isolated display')
  }
  assertContained()
  const controller = new AgentTabsController()
  const controlLease = { requestId: `s08-${randomUUID()}`, turnId: 'visibility', token: randomUUID() }
  const context = {
    controlLease,
    openBrowserTabs: [],
    // Deterministic harness identity, never loaded from a real conversation.
    identity: { browserTabId: hostId, conversationId: 's08-capture', sessionId: 's08-capture',
      scopeId: 's08-capture', persistenceRootPath: process.env.BROWSER_SHELL_USER_DATA_DIR },
  }
  registerBrowserHarnessTurn(controlLease, host)
  const phases: Array<{ phase: string; response: AgentTabsResponse }> = []
  const checked = (response: AgentTabsResponse) => {
    assert.equal(response.ok, true, JSON.stringify(response))
    return response
  }
  const checkpoint = async (phase: string) => {
    assert.ok(!window.isDestroyed() && !window.isFocused())
    assertContained()
    const response = checked(await controller.list(context))
    phases.push({ phase, response })
    console.info('[s08-agent-tabs-visibility]', JSON.stringify({ phase, response }))
    await delay(holdMs)
  }
  let tabId: string | undefined
  try {
    await checkpoint('before-open')
    const opened = checked(await controller.openOwnedTab(context, {
      url: 'data:text/html,' + encodeURIComponent('<title>S08 Research page</title><h1>S08 Research page</h1><p>Agent tab lifecycle capture</p>'),
      background: true,
      groupTitle: 'S08 Agent research',
    }))
    assert.ok(opened.ok && opened.tab)
    tabId = opened.tab.tabId
    assert.equal(opened.tab.ownership, 'owned')
    await checkpoint('owned-background-tab')
    for (const response of await controller.setControlState(context, 'stale')) checked(response)
    await checkpoint('turn-ended-indicator-cleared')
    for (const response of await controller.setControlState(context, 'active')) checked(response)
    await checkpoint('turn-resumed-indicator-restored')
    checked(await controller.release(context, { tabId, closeOwned: false }))
    await checkpoint('handoff-tab-retained-indicator-cleared')
    const borrowed = checked(await controller.claim(context, { tabId }))
    assert.ok(borrowed.ok && borrowed.tab?.ownership === 'borrowed')
    await checkpoint('retained-user-tab-borrowed')
    for (const response of await controller.releaseOwner(context)) checked(response)
    await checkpoint('owner-cleanup-tab-retained-indicator-cleared')
    return { kind: 'full-radius-deterministic-agent-harness', tabId, phases }
  } finally {
    await controller.releaseOwner(context)
    unregisterBrowserHarnessTurn(controlLease)
  }
}
