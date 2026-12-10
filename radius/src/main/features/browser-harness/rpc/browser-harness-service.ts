import { observeBrowserTool } from '../telemetry/production.ts'
import type { RadiusAgentHostBrowserHarnessContext } from '@shared/agent-runtime/agent-host-contracts'

import { READ_ONLY_BROWSER_HARNESS_METHODS } from '../operations/browser-harness-constants.ts'
import { browserHarnessOperations } from '../operations/index.ts'
import { resolveBrowserRunActionTraceMode, resolveFailureSnapshotDirForMode } from '../operations/run.ts'
import { browserSessions } from '../session/index.ts'
import { getBrowserPageSession } from '../page-session/index.ts'
import { learnEmailAccount } from '../workspace/email-account-memory.ts'
import { captureFailureSnapshot } from '../user-runtime/failure-snapshot.ts'
import { assertBrowserHarnessControlLeaseActive } from './browser-harness-control-lease.ts'
import { withBrowserCursorActivity } from '../cursor/activity-scope.ts'
import { scheduleAgentBrowserPreview } from '../preview/agent-browser-preview.ts'
import { setBrowserHarnessCursorLabel, updateBrowserHarnessCursorActivity, shouldAnimateBrowserHarnessCursorInput } from '../cursor/browser-harness-cursor.ts'

const EMAIL_ACCOUNT_OBSERVATION_METHODS = new Set(['browser_run', 'browser_observe', 'browser_claim_tab', 'browser_navigate'])

// Tool calls that resolve or inspect a target outside `browser_run`'s own
// cell-level snapshot path; a failure here is captured against the session's
// currently bound page (when it has one) so claim/observe/navigate failures
// are replayable too.
const SNAPSHOT_ON_RPC_ERROR_METHODS = new Set(['browser_claim_tab', 'browser_observe', 'browser_navigate'])

export type BrowserHarnessRpcPayload = {
  method?: string
  params?: {
    input?: unknown
    context?: RadiusAgentHostBrowserHarnessContext
  }
}

class BrowserHarnessService {
  private readonly operations = browserHarnessOperations

  async handleRpc(payload: BrowserHarnessRpcPayload): Promise<unknown> {
    const context = payload.params?.context
    const input = payload.params?.input
    const method = payload.method ?? ''
    return observeBrowserTool(method, context, input, async (admitted) => {
      if (!READ_ONLY_BROWSER_HARNESS_METHODS.has(method)) {
        assertBrowserHarnessControlLeaseActive(context?.controlLease, method || 'browser_harness')
      }
      admitted()
      try {
        const title = input && typeof input === 'object' && 'title' in input && typeof input.title === 'string'
          ? input.title : undefined
        // Nested browser calls may supply a more descriptive title than the
        // outer tool event. Only the start changes it, never input or completion.
        if (title?.trim()) setBrowserHarnessCursorLabel(context?.controlLease, title)
        return await withBrowserCursorActivity((targetId, activity) => {
          // Each input inside one `browser_run` reports here, so the preview
          // keeps up with long scripts instead of updating only when they end.
          scheduleAgentBrowserPreview(context)
          return updateBrowserHarnessCursorActivity(context?.controlLease, targetId, activity, title)
        }, async () => {
          const page = browserSessions.peek(context)?.activePage
          if (page?.isLive()) updateBrowserHarnessCursorActivity(context?.controlLease, page.wc.id, {
            action: method === 'browser_navigate' ? 'navigate' : 'read',
          }, title)
          const result = await this.dispatch(payload, context, input)
          if (EMAIL_ACCOUNT_OBSERVATION_METHODS.has(method)) {
            // A cell can release its page before the call returns.
            const observed = browserSessions.peek(context)?.activePage ?? page
            if (observed?.isLive()) await learnEmailAccount(context, observed.wc)
          }
          return result
        }, () => assertBrowserHarnessControlLeaseActive(context?.controlLease, method || 'browser_harness'),
        shouldAnimateBrowserHarnessCursorInput)
      } catch (error) {
        await this.snapshotRpcFailure(method, context, error)
        throw error
      } finally {
        // Failed calls can still change the page, so refresh the user's view either way.
        scheduleAgentBrowserPreview(context)
      }
    })
  }

  // `full` action-trace mode only: record the bound page at the moment a
  // target-level tool call failed. Best-effort and bounded; the original error
  // is always rethrown unchanged.
  private async snapshotRpcFailure(
    method: string,
    context: RadiusAgentHostBrowserHarnessContext | undefined,
    error: unknown,
  ): Promise<void> {
    if (!SNAPSHOT_ON_RPC_ERROR_METHODS.has(method)) return
    const mode = resolveBrowserRunActionTraceMode()
    const dir = resolveFailureSnapshotDirForMode(mode)
    if (!dir) return
    try {
      const page = browserSessions.for(context).activePage
      if (!page || !page.isLive()) return
      const wc = page.wc
      await captureFailureSnapshot(wc, {
        method,
        reason: 'rpc-error',
        error: error instanceof Error ? error.message : String(error),
        conversationId: context?.identity?.conversationId ?? null,
        turnId: context?.controlLease?.turnId ?? null,
      }, dir, {
        send: (cdpMethod, params) => getBrowserPageSession(wc).send(cdpMethod, params ?? {}),
      })
    } catch {
      // Snapshotting must never change the tool's failure.
    }
  }

