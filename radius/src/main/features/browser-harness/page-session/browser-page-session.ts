import { recordBrowserMetric } from '../telemetry/scope.ts'
import type { Rectangle, WebContents } from 'electron'
import type { AgentHarnessRecordingGeometry } from '@shared/browser-harness/agent-harness-contracts'

import { RecordingGeometryHistory } from './recording-geometry-history.ts'
import { assertBrowserOperationActive } from './operation-scope.ts'
import { runSettleLoop } from './settle-loop.ts'


import { CdpTransport } from './cdp-transport.ts'
import type { NetworkBuffer } from './network-buffer.ts'
import { readOrNativeDialog } from '../../dialogs/javascript-dialog-registry.ts'
import {
  boxFromModel,
  numberFrom,
  valueRecord,
  type CdpResult,
} from './cdp-utils.ts'
import { HelperWorld, type EvaluatePageFunctionOptions } from './helper-world.ts'
import { announceSyntheticKeyInput } from './synthetic-input-announcer.ts'
import { recordSyntheticKey } from './synthetic-key-log.ts'
import { pressKeyForAgent } from './agent-keypress.ts'
import { BROWSER_HARNESS_SYNTHETIC_KEY_HOLD_MAX_MS } from '@shared/browser-harness/synthetic-input-contracts'
import {
  dispatchDoubleClick,
  dispatchDrag,
  dispatchKeypress,
  dispatchMouseClick,
  dispatchMouseButton,
  dispatchMouseMove,
  type MouseButtonEventInput,
  dispatchWheel,
  insertText,
} from './input-dispatch.ts'
import { scaleInputParams, type ViewportEmulationParams } from './viewport-emulation.ts'
import type {
  BrowserPageAxSnapshot,
  BrowserPageClickInput,
  BrowserPageDragInput,
  BrowserPageInputModifiers,
  BrowserPageInspectOptions,
  BrowserPageKeypressInput,
  BrowserPageLocatorDescriptor,
  BrowserPageMouseButton,
  BrowserPageLocatorHooks,
  BrowserPageLocatorReadReview,
  BrowserPagePoint,
  BrowserPageScreenshotOptions,
  BrowserPageScreenshotResult,
  BrowserPageScrollInput,
  BrowserPageViewport,
} from './types.ts'

/** How long check()/uncheck() waits for the control's state to flip after the click. */
const CHECK_STATE_SETTLE_MS = 500
const CHECK_STATE_POLL_MS = 50
// Obstructed-action recovery: after dismissing (or hiding) the overlay the
// engine waits this long for the original target to become hittable again.
const OVERLAY_RECOVERY_SETTLE_MS = 1_500
const OVERLAY_RECOVERY_MIN_SETTLE_MS = 250
const OVERLAY_RECOVERY_POLL_MS = 100
/** How long a frame action waits for an out-of-process frame's session to register after attach. */
const OOPIF_ATTACH_WAIT_MS = 3_000
/** Frame-scoped misses on a still-loading / not-yet-attached frame are retried within this budget. */
const FRAME_SETTLE_DEFAULT_MS = 5_000
const FRAME_SETTLE_POLL_MS = 150
// Longest a single attempt may spend in the in-page settle loop for a
// frame-scoped locator; the outer loop re-resolves the frame chain between attempts.
const FRAME_ATTEMPT_SETTLE_MS = 600

/**
 * Every device-metrics override this session sends keeps the native view at
 * its real size. Chromium's browser-side handler otherwise resizes the
 * RenderWidgetHostView to width×height (WebContentsImpl::SetDeviceEmulationSize),
 * and a borrowed tab's view sits beside the docked chat view: the letterbox
 * override made the chat transcript go blank, and the 1280×900 screenshot
 * override flashed the page across the whole window (dev, Sep 29 2026).
 * Blink still applies the layout viewport and scale; `captureBeyondViewport`
 * screenshots still render the full emulated layout. Callers may opt out.
 */
function withViewportOverrideDefaults(params: ViewportEmulationParams): ViewportEmulationParams {
  return { dontSetVisibleSize: true, ...params }
}

// A cross-origin frame's helper measures in that frame's own coordinates: move
// the boxes to the top-level viewport and drop the frame's viewport, which is
// not the one the recording shows.
function formatAxSnapshotRecord(record: Record<string, unknown>): BrowserPageAxSnapshot {
  return {
    text: typeof record.text === 'string' ? record.text : '',
    truncated: record.truncated === true,
    nodeCount: Number(record.nodeCount) || 0,
    refCount: Number(record.refCount) || 0,
    lineCount: Number(record.lineCount) || 0,
    maxChars: Number(record.maxChars) || 0,
    mode: record.mode === 'diff' ? 'diff' : 'full',
    changed: typeof record.changed === 'number' ? record.changed : null,
    budgetExceeded: record.budgetExceeded === true,
    elapsedMs: Number(record.elapsedMs) || 0,
    empty: record.empty === true,
  }
}

function frameReadReview(review: BrowserPageLocatorReadReview, offsetX: number, offsetY: number): BrowserPageLocatorReadReview {
  return {
    read: {
      ...review.read,
      matches: review.read.matches.map((match) => ({
        ...match,
        rect: match.rect ? { ...match.rect, x: match.rect.x + offsetX, y: match.rect.y + offsetY } : null,
      })),
    },
  }
}

function isFrameScopedMiss(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false
  const record = result as { ok?: unknown; error?: unknown; matchCount?: unknown }
  if (record.ok !== false) return false
  const error = typeof record.error === 'string' ? record.error : ''
  return error.indexOf('element not found') === 0 || record.matchCount === 0
}

/**
 * Orchestrates the page-level API the rest of browser-harness depends on.
 * Composition rather than inheritance:
 *
 *   - `CdpTransport` owns the raw DevTools Protocol session lifecycle.
 *   - `HelperWorld` owns the RadiusBrowserHarness isolated-world bridge and
 *     `Runtime.evaluate` retries.
 *   - This class adds the page-domain methods (observe, locator actions,
 *     screenshots, native input dispatch, viewport).
 *
 * One instance is cached per WebContents id; see `getBrowserPageSession`.
 */
export class BrowserPageSession {
  private readonly transport: CdpTransport
  private readonly helper: HelperWorld
  private readonly wc: WebContents
  /**
   * The device-metrics override currently owned by the harness (background
   * 1440×900 for hidden pages, or the scaled desktop letterbox for narrow
   * panes). Kept here so temporary overrides (screenshots) can restore it and
   * so input dispatch knows the CSS→widget scale.
   */
  private viewportEmulation: { params: ViewportEmulationParams; inputScale: number } | null = null
  private viewportRevision = 0
  private viewportChangedAtMs = 0
  private viewportUpdatesInFlight = 0
  private viewportGeometryValid = true
  private recordingZoomFactor = 1
  readonly recordingGeometryHistory = new RecordingGeometryHistory()

  constructor(wc: WebContents) {
    this.wc = wc
    // The transport's hooks fire *after* the helper is constructed, so the
    // closures below safely capture `this.helper` even though TS cannot know
    // it yet (assigned on the next line).
    this.transport = new CdpTransport(wc, {
      onMainFrameReset: () => this.helper?.onMainFrameReset(),
      onMainExecutionContextDestroyed: () => this.helper?.onMainExecutionContextDestroyed(),
      onDetach: () => {
        this.helper?.onDetach()
        // Chromium may discard emulation when this debugger session detaches.
        // Do not keep advertising the old transform to a concurrent recorder.
        this.viewportGeometryValid = false
        this.viewportRevision++
        this.viewportChangedAtMs = Date.now()
        this.recordingGeometryHistory.record(this.recordingGeometry)
      },
      onAttachedTarget: (sessionId) => this.helper
        ? this.helper.ensureHelperInstalled(sessionId)
        : Promise.resolve(),
    })
    this.helper = new HelperWorld(this.transport)
    this.viewportChangedAtMs = Date.now()
    this.recordingGeometryHistory.record(this.recordingGeometry)
  }

