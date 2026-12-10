import type { RadiusAgentHostBrowserHarnessContext } from '@shared/agent-runtime/agent-host-contracts'

import { agentTabsController } from '../agent-tabs/agent-tabs-controller.ts'
import { browserSessions } from '../session/index.ts'
import { rememberedEmailAccounts } from '../workspace/email-account-memory.ts'

import { annotateTabRowsWithSession, tabRowForSessionPage } from './session-tabs.ts'
import { agentTabsUnavailable, normalizeAgentTabSnapshot } from './shared.ts'

/** Lightweight presentation lookup for chat activity rows. Unlike browser_state,
 * this never observes the page, captures a screenshot, or creates a session. */
export function activeTarget(
  context: RadiusAgentHostBrowserHarnessContext | undefined,
): Record<string, unknown> {
  const session = browserSessions.peek(context)
  const activePage = session?.activePage?.isLive() ? session.activePage : null
  if (activePage) {
    return { ok: true, target: tabRowForSessionPage(activePage, true) }
  }

  const current = context?.currentBrowserTab
  return {
    ok: true,
    target: current
      ? {
          browserTabId: current.tabId,
          url: current.url,
          title: current.title,
          ...(current.favicon ? { favicon: current.favicon } : {}),
        }
      : null,
  }
}

/**
 * Backing implementation for the `browser_tabs` tool. The renderer lists the
 * claimable tab strip (chat surfaces excluded at the source); the conversation
 * session overlays durable target identity — which row is the agent-selected
 * target — and contributes pages the strip does not show. Listing never
 * creates pages (`peek`). Falls back to the context's open-tab snapshot when
 * no turn is active.
 */
export async function tabs(
  context: RadiusAgentHostBrowserHarnessContext | undefined,
  input?: unknown,
): Promise<Record<string, unknown>> {
  const includeEmail = input && typeof input === 'object' && 'service' in input && input.service === 'email'
  const accountHints = includeEmail ? { previouslyVerifiedEmailAccounts: rememberedEmailAccounts(context) } : {}
  const visibleTabIds = new Set((context?.visibleBrowserTabs ?? []).map((tab) => String(tab.tabId)))
  const withVisibleFlag = <T extends Record<string, unknown>>(tab: T): T & { visible: boolean } => ({
    ...tab,
    visible: visibleTabIds.has(String(tab.tabId)) || visibleTabIds.has(String(tab.browserTabId)),
  })
  const live = await agentTabsController.list(context)
  if (live.ok && Array.isArray(live.tabs)) {
    const session = browserSessions.peek(context)
    const tabsList = annotateTabRowsWithSession(session, live.tabs.map(normalizeAgentTabSnapshot)).map(withVisibleFlag)
    const current = tabsList.find((tab) => tab.current === true) ?? null
    return {
      ok: true,
      currentBrowserTab: current,
      visibleBrowserTabs: context?.visibleBrowserTabs ?? [],
      browserViewContext: context?.browserViewContext ?? null,
      tabs: tabsList,
      ...accountHints,
    }
  }
  if (!live.ok) {
    if (!agentTabsUnavailable(live)) throw new Error(live.error)
  }

  const currentTabId = context?.currentBrowserTab?.tabId
  const tabsList = (context?.openBrowserTabs ?? [])
    .filter((tab) => tab && typeof tab === 'object')
    .map((tab) => ({
      tabId: String(tab.tabId ?? ''),
      ...(tab.browserTabId !== undefined ? { browserTabId: String(tab.browserTabId) } : {}),
      title: typeof tab.title === 'string' ? tab.title : '',
      url: typeof tab.url === 'string' ? tab.url : '',
      ...(typeof tab.favicon === 'string' && tab.favicon ? { favicon: tab.favicon } : {}),
      current: currentTabId !== undefined && String(tab.tabId) === String(currentTabId),
      visible: visibleTabIds.has(String(tab.tabId)),
    }))
    .filter((tab) => tab.tabId || tab.url)

  return {
    ok: true,
    currentBrowserTab: context?.currentBrowserTab ?? null,
    visibleBrowserTabs: context?.visibleBrowserTabs ?? [],
    browserViewContext: context?.browserViewContext ?? null,
    tabs: tabsList,
    ...accountHints,
  }
}