  private async dispatch(
    payload: BrowserHarnessRpcPayload,
    context: RadiusAgentHostBrowserHarnessContext | undefined,
    input: unknown,
  ): Promise<unknown> {
    switch (payload.method) {
      case 'browser_active_target':
        return this.operations.activeTarget(context)
      case 'browser_content_blocking_diagnostics':
        return this.contentBlockingDiagnostics(context)
      case 'browser_observe':
        return this.operations.observeBrowser(context, input)
      case 'browser_state':
        return this.operations.getState(context)
      case 'browser_navigate':
        return this.operations.navigate(context, input)
      case 'browser_screenshot':
        return this.operations.screenshot(context, input)
      case 'browser_visible_dom':
        return this.operations.visibleDom(context, input)
      case 'browser_window_capture':
        return this.operations.windowCapture(context, input)
      case 'browser_tabs':
        return this.operations.tabs(context, input)
      case 'browser_claim_tab':
        return this.operations.claimTab(context, input)
      case 'browser_click':
        return this.operations.click(context, input)
      case 'browser_double_click':
        return this.operations.doubleClick(context, input)
      case 'browser_copy':
        return this.operations.copy(context)
      case 'browser_paste':
        return this.operations.paste(context)
      case 'browser_move':
        return this.operations.move(context, input)
      case 'browser_drag':
        return this.operations.drag(context, input)
      case 'browser_type':
        return this.operations.typeText(context, input)
      case 'browser_keypress':
        return this.operations.keypress(context, input)
      case 'browser_scroll':
        return this.operations.scroll(context, input)
      case 'browser_clipboard_read':
        return this.operations.clipboardRead(context)
      case 'browser_clipboard_write':
        return this.operations.clipboardWrite(context, input)
      case 'browser_clipboard_read_text':
        return this.operations.clipboardReadText(context)
      case 'browser_clipboard_write_text':
        return this.operations.clipboardWriteText(context, input)
      case 'browser_dom_click':
        return this.operations.domClick(context, input)
      case 'browser_dom_double_click':
        return this.operations.domDoubleClick(context, input)
      case 'browser_dom_scroll':
        return this.operations.domScroll(context, input)
      case 'browser_dom_keypress':
        return this.operations.keypress(context, input)
      case 'browser_dom_type':
        return this.operations.typeText(context, input)
      case 'browser_wait':
        return this.operations.wait(context, input)
      case 'browser_run':
        return this.operations.runCode(context, input)
      case 'browser_save_skill':
        return this.operations.saveSkill(context, input)
      case 'figma_copy_svg':
        return this.operations.figmaCopySvg(context, input)
      default:
        throw new Error(`Unsupported browser harness method: ${payload.method ?? 'unknown'}`)
    }
  }

  async buildPromptHint(
    context: RadiusAgentHostBrowserHarnessContext | undefined,
    userIntentText?: string,
  ): Promise<string> {
    return this.operations.buildPromptHint(context, userIntentText)
  }

  /**
   * Effective content-blocking state for the active page's session, read back
   * from the fork (prefs as applied, per-URL state, and the request counters).
   * The eval runner records this at task end so "blocking was never active"
   * and "blocking was active but no rule matched" are distinguishable per task;
   * the harness startup log only says the prefs were requested.
   */
  private async contentBlockingDiagnostics(
    context: RadiusAgentHostBrowserHarnessContext | undefined,
  ): Promise<Record<string, unknown>> {
    const session = browserSessions.for(context)
    const { page } = await session.ensureActivePageWithInfo(context, { allowCreate: false })
    const url = page.wc.getURL()
    const electronSession = page.wc.session as typeof page.wc.session & {
      getContentBlockingPrefs?: () => unknown
      getContentBlockingStateForURL?: (url: string) => unknown
      getContentBlockingDiagnostics?: () => unknown
    }
    const read = (label: string, fn: (() => unknown) | undefined): unknown => {
      if (typeof fn !== 'function') return { unsupported: `${label} is not available in this Electron build` }
      try {
        return fn()
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) }
      }
    }
    return {
      ok: true,
      url,
      prefs: read('getContentBlockingPrefs', electronSession.getContentBlockingPrefs?.bind(electronSession)),
      siteState: read('getContentBlockingStateForURL', electronSession.getContentBlockingStateForURL?.bind(electronSession, url)),
      diagnostics: read('getContentBlockingDiagnostics', electronSession.getContentBlockingDiagnostics?.bind(electronSession)),
    }
  }
}

export const browserHarnessService = new BrowserHarnessService()

export function buildBrowserHarnessPromptHint(
  context: RadiusAgentHostBrowserHarnessContext | undefined,
  userIntentText?: string,
): Promise<string> {
  return browserHarnessService.buildPromptHint(context, userIntentText)
}