  async send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<unknown> {
    return this.transport.send(method, params, sessionId)
  }

  async sendJson(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<CdpResult> {
    return this.transport.sendJson(method, params, sessionId)
  }

  async attach(): Promise<void> {
    return this.transport.attach()
  }

  async detach(): Promise<void> {
    return this.transport.detach()
  }

  /**
   * The tab's buffered data responses; null unless RADIUS_BROWSER_NETWORK_BUFFER=1.
   * It fills only between acquireNetworkCollection() and its release.
   */
  get networkBuffer(): NetworkBuffer | null {
    return this.transport.networkBuffer
  }

  /** See CdpTransport.acquireNetworkCollection. */
  acquireNetworkCollection(): Promise<() => Promise<void>> {
    return this.transport.acquireNetworkCollection()
  }

  async ensureReady(): Promise<void> {
    await this.transport.attach()
    await this.helper.ensureHelperInstalled()
    await this.helper.ensureMainWorldContext()
  }

  async evaluatePageFunction(
    source: string | ((...args: never[]) => unknown),
    args: unknown[] = [],
    options: EvaluatePageFunctionOptions = {},
  ): Promise<unknown> {
    return this.helper.evaluatePageFunction(source, args, options)
  }

  async waitForLoadState(
    state: 'load' | 'domcontentloaded' = 'load',
    timeoutMs = 5_000,
    pollIntervalMs = 100,
  ): Promise<void> {
    await this.transport.attach()
    const lifecycleState = state === 'domcontentloaded' ? 'domcontentloaded' : 'load'
    const startedAt = Date.now()
    while (true) {
      if (this.transport.hasLifecycleState(lifecycleState)) return
      const readyState = await this.evaluatePageFunction('document.readyState', [], { world: 'main', readonly: false }).catch((error: unknown) => {
        // A closed tab never loads: fail now instead of polling out the whole
        // timeout and reporting it as a slow page. Other evaluate errors (a
        // context torn down mid-navigation, a crashed renderer that can be
        // reattached) are still treated as "not ready yet".
        if (this.wc.isDestroyed()) {
          throw new Error(`waitForLoadState: the page was closed before it reached '${state}'.`, { cause: error })
        }
        return ''
      })
      if (state === 'domcontentloaded' && (readyState === 'interactive' || readyState === 'complete')) return
      if (state === 'load' && readyState === 'complete') return
      if (Date.now() - startedAt > timeoutMs) {
        throw new Error(`waitForLoadState timed out after ${timeoutMs}ms.`)
      }
      const remaining = Math.max(0, timeoutMs - (Date.now() - startedAt))
      await this.transport.waitForLifecycleOrDelay(lifecycleState, Math.min(pollIntervalMs, remaining))
    }
  }

  async getViewport(): Promise<BrowserPageViewport> {
    const cdpViewport = await this.getViewportViaCdp().catch(() => null)
    if (cdpViewport) return cdpViewport
    const value = await this.helper.callHelper('viewport', [])
    const record = valueRecord(value)
    return {
      width: Number(record.width) || 0,
      height: Number(record.height) || 0,
      deviceScaleFactor: Number(record.deviceScaleFactor) || 1,
      scrollX: Number(record.scrollX) || 0,
      scrollY: Number(record.scrollY) || 0,
    }
  }

  async observe(
    maxTextChars = 4_000,
    axMaxChars = 16_000,
    options: { preserveAxBaseline?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    return this.observeIncludingNative(() => this.helper.callHelper('observe', [maxTextChars, axMaxChars, options]))
  }

  /** Accessibility-tree snapshot with `[ref=eN]` handles; `root` scopes to one ref. */
  async axSnapshot(options: { maxChars?: number; root?: string; mode?: 'full' | 'diff' | 'auto'; budgetMs?: number } = {}): Promise<BrowserPageAxSnapshot> {
    const record = valueRecord(await readOrNativeDialog(this.wc.id,
      () => this.helper.callHelper('axSnapshot', [options]), (native) => native.ax))
    return formatAxSnapshotRecord(record)
  }

  /**
   * Accessibility-tree snapshot scoped inside a same-origin or cross-origin
   * iframe chain (e.g. `frameLocator('#sbox-iframe').frameLocator('iframe[name="frameEditor"]').ax.get()`).
   */
  async axSnapshotInFrame(
    frameSelectors: string[],
    options: { maxChars?: number; root?: string; mode?: 'full' | 'diff' | 'auto'; budgetMs?: number } = {},
  ): Promise<BrowserPageAxSnapshot> {
    if (!frameSelectors.length) return this.axSnapshot(options)
    const target = await this.resolveOopifTarget({ kind: 'css', value: 'body', frameSelectors }).catch(() => null)
    const outerFrameSelectors = target
      ? frameSelectors.slice(0, frameSelectors.length - (target.remainingFrameSelectors?.length ?? 0))
      : []
    const framePayload = target
      ? {
          ...options,
          outerFrameSelectors,
          ...(target.remainingFrameSelectors?.length ? { frameSelectors: target.remainingFrameSelectors } : {}),
        }
      : { ...options, frameSelectors }
    const record = valueRecord(
      target
        ? await this.helper.callHelperInFrame(target.sessionId, target.frameId, 'axSnapshot', [framePayload])
        : await this.helper.callHelper('axSnapshot', [framePayload]),
    )
    return formatAxSnapshotRecord(record)
  }

  /** Lean page snapshot (top controls, focus, dialogs) for post-action deltas. */
  async compactObserve(): Promise<Record<string, unknown>> {
    return this.observeIncludingNative(() => this.helper.callHelper('compactObserve', []))
  }

  /** Page-observed state: URL params, applied filters, result count (see helper pageFacts). */
  async pageFacts(): Promise<Record<string, unknown>> {
    return this.observeIncludingNative(() => this.helper.callHelper('pageFacts', []))
  }

  private async observeIncludingNative(read: () => Promise<unknown>): Promise<Record<string, unknown>> {
    return valueRecord(await readOrNativeDialog(this.wc.id, read,
      (native) => ({ ...native, url: this.wc.getURL(), title: this.wc.getTitle() })))
  }

  /** Visible links matching text/href substrings, with locators. */
  async findLinks(query: { text?: string; href?: string }, limit?: number): Promise<unknown[]> {
    const result = await this.helper.callHelper('findLinks', [query ?? {}, limit ?? 50])
    return Array.isArray(result) ? result : []
  }

  /** Visible elements whose text contains the query, with locators. */
  async searchText(query: string, limit?: number): Promise<unknown[]> {
    const result = await this.helper.callHelper('searchText', [query, limit ?? 30])
    return Array.isArray(result) ? result : []
  }

  /** Parse an HTML string (e.g. fetched markup) into { title, links, text }. */
  async parseHtml(html: string): Promise<Record<string, unknown>> {
    return valueRecord(await this.helper.callHelper('parseHtml', [html]))
  }

  async inspectPage(options: BrowserPageInspectOptions): Promise<Record<string, unknown>> {
    return valueRecord(await this.helper.callHelper('inspectPage', [options]))
  }

  /**
   * `hooks` are notifications for people watching or reviewing the run; the
   * action never waits on them and its result is unaffected. A frame-scoped
   * retry may report more than once.
   */
  async performLocatorAction(
    descriptor: BrowserPageLocatorDescriptor,
    action: string,
    payload: Record<string, unknown> = {},
    hooks: BrowserPageLocatorHooks = {},
  ): Promise<unknown> {
    if (!descriptor.frameSelectors?.length) return this.performLocatorActionOnce(descriptor, action, payload, hooks)
    // Frame-scoped locators: a miss while the frame's document is still the
    // initial about:blank / loading, or while its cross-site document has not
    // yet attached as an out-of-process session, is not final. Re-resolve the
    // frame chain and retry within the settle budget; a genuine miss in a
    // settled frame still fails fast.
    const budgetMs = Math.max(0, Number(payload.settleTimeoutMs) || 0) || FRAME_SETTLE_DEFAULT_MS
    const deadline = Date.now() + budgetMs
    const hasSettleBudget = Math.max(0, Number(payload.settleTimeoutMs) || 0) > 0
    while (true) {
      // Each attempt resolves the frame chain anew (same-process placeholder →
      // out-of-process session once the cross-site document commits), so the
      // in-page settle loop must not swallow the whole budget on one attempt:
      // a frame-scoped miss inside the first attempt would otherwise poll the
      // placeholder for 5 s and leave this loop nothing to retry with
      // (H9-iframe-below-fold-cross-site, 5/5 failures before this cap).
      const remainingMs = Math.max(0, deadline - Date.now())
      const attemptPayload = hasSettleBudget
        ? { ...payload, settleTimeoutMs: Math.min(remainingMs, FRAME_ATTEMPT_SETTLE_MS) }
        : payload
      const result = await this.performLocatorActionOnce(descriptor, action, attemptPayload, hooks)
      if (!isFrameScopedMiss(result) || Date.now() >= deadline) return result
      // `frameScopeState` is an action of the in-page performLocatorAction
      // dispatcher (same entry point as the locator actions), not a top-level
      // helper method.
      const state = valueRecord(
        await this.helper
          .callHelper('performLocatorAction', [descriptor, 'frameScopeState', { frameSelectors: descriptor.frameSelectors }])
          .catch(() => null),
      )
      const pending = Number(state.pending) || 0
      const opaque = Number(state.opaque) || 0
      if (pending === 0 && opaque === 0) return result
      await new Promise((resolve) => setTimeout(resolve, FRAME_SETTLE_POLL_MS))
    }
  }

  private async performLocatorActionOnce(
    descriptor: BrowserPageLocatorDescriptor,
    action: string,
    payload: Record<string, unknown> = {},
    hooks: BrowserPageLocatorHooks = {},
  ): Promise<unknown> {
    assertBrowserOperationActive()
    const { onPoint, onRead } = hooks
    const settleBudget = Math.max(0, Number(payload.settleTimeoutMs) || 0)
    const deadline = Date.now() + settleBudget
    // A cross-origin iframe's DOM lives in its own CDP session, invisible to the
    // main isolated world. When the locator crosses such a boundary, resolve the
    // frame chain over CDP and run the in-page helper inside the deepest frame's
    // isolated world; `offset` translates that frame's coordinates to top-level.
    // `target` is null for same-origin chains (and chains we can't resolve at the
    // CDP layer), which keep running entirely in the main isolated world.
    const target = descriptor.frameSelectors?.length
      ? await this.resolveOopifTarget(descriptor).catch(() => null)
      : null
    const rawHelper = async (helperAction: string, helperPayload = payload): Promise<unknown> => {
      const targetDescriptor = target
        ? {
            ...descriptor,
            frameSelectors: target.remainingFrameSelectors?.length ? target.remainingFrameSelectors : undefined,
          }
        : descriptor
      const args = [targetDescriptor, helperAction, { ...helperPayload, __telemetry: true }]
      const reply = target
        ? await this.helper.callHelperInFrame(target.sessionId, target.frameId, 'performLocatorAction', args)
        : await this.helper.callHelper('performLocatorAction', args)
      // Older helper versions / fixtures can still return a plain value.
      if (!reply || typeof reply !== 'object' || !('__radiusTelemetry' in reply)) return reply
      const { __radiusTelemetry, value } = reply as { __radiusTelemetry?: { attempts?: number; succeeded?: number }; value?: unknown }
      const attempts = __radiusTelemetry?.attempts ?? 0
      const succeeded = __radiusTelemetry?.succeeded ?? 0
      if (Number.isSafeInteger(attempts) && Number.isSafeInteger(succeeded) && attempts >= succeeded && succeeded >= 0) {
        recordBrowserMetric('ax_recovery_attempts', attempts)
        recordBrowserMetric('ax_recovery_succeeded', succeeded)
        recordBrowserMetric('ax_recovery_rejected', attempts - succeeded)
      }
      return value
    }
    // Retry preparation in the host so cancellation stops the polling. The
    // in-page prep is read-only with respect to focus/click; commit separately.
    const runHelper = async (helperAction: string, helperPayload = payload): Promise<unknown> => {
      assertBrowserOperationActive()
      if (!helperAction.endsWith('Prep') && helperAction !== 'checkedStateInfo') return rawHelper(helperAction, helperPayload)
      return runSettleLoop({
        probe: async () => {
          assertBrowserOperationActive()
          const result = valueRecord(await rawHelper(helperAction, { ...helperPayload, settleTimeoutMs: 0, deferInput: true }))
          assertBrowserOperationActive()
          return result
        },
        timeoutMs: settleBudget ? Math.max(0, deadline - Date.now()) : 0, pollMs: 50,
        now: Date.now, wait: ms => new Promise(resolve => setTimeout(resolve, ms)), hiddenGraceMs: 2_500,
      })
    }
    const commitPrepared = async (prep: Record<string, unknown>, action: 'focusPrepared' | 'clickPrepared') => {
      assertBrowserOperationActive()
      return valueRecord(await runHelper(action, { preparedRef: prep.preparedRef, allowDescendantFocus: payload.key !== undefined }))
    }
    const offsetX = target?.offsetX ?? 0
    const offsetY = target?.offsetY ?? 0
    // Pointer route for a target inside an out-of-process iframe. `child`
    // (default): Input.* on the OOPIF's own CDP session with frame-local
    // coordinates. `top`: the page session at top-level coordinates scaled for
    // viewport emulation, which Chromium is supposed to route to the child.
    // Under a scaled device-metrics override (the docked-chat desktop viewport
    // every fleet task runs with) the `top` route never reached the frame: the
    // speedo/backcountry Attentive overlay and the Trader Joe's store-locator
    // frame took ok clicks/fills with no effect (arm B, Oct 2026), and the
    // overlay-frames replay cases record zero click events inside the frame
    // for `top` and the right target for `child` (Tart VM, Oct 6 2026).
    // RADIUS_OOPIF_INPUT_ROUTE=top|child-scaled|top-unscaled remain as
    // diagnostics.
    const oopifRoute = target ? (process.env.RADIUS_OOPIF_INPUT_ROUTE?.trim() || 'child') : 'top'
    const framePoint = (px: number, py: number): { x: number; y: number } => (
      oopifRoute.startsWith('child') ? { x: px, y: py } : { x: offsetX + px, y: offsetY + py }
    )
    const frameInputSend = (method: string, params?: Record<string, unknown>): Promise<CdpResult> => {
      if (oopifRoute === 'top-unscaled' || !target) return this.transport.sendJson(method, params ?? {})
      const input = params ?? {}
      // The child CDP session consumes frame-local coordinates, while the
      // native cursor lives over the top-level widget. Keep both transforms.
      const cursorParams = Number.isFinite(Number(input.x)) && Number.isFinite(Number(input.y))
        ? scaleInputParams(method, { ...input, x: offsetX + Number(input.x), y: offsetY + Number(input.y) }, this.inputScale)
        : input
      const childInput = oopifRoute === 'child-scaled' ? scaleInputParams(method, input, this.inputScale) : input
      return this.transport.sendJson(method, childInput, target.sessionId, cursorParams)
    }
    const pointerClick = (px: number, py: number): Promise<void> => (
      oopifRoute === 'top' ? this.dispatchMouseClick(framePoint(px, py)) : dispatchMouseClick(frameInputSend, framePoint(px, py))
    )
    const pointerDoubleClick = (px: number, py: number): Promise<void> => (
      oopifRoute === 'top' ? this.dispatchDoubleClick(framePoint(px, py)) : dispatchDoubleClick(frameInputSend, framePoint(px, py))
    )
    const pointerMove = (px: number, py: number): Promise<void> => (
      oopifRoute === 'top' ? this.dispatchMouseMove(framePoint(px, py)) : dispatchMouseMove(frameInputSend, framePoint(px, py))
    )
    // Keyboard stays on the page session: Chromium routes key/IME input to the
    // browser-level focused frame, and an in-frame `element.focus()` moves that
    // focus (the Trader Joe's `type()` cell reached the frame input this way).
    // A pointer click delivered to the OOPIF widget does NOT move it (OV5: the
    // click landed on the input, then Meta+A selected the whole top document),
    // and keys sent on the child session are dropped, so a fill into an OOPIF
    // commits the prepared focus explicitly after its click.
    const oopifTarget = Boolean(target) && oopifRoute !== 'top'
    const reportPoint = (x: number, y: number): void => {
      if (!onPoint || !Number.isFinite(x) || !Number.isFinite(y)) return
      try {
        onPoint({ x, y })
      } catch {
        // The cursor is cosmetic; it must not fail the action.
      }
    }

    // Obstruction recovery shared by the pointer actions: a dismissable overlay
    // (or an overlay iframe) that intercepts the hit test is cleared inside this
    // same operation and the target retried once, instead of handing the agent
    // an error hint that costs a model round trip to act on.
    const recover = (prep: Record<string, unknown>, prepAction: string) => this.recoverObstructedPrep(prep, {
      descriptor, payload, prepAction, rawHelper, runHelper, deadline, settleBudget,
    })
    if (action === 'check' || action === 'uncheck') {
      return this.performCheckAction(action === 'check', runHelper, offsetX, offsetY, reportPoint, settleBudget ? deadline : Date.now() + CHECK_STATE_SETTLE_MS, recover, pointerClick)
    }
    if (action === 'click' || action === 'dblclick' || action === 'hover') {
      const prepAction = action === 'dblclick' ? 'dblclickPrep' : action === 'hover' ? 'hoverPrep' : 'clickPrep'
      let prep = valueRecord(await runHelper(prepAction))
      if (prep.ok !== true && action !== 'hover') prep = await recover(prep, prepAction)
      if (prep.ok !== true) return prep
      // Commit a forced click only after checking the operation is still live.
      // A native click at this point would hit the covering element.
      if (prep.deferredInput === 'click') {
        const committed = await commitPrepared(prep, 'clickPrepared')
        return committed.ok === true ? prep : committed
      }
      if (prep.dispatched === true) return prep
      const point = valueRecord(prep.point)
      const x = offsetX + Number(point.x)
      const y = offsetY + Number(point.y)
      reportPoint(x, y)
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return {
          ...prep,
          ok: false,
          error: typeof prep.error === 'string'
            ? prep.error
            : 'element does not have a clickable bounding box',
        }
      }
      assertBrowserOperationActive()
      if (action === 'dblclick') {
        await pointerDoubleClick(Number(point.x), Number(point.y))
      } else if (action === 'hover') {
        await pointerMove(Number(point.x), Number(point.y))
      } else {
        await pointerClick(Number(point.x), Number(point.y))
      }
      return prep
    }
    if (action === 'fill' || action === 'clear' || action === 'replaceText') {
      let prep = valueRecord(await runHelper('fillPrep'))
      if (prep.ok !== true) prep = await recover(prep, 'fillPrep')
      if (prep.ok !== true) return prep
      const point = valueRecord(prep.point)
      const x = offsetX + Number(point.x)
      const y = offsetY + Number(point.y)
      reportPoint(x, y)
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return {
          ...prep,
          ok: false,
          error: typeof prep.error === 'string'
            ? prep.error
            : 'element does not have a clickable bounding box',
        }
      }
      // Use native input for replacement so Slate/ProseMirror/Discord-style
      // editors observe real focus, selection, beforeinput/input, and text
      // insertion instead of an unsafe DOM textContent/value assignment.
      assertBrowserOperationActive()
      if (prep.deferredInput === 'focus') {
        const focused = await commitPrepared(prep, 'focusPrepared')
        if (focused.ok !== true) return focused
      } else if (prep.dispatched !== true) {
        await pointerClick(Number(point.x), Number(point.y))
      }
      if (oopifTarget) {
        // Page-session keyboard does not reach an out-of-process frame under
        // viewport emulation (OV5: after the click landed in the frame, Meta+A
        // still selected the top document; keys on the child session were
        // dropped; an in-frame focus() did not move the browser's focused
        // frame either). Set the value in-frame with input/change events after
        // the real click and say so in the trace.
        const filled = valueRecord(await rawHelper(action))
        if (filled.ok !== true) return filled
        const previous = Array.isArray(prep.recovery) ? prep.recovery : []
        return { ...prep, recovery: [...previous, { kind: 'oopif-programmatic-fill', detail: 'cross-origin frame: value set in-frame with input/change events after the pointer click (page-session keyboard cannot reach an out-of-process frame under viewport emulation)' }] }
      }
      await this.dispatchKeypress({
        key: 'A',
        modifiers: [process.platform === 'darwin' ? 'meta' : 'control'],
      })
      const value = action === 'clear' ? '' : String(payload.value ?? '')
      if (value) {
        await this.insertText(value)
      } else {
        await this.dispatchKeypress({ key: 'Backspace', modifiers: [] })
      }
      return prep
    }
    if (action === 'type' || action === 'press') {
      const prep = valueRecord(await runHelper('keyboardPrep'))
      if (prep.ok !== true) return prep
      const point = valueRecord(prep.point)
      const x = offsetX + Number(point.x)
      const y = offsetY + Number(point.y)
      reportPoint(x, y)
      const focused = await commitPrepared(prep, 'focusPrepared')
      if (focused.ok !== true) return focused
      assertBrowserOperationActive()
      if (action === 'type') {
        await this.insertText(String(payload.value ?? ''))
      } else {
        const modifiers = Array.isArray(payload.modifiers)
          ? payload.modifiers.filter((modifier): modifier is BrowserPageInputModifiers[number] => (
            modifier === 'alt' ||
            modifier === 'control' ||
            modifier === 'meta' ||
            modifier === 'shift'
          ))
          : []
        const outcome = await pressKeyForAgent(this.wc, {
          key: String(payload.key || ''),
          modifiers,
        }, { session: this })
        if (outcome) return { ...prep, keyEffect: outcome }
      }
      return prep
    }
    if (!onRead) return runHelper(action)
    // The helper measures where the resolved elements sat and returns it on
    // this same reply, so reviewing a read costs no extra round trip.
    const reply = await runHelper(action, { ...payload, __review: true })
    if (!reply || typeof reply !== 'object' || !('__radiusReview' in reply)) return reply
    const { __radiusReview: review, value } = reply as { __radiusReview?: BrowserPageLocatorReadReview | null; value?: unknown }
    if (review) {
      try {
        onRead(target ? frameReadReview(review, offsetX, offsetY) : review)
      } catch {
        // Reviewer context only.
      }
    }
    return value
  }

  /**
   * check()/uncheck() with Playwright's contract: read the state, drive a real
   * click through the normal actionability path (which may land on the
   * control's label when the native input is visually hidden), then re-read
   * the state AFTER the input round trip so frameworks that flush
   * `aria-checked`/`checked` asynchronously are observed correctly. The old
   * in-page synthetic `click()` re-read synchronously and reported "element
   * is not checked" on widgets that had in fact toggled.
   */
  /**
   * One bounded recovery for a pointer action whose hit test landed on an
   * overlay. `dismiss`: click the overlay's close control (real pointer path;
   * synthetic click if that path is itself blocked) and wait for the target to
   * become hittable. `frame`: click a close control inside a same-origin
   * overlay iframe; if the frame still intercepts, hide it. Never applied to
   * `clickThrough`/`force` (those would change what gets clicked), to forced
   * actions, or to the recovery click itself. Every step is returned as
   * `recovery` so the action trace shows what the engine did.
   */
  private async recoverObstructedPrep(
    prep: Record<string, unknown>,
    input: {
      descriptor: BrowserPageLocatorDescriptor
      payload: Record<string, unknown>
      prepAction: string
      rawHelper: (helperAction: string, helperPayload?: Record<string, unknown>) => Promise<unknown>
      runHelper: (helperAction: string, helperPayload?: Record<string, unknown>) => Promise<unknown>
      deadline: number
      settleBudget: number
    },
  ): Promise<Record<string, unknown>> {
    const { descriptor, payload, prepAction, rawHelper, runHelper } = input
    if (payload.__overlayRecovery === true || payload.force === true) return prep
    const hit = valueRecord(prep.hitTarget)
    const recovery = valueRecord(hit.recovery)
    const kind = typeof recovery.kind === 'string' ? recovery.kind : ''
    const cssPath = typeof recovery.cssPath === 'string' ? recovery.cssPath : ''
    if ((kind !== 'dismiss' && kind !== 'frame') || !cssPath) return prep
    const overlayPath = typeof hit.cssPath === 'string' ? hit.cssPath : undefined
    const elementHtml = typeof recovery.elementHtml === 'string' ? recovery.elementHtml : undefined
    const steps: Array<{ kind: string; cssPath?: string; elementHtml?: string; overlay?: string; detail?: string }> = []
    const stillObstructed = (result: Record<string, unknown>): boolean => {
      if (result.ok === true) return false
      const error = typeof result.error === 'string' ? result.error : ''
      return Boolean(result.hitTarget) || error.includes('does not receive pointer events')
    }
    const retryBudgetMs = (): number => {
      const remaining = input.settleBudget > 0 ? input.deadline - Date.now() : OVERLAY_RECOVERY_SETTLE_MS
      return Math.max(OVERLAY_RECOVERY_MIN_SETTLE_MS, Math.min(OVERLAY_RECOVERY_SETTLE_MS, remaining))
    }
    // Retry the original prep until the overlay no longer intercepts or the
    // small recovery budget runs out. This is the "wait for it to go away".
    const retryUntilClear = async (): Promise<Record<string, unknown>> => {
      const until = Date.now() + retryBudgetMs()
      let last = valueRecord(await runHelper(prepAction, payload))
      while (stillObstructed(last) && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, OVERLAY_RECOVERY_POLL_MS))
        assertBrowserOperationActive()
        last = valueRecord(await runHelper(prepAction, payload))
      }
      return last
    }
    recordBrowserMetric('overlay_recovery_attempts')
    let recovered = false
    try {
      let after: Record<string, unknown>
      if (kind === 'dismiss') {
        assertBrowserOperationActive()
        const clicked = valueRecord(await this.performLocatorActionOnce(
          { kind: 'css', value: cssPath, frameSelectors: descriptor.frameSelectors } as BrowserPageLocatorDescriptor,
          'click',
          { settleTimeoutMs: OVERLAY_RECOVERY_SETTLE_MS, __overlayRecovery: true },
        ).catch((error: unknown) => ({ ok: false, error: error instanceof Error ? error.message : String(error) })))
        let detail = 'pointer click on the close control'
        if (clicked.ok !== true) {
          const synthetic = valueRecord(await rawHelper('overlayRecovery', { cssPath, kind: 'dismiss' }).catch(() => ({ ok: false })))
          detail = synthetic.ok === true ? 'synthetic click on the close control (pointer path blocked)' : `close control could not be clicked: ${String(clicked.error ?? synthetic.error ?? 'unknown')}`
        }
        steps.push({ kind: 'dismissed-overlay', cssPath, elementHtml, overlay: overlayPath, detail })
        after = await retryUntilClear()
      } else {
        const dismissed = valueRecord(await rawHelper('overlayRecovery', { cssPath, kind: 'frame-dismiss' }).catch(() => ({ ok: false })))
        if (dismissed.ok === true) {
          steps.push({ kind: 'dismissed-overlay-frame', cssPath, elementHtml, overlay: overlayPath, detail: `clicked ${String(dismissed.clicked ?? 'close control')} inside the frame` })
          after = await retryUntilClear()
        } else {
          after = prep
        }
        if (stillObstructed(after)) {
          const hidden = valueRecord(await rawHelper('overlayRecovery', { cssPath, kind: 'hide-frame' }).catch(() => ({ ok: false })))
          steps.push({ kind: 'hid-overlay-frame', cssPath, elementHtml, overlay: overlayPath, detail: hidden.ok === true ? 'iframe hidden (display: none)' : `could not hide the iframe: ${String(hidden.error ?? 'unknown')}` })
          after = await retryUntilClear()
        }
      }
      recovered = after.ok === true
      return after.ok === true ? { ...after, recovery: steps } : { ...after, recovery: steps, recoveryFailed: true }
    } finally {
      recordBrowserMetric(recovered ? 'overlay_recovery_succeeded' : 'overlay_recovery_failed')
    }
  }

  private async performCheckAction(
    want: boolean,
    runHelper: (helperAction: string, helperPayload?: Record<string, unknown>) => Promise<unknown>,
    offsetX: number,
    offsetY: number,
    reportPoint: (x: number, y: number) => void,
    deadline: number,
    recover?: (prep: Record<string, unknown>, prepAction: string) => Promise<Record<string, unknown>>,
    pointerClick?: (px: number, py: number) => Promise<void>,
  ): Promise<unknown> {
    const wanted = want ? 'checked' : 'unchecked'
    const before = valueRecord(await runHelper('checkedStateInfo'))
    if (before.ok !== true) return before
    if (before.state === wanted) return runHelper('describeTarget')
    if (!want && before.isRadio === true) {
      return { ok: false, error: 'Cannot uncheck radio button. Radio buttons can only be unchecked by selecting another radio button in the same group.' }
    }
    const urlBefore = this.wc.isDestroyed() ? '' : this.wc.getURL()
    let prep = valueRecord(await runHelper('clickPrep'))
    if (prep.ok !== true && recover) prep = await recover(prep, 'clickPrep')
    if (prep.ok !== true) return prep
    const point = valueRecord(prep.point)
    const x = offsetX + Number(point.x)
    const y = offsetY + Number(point.y)
    reportPoint(x, y)
    if (prep.deferredInput === 'click') {
      assertBrowserOperationActive()
      const committed = valueRecord(await runHelper('clickPrepared', { preparedRef: prep.preparedRef }))
      if (committed.ok !== true) return committed
    } else if (prep.dispatched !== true) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return { ...prep, ok: false, error: 'element does not have a clickable bounding box' }
      }
      assertBrowserOperationActive()
      if (pointerClick) await pointerClick(Number(point.x), Number(point.y))
      else await this.dispatchMouseClick({ x, y })
    }
    // The click happened. What follows is verification, and it must not turn a
    // successful toggle into a failure: in fleet-50-1006-b-fixes-r1 every
    // "element is not checked" had in fact applied its filter (the page
    // re-rendered or navigated and the old node could no longer be read, or
    // the widget keeps its state where no reader can see it). Report what was
    // verified instead; a model told "not checked" clicks again and toggles
    // the filter back off.
    const unverified = (reason: string, extra: Record<string, unknown> = {}) => ({
      ...prep,
      postcondition: { state: wanted, verified: false, reason, ...extra },
    })
    if (before.state === 'unknown') {
      return unverified('state is not readable on this widget', { via: before.via ?? 'none' })
    }
    let sawTargetGone = false
    while (true) {
      const urlNow = this.wc.isDestroyed() ? '' : this.wc.getURL()
      if (urlNow !== urlBefore) return unverified('the page navigated after the click', { url: urlNow })
      const after = valueRecord(await runHelper('checkedStateInfo'))
      if (after.ok === true && after.state === wanted) {
        return { ...prep, postcondition: { state: wanted, verified: true, ...(after.via && after.via !== 'element' ? { via: after.via } : {}), ...(after.reanchored ? { reanchored: after.reanchored } : {}) } }
      }
      if (after.ok === true && after.state === 'unknown') return unverified('the control re-rendered into a widget whose state is not readable', { via: after.via ?? 'none' })
      if (after.ok !== true) sawTargetGone = true
      if (Date.now() >= deadline) {
        if (sawTargetGone || after.ok !== true) {
          return unverified('the element was replaced after the click and could not be re-found', { lastError: typeof after.error === 'string' ? after.error : undefined })
        }
        return { ...prep, ok: false, error: want ? 'element is not checked' : 'element is still checked', postcondition: { state: wanted, verified: false, reason: `state still reads ${String(after.state)} after the click`, via: after.via ?? 'element' } }
      }
      await new Promise((resolve) => setTimeout(resolve, CHECK_STATE_POLL_MS))
    }
  }

  async selectModernControlOption(controlMatcher: unknown, optionMatcher: unknown): Promise<Record<string, unknown>> {
    return valueRecord(await this.helper.callHelper('selectModernControlOption', [controlMatcher, optionMatcher]))
  }

  async resolveDomNodeRect(nodeId: string): Promise<Rectangle | null> {
    const cdpBox = await this.resolveCssNodeRectWithCdp(nodeId).catch(() => null)
    if (cdpBox) return cdpBox
    const helperBox = await this.helper.callHelper('resolveDomNodeRect', [nodeId]).catch(() => null)
    const box = valueRecord(helperBox)
    const x = Number(box.x)
    const y = Number(box.y)
    const width = Number(box.width)
    const height = Number(box.height)
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) return null
    return { x, y, width, height }
  }

  async scrollDomNode(nodeId: string, deltaX: number, deltaY: number): Promise<boolean> {
    return Boolean(await this.helper.callHelper('scrollDomNode', [nodeId, deltaX, deltaY]))
  }

  dispatchMouseClick(input: BrowserPageClickInput): Promise<void> {
    return dispatchMouseClick(this.sendJsonForInput, input)
  }

  dispatchDoubleClick(input: BrowserPageClickInput): Promise<void> {
    return dispatchDoubleClick(this.sendJsonForInput, input)
  }

  dispatchMouseMove(
    point: BrowserPagePoint,
    modifiers?: BrowserPageInputModifiers,
    pressedButton?: BrowserPageMouseButton,
  ): Promise<void> {
    return dispatchMouseMove(this.sendJsonForInput, point, modifiers, pressedButton)
  }

  dispatchMouseButton(input: MouseButtonEventInput): Promise<void> {
    return dispatchMouseButton(this.sendJsonForInput, input)
  }

  /** Cleanup only: release any mouse button this session still holds. Works
   * after the calling cell has ended; see CdpTransport.releaseHeldMouseButtons.
   */
  releaseHeldMouseButtons(): Promise<number> {
    return this.transport.releaseHeldMouseButtons()
  }

  dispatchDrag(input: BrowserPageDragInput): Promise<void> {
    return dispatchDrag(this.sendJsonForInput, input)
  }

  dispatchWheel(input: BrowserPageScrollInput): Promise<{ x: number; y: number; deltaX: number; deltaY: number }> {
    return dispatchWheel(this.sendJsonForInput, () => this.getViewport(), input)
  }

  dispatchKeypress(input: BrowserPageKeypressInput): Promise<void> {
    // Ordered ahead of the CDP dispatch so the host renderer knows this key is
    // the agent's before the page can forward it as a website keybinding. The
    // mute is settled to a short grace once the renderer has acknowledged the
    // key, so a slow renderer cannot outlive a fixed window — and settled at
    // the cap regardless, so a dispatch that never acknowledges cannot leave
    // the tab's in-flight count raised.
    recordSyntheticKey({
      at: Date.now(),
      webContentsId: this.wc.id,
      key: input.key,
      modifiers: [...(input.modifiers ?? [])],
    })
    announceSyntheticKeyInput(this.wc)
    let settled = false
    const settle = () => {
      if (settled) return
      settled = true
      clearTimeout(capTimer)
      announceSyntheticKeyInput(this.wc, { phase: 'end' })
    }
    const capTimer = setTimeout(settle, BROWSER_HARNESS_SYNTHETIC_KEY_HOLD_MAX_MS)
    return dispatchKeypress(this.sendJsonForInput, input).finally(settle)
  }

  insertText(text: string): Promise<void> {
    return insertText(this.sendJsonForInput, text)
  }

  async captureScreenshot(options: BrowserPageScreenshotOptions = {}): Promise<BrowserPageScreenshotResult> {
    const result = await this.transport.sendJson('Page.captureScreenshot', options as Record<string, unknown>)
    if (typeof result.data !== 'string' || result.data.length === 0) {
      throw new Error('Page.captureScreenshot did not return image data.')
    }
    return { data: result.data }
  }

  private readonly sendJsonForInput = (method: string, params?: Record<string, unknown>): Promise<CdpResult> => {
    // Under a scaled device-metrics override CDP input coordinates are widget
    // pixels while every point the harness computes is in CSS pixels.
    return this.transport.sendJson(method, scaleInputParams(method, params ?? {}, this.inputScale))
  }

  /** CSS→widget factor for CDP input while a scaled override is active; 1 otherwise. */
  get inputScale(): number {
    return this.viewportEmulation?.inputScale ?? 1
  }

  hasViewportEmulation(): boolean {
    return this.viewportEmulation !== null
  }

  get viewportEmulationParams(): ViewportEmulationParams | null {
    return this.viewportEmulation?.params ?? null
  }

  /** Published directly by the main process; no renderer or website evaluation. */
  get recordingGeometry(): AgentHarnessRecordingGeometry {
    const params = this.viewportEmulation?.params
    // A target-closed debugger detach can run after Electron destroys its zoom
    // controller but before isDestroyed() becomes true. Keep invalid geometry
    // (including synchronous history subscribers) entirely off that native API.
    if (this.viewportGeometryValid && !this.wc.isDestroyed()) {
      this.recordingZoomFactor = this.wc.getZoomFactor()
    }
    return {
      revision: this.viewportRevision,
      changedAtMs: this.viewportChangedAtMs,
      updating: this.viewportUpdatesInFlight > 0 || !this.viewportGeometryValid,
      viewport: params && params.width > 0 && params.height > 0 ? { width: params.width, height: params.height } : null,
      scale: params?.scale ?? 1,
      zoomFactor: this.recordingZoomFactor,
    }
  }

  private beginViewportUpdate(): () => void {
    this.viewportUpdatesInFlight++
    this.viewportRevision++
    this.viewportChangedAtMs = Date.now()
    this.recordingGeometryHistory.record(this.recordingGeometry)
    return () => {
      this.viewportUpdatesInFlight--
      this.viewportRevision++
      this.viewportChangedAtMs = Date.now()
      this.recordingGeometryHistory.record(this.recordingGeometry)
    }
  }

  /** Applies and remembers a device-metrics override owned by the harness. */
  async applyViewportEmulation(params: ViewportEmulationParams, inputScale = 1): Promise<void> {
    const sent = withViewportOverrideDefaults(params)
    const finish = this.beginViewportUpdate()
    try {
      await this.transport.sendJson('Emulation.setDeviceMetricsOverride', sent)
      this.viewportEmulation = { params: sent, inputScale }
      this.viewportGeometryValid = true
    } catch (error) {
      this.viewportGeometryValid = false
      throw error
    } finally { finish() }
  }

  /** Drops the harness-owned override and restores the page's real layout. */
  async clearViewportEmulation(): Promise<void> {
    const finish = this.beginViewportUpdate()
    try {
      await this.transport.sendJson('Emulation.clearDeviceMetricsOverride', {})
      this.viewportEmulation = null
      this.viewportGeometryValid = true
    } catch (error) {
      this.viewportGeometryValid = false
      throw error
    } finally { finish() }
  }

  /**
   * Runs `fn` under a one-off device-metrics override (screenshots of pages
   * with no laid-out surface) and then restores whatever override the harness
   * owned before — clearing outright would silently drop the background or
   * desktop-letterbox emulation for the rest of the turn.
   */
  async withTemporaryViewportOverride<T>(params: ViewportEmulationParams, fn: () => Promise<T>): Promise<T> {
    const finish = this.beginViewportUpdate()
    try {
      await this.transport.sendJson('Emulation.setDeviceMetricsOverride', withViewportOverrideDefaults(params))
      return await fn()
    } finally {
      try {
        const owned = this.viewportEmulation
        if (owned) await this.transport.sendJson('Emulation.setDeviceMetricsOverride', owned.params)
        else await this.transport.sendJson('Emulation.clearDeviceMetricsOverride', {})
        this.viewportGeometryValid = true
      } catch {
        this.viewportGeometryValid = false
      } finally { finish() }
    }
  }

  /**
   * Reads the viewport via `Page.getLayoutMetrics` so the call works before
   * the isolated-world helper is installed (e.g. immediately after attach).
   * Newer Chromium emits `cssVisualViewport` directly in CSS pixels; older
   * builds expose only `visualViewport`. DPR is derived as the ratio between
   * device-pixel and CSS-pixel widths when both are present, defaulting to 1.
   *
   * TODO: When the minimum supported Electron version always reports
   * `cssVisualViewport`, drop the helper-world fallback in `getViewport()`.
   */
  private async getViewportViaCdp(): Promise<BrowserPageViewport | null> {
    const result = await this.transport.sendJson('Page.getLayoutMetrics')
    const cssVisual = valueRecord(result.cssVisualViewport)
    const visual = valueRecord(result.visualViewport)
    const cssViewport = Object.keys(cssVisual).length ? cssVisual : visual
    // clientWidth/Height exclude classic scrollbars; the owned emulation and
    // helper-world innerWidth/Height include them. Keep observation/screenshot
    // coordinates on the same viewport contract as input and recording.
    const owned = this.viewportUpdatesInFlight === 0 && this.viewportGeometryValid
      && Number(cssViewport.scale ?? 1) === 1 ? this.viewportEmulation?.params : null
    const width = Number(owned?.width || cssViewport.clientWidth)
    const height = Number(owned?.height || cssViewport.clientHeight)
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
    const scrollX = Number(cssViewport.pageX ?? cssViewport.offsetX ?? 0) || 0
    const scrollY = Number(cssViewport.pageY ?? cssViewport.offsetY ?? 0) || 0
    let deviceScaleFactor = 1
    if (Object.keys(cssVisual).length && Object.keys(visual).length) {
      const cssWidth = Number(cssVisual.clientWidth)
      const devWidth = Number(visual.clientWidth)
      if (Number.isFinite(cssWidth) && cssWidth > 0 && Number.isFinite(devWidth) && devWidth > 0) {
        deviceScaleFactor = Math.max(1, devWidth / cssWidth)
      }
    }
    return {
      width: Math.max(0, Math.round(width)),
      height: Math.max(0, Math.round(height)),
      deviceScaleFactor,
      scrollX: Math.max(0, Math.round(scrollX)),
      scrollY: Math.max(0, Math.round(scrollY)),
    }
  }

  /**
   * Walks a locator's `frameSelectors` over CDP to find a target inside one or
   * more out-of-process iframes, which the main isolated world cannot reach. At
   * each hop it locates the iframe element, reads its content-box origin (to
   * accumulate a frame-local → top-level coordinate offset), resolves the
   * child's content frameId, and switches into that frame's CDP session.
   *
   * Returns the deepest frame's `sessionId`/`frameId` plus the accumulated
   * `offset`, or `null` when the chain is fully same-origin / not resolvable at
   * the CDP layer (callers then run entirely in the main isolated world).
   */
  private async resolveOopifTarget(
    descriptor: BrowserPageLocatorDescriptor,
  ): Promise<{ sessionId: string; frameId: string; offsetX: number; offsetY: number; remainingFrameSelectors?: string[] } | null> {
    const frameSelectors = descriptor.frameSelectors
    if (!frameSelectors?.length) return null
    let sessionId: string | undefined
    let frameId: string | null = null
    let currentRootNodeId: number | null = null
    let lastResolvedIndex = -1
    let offsetX = 0
    let offsetY = 0
    let resolvedOffsetX = 0
    let resolvedOffsetY = 0
    let crossedBoundary = false
    const startedAt = Date.now()
    const note = (step: string, details: Record<string, unknown> = {}): void => {
      console.info('[browser-harness:oopif] frame resolve', JSON.stringify({ step, elapsedMs: Date.now() - startedAt, sessionId: sessionId ?? 'top', ...details }))
    }
    const returnLastResolved = () => (
      crossedBoundary && sessionId !== undefined && frameId !== null
        ? {
            sessionId,
            frameId,
            offsetX: resolvedOffsetX,
            offsetY: resolvedOffsetY,
            remainingFrameSelectors: frameSelectors.slice(lastResolvedIndex + 1),
          }
        : null
    )
    for (let index = 0; index < frameSelectors.length; index += 1) {
      const selector = frameSelectors[index]
      const rootNodeId = currentRootNodeId ?? await this.documentRootNodeId(sessionId)
      if (rootNodeId === null) {
        note('no-document-root', { selector })
        return returnLastResolved()
      }
      const iframeNodeId = await this.querySelectorNodeId(rootNodeId, selector, sessionId)
      if (iframeNodeId === null) {
        note('frame-element-not-found', { selector })
        return returnLastResolved()
      }
      const described = await this.describeIframeNode(iframeNodeId, sessionId)
      const contentFrameId = described.frameId
      if (!contentFrameId) {
        note('no-content-frame-id', { selector, iframeNodeId })
        return returnLastResolved()
      }
      let childSession = this.transport.getSessionForFrame(contentFrameId)
      if (!childSession) {
        const sameProcess = await this.transport.frameBelongsToSession(contentFrameId, sessionId)
        if (!sameProcess) childSession = await this.transport.waitForFrameSession(contentFrameId, OOPIF_ATTACH_WAIT_MS)
        note(childSession ? 'attached-after-wait' : sameProcess ? 'same-process' : 'no-session-after-wait', { selector, contentFrameId })
      }
      if (!childSession) {
        // Same-process iframe: continue descending into contentDocument in case
        // a deeper selector crosses another OOPIF; if none does, `returnLastResolved()`
        // hands ALL selectors after `lastResolvedIndex` to the in-frame helper.
        if (index < frameSelectors.length - 1 && described.contentDocumentNodeId !== null) {
          const topLeft = await this.contentBoxTopLeft(iframeNodeId, sessionId)
          if (topLeft) {
            offsetX += topLeft.x
            offsetY += topLeft.y
          }
          currentRootNodeId = described.contentDocumentNodeId
          continue
        }
        return returnLastResolved()
      }
      await this.transport
        .sendJson('DOM.scrollIntoViewIfNeeded', { nodeId: iframeNodeId }, sessionId)
        .catch(() => undefined)
      const topLeft = await this.contentBoxTopLeft(iframeNodeId, sessionId)
      if (topLeft) {
        offsetX += topLeft.x
        offsetY += topLeft.y
      }
      sessionId = childSession
      frameId = contentFrameId
      lastResolvedIndex = index
      resolvedOffsetX = offsetX
      resolvedOffsetY = offsetY
      currentRootNodeId = null
      crossedBoundary = true
    }
    if (!crossedBoundary || sessionId === undefined || frameId === null) return null
    return {
      sessionId,
      frameId,
      offsetX: resolvedOffsetX,
      offsetY: resolvedOffsetY,
      ...(lastResolvedIndex < frameSelectors.length - 1 ? { remainingFrameSelectors: frameSelectors.slice(lastResolvedIndex + 1) } : {}),
    }
  }

  /** Document root nodeId for the main session or a subordinate OOPIF session. */
  private async documentRootNodeId(sessionId?: string): Promise<number | null> {
    const documentResult = await this.transport.sendJson('DOM.getDocument', { depth: 0 }, sessionId)
    return numberFrom(valueRecord(documentResult.root).nodeId)
  }

  /** First element matching `selector` under `rootNodeId`, or null. */
  private async querySelectorNodeId(rootNodeId: number, selector: string, sessionId?: string): Promise<number | null> {
    const queryResult = await this.transport
      .sendJson('DOM.querySelector', { nodeId: rootNodeId, selector }, sessionId)
      .catch(() => ({} as CdpResult))
    const nodeId = numberFrom(queryResult.nodeId)
    return nodeId && nodeId !== 0 ? nodeId : null
  }

  /** Content frameId and same-process contentDocument nodeId of an iframe element node. */
  private async describeIframeNode(nodeId: number, sessionId?: string): Promise<{ frameId: string | null; contentDocumentNodeId: number | null }> {
    const described = await this.transport
      .sendJson('DOM.describeNode', { nodeId, depth: 1 }, sessionId)
      .catch(() => ({} as CdpResult))
    const node = valueRecord(described.node)
    const contentDoc = valueRecord(node.contentDocument)
    return {
      frameId: typeof node.frameId === 'string' ? node.frameId : null,
      contentDocumentNodeId: numberFrom(contentDoc.nodeId),
    }
  }

  /** Top-left of an element's content box, in its own session's coordinates. */
  private async contentBoxTopLeft(nodeId: number, sessionId?: string): Promise<{ x: number; y: number } | null> {
    const quadsResult = await this.transport
      .sendJson('DOM.getContentQuads', { nodeId }, sessionId)
      .catch(() => ({} as CdpResult))
    const quads = Array.isArray(quadsResult.quads) ? quadsResult.quads : []
    const quad = Array.isArray(quads[0]) ? quads[0] : null
    if (!quad || quad.length < 8) return null
    const xs = [numberFrom(quad[0]), numberFrom(quad[2]), numberFrom(quad[4]), numberFrom(quad[6])]
    const ys = [numberFrom(quad[1]), numberFrom(quad[3]), numberFrom(quad[5]), numberFrom(quad[7])]
    if (xs.some((value) => value === null) || ys.some((value) => value === null)) return null
    return {
      x: Math.min(...(xs as number[])),
      y: Math.min(...(ys as number[])),
    }
  }

  private async resolveCssNodeRectWithCdp(nodeId: string): Promise<Rectangle | null> {
    if (!nodeId.startsWith('css:')) return null
    const selector = nodeId.slice(4)
    if (!selector) return null
    const documentResult = await this.transport.sendJson('DOM.getDocument', { depth: 0, pierce: true })
    const root = valueRecord(documentResult.root)
    const rootNodeId = numberFrom(root.nodeId)
    if (rootNodeId === null) return null
    const queryResult = await this.transport.sendJson('DOM.querySelector', {
      nodeId: rootNodeId,
      selector,
    })
    const targetNodeId = numberFrom(queryResult.nodeId)
    if (targetNodeId === null || targetNodeId === 0) return null
    await this.transport.sendBestEffort('DOM.scrollIntoViewIfNeeded', { nodeId: targetNodeId })
    const boxModelResult = await this.transport.sendJson('DOM.getBoxModel', { nodeId: targetNodeId })
    const box = boxFromModel(boxModelResult.model)
    if (!box || box.width <= 0 || box.height <= 0) return null
    return box
  }
}

const browserPageSessions = new Map<number, {
  session: BrowserPageSession
  onDestroyed: () => void
}>()

export function getBrowserPageSession(wc: WebContents): BrowserPageSession {
  if (wc.isDestroyed()) throw new Error('BrowserPageSession target is destroyed.')
  const id = wc.id
  const existing = browserPageSessions.get(id)
  if (existing) return existing.session
  const session = new BrowserPageSession(wc)
  const onDestroyed = () => {
    browserPageSessions.delete(id)
    void session.detach().catch(() => undefined)
  }
  browserPageSessions.set(id, { session, onDestroyed })
  wc.once('destroyed', onDestroyed)
  return session
}

export async function releaseBrowserPageSession(wc: WebContents): Promise<void> {
  const entry = browserPageSessions.get(wc.id)
  if (!entry) return
  browserPageSessions.delete(wc.id)
  wc.removeListener('destroyed', entry.onDestroyed)
  await entry.session.detach()
}
