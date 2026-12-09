import { assertBrowserOperationActive, noteBrowserInputDispatch } from './operation-scope.ts'
import type { WebContents } from 'electron'
import { beforeBrowserCursorInput } from '../cursor/activity-scope.ts'
import { DragInput } from '../cursor/drag-input.ts'
import { javaScriptDialogs } from '../../dialogs/javascript-dialog-registry.ts'

import {
  parseCdpResult,
  valueRecord,
  type CdpResult,
  type ElectronDebuggerLike,
} from './cdp-utils.ts'
import { NETWORK_ENABLE_PARAMS, NetworkBuffer, browserNetworkBufferEnabled } from './network-buffer.ts'

export const CDP_PROTOCOL_VERSION = '1.3'

export type LifecycleState = 'domcontentloaded' | 'load'

type LifecycleWaiter = {
  state: LifecycleState
  resolve: () => void
}

type DebuggerEventSource = {
  on?: (event: string, listener: (...args: unknown[]) => void) => void
  off?: (event: string, listener: (...args: unknown[]) => void) => void
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void
}

function debuggerEventSource(debuggerLike: ElectronDebuggerLike): DebuggerEventSource {
  return debuggerLike as DebuggerEventSource
}

export type CdpTransportHooks = {
  /**
   * Called when the top-level frame navigates. Consumers should drop any
   * cached frame ids or execution-context ids tied to the previous document.
   */
  onMainFrameReset?: () => void
  /**
   * Called when Runtime reports that an execution context was destroyed in
   * the top-level page. Consumers should clear any cached context ids.
   */
  onMainExecutionContextDestroyed?: () => void
  /**
   * Called when the debugger detaches (programmatically or because the
   * target closed). Consumers should drop all per-session caches.
   */
  onDetach?: () => void
  /**
   * Called when a new OOPIF target is auto-attached. Each subordinate session
   * gets its own helper install so iframe locators still resolve.
   */
  onAttachedTarget?: (sessionId: string) => Promise<void>
}

/**
 * Owns the raw Chrome DevTools Protocol connection for a single WebContents:
 * attach/detach lifecycle, domain enablement, message routing, lifecycle
 * event tracking, and OOPIF session bookkeeping. It exposes `send`/`sendJson`
 * for callers and emits hooks so the helper-world bridge can invalidate
 * caches on navigation.
 */
export class CdpTransport {
  private domainsEnabled = false
  // Sessions ('' = top-level) on which the Network domain has been enabled.
  private readonly networkDomainSessions = new Set<string>()
  /** Data responses this tab loaded; null unless RADIUS_BROWSER_NETWORK_BUFFER=1. */
  readonly networkBuffer: NetworkBuffer | null
  // Agent pages currently controlling this tab. The buffer only fills while
  // there is at least one: what the user loads after a release is not read.
  private networkCollectors = 0
  private listenersInstalled = false
  // Tracks attached out-of-process iframe sessions (targetId -> sessionId).
  // The map is populated on Target.attachedToTarget and cleared on
  // Target.detachedFromTarget so the lifecycle stays consistent, but no
  // consumer enumerates it today. Keep it because we already pay the
  // bookkeeping cost in `initializeAttachedTarget` and a future iframe-aware
  // observer can read it without extra plumbing.
  private readonly oopifSessions = new Map<string, string>()
  // Maps an OOPIF content frameId to the CDP sessionId that owns it, so the
  // locator engine can route resolution + coordinate translation into the
  // out-of-process iframe. Populated from each attached session's frame tree.
  private readonly frameSessions = new Map<string, string>()
  // In-flight `initializeAttachedTarget` runs. An OOPIF's frame→session
  // mapping lands asynchronously after Target.attachedToTarget; a locator
  // action issued right after attach (first cell after claim) must be able to
  // wait for it instead of silently taking the in-page path.
  private readonly pendingAttachInits = new Set<Promise<void>>()
  private readonly lifecycleEvents = new Set<LifecycleState>()
  private readonly lifecycleWaiters = new Set<LifecycleWaiter>()
  private readonly debugger: ElectronDebuggerLike
  private readonly wc: WebContents
  private readonly hooks: CdpTransportHooks
  private readonly dragInput: DragInput
  private mainFrameId: string | null = null
  // The main frame id survives navigations; `mainFrameId` is cleared while a
  // fresh lookup is pending, so lifecycle filtering uses this remembered value.
  private rememberedMainFrameId: string | null = null

  private readonly onDebuggerMessage = (
    _event: unknown,
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ) => {
    this.handleDebuggerMessage(method, valueRecord(params), sessionId)
  }
  private readonly onDebuggerDetach = () => {
    this.resetTransportState()
    this.hooks.onDetach?.()
  }

  constructor(wc: WebContents, hooks: CdpTransportHooks = {}) {
    this.wc = wc
    this.hooks = hooks
    this.debugger = wc.debugger as ElectronDebuggerLike
    this.dragInput = new DragInput(wc.id)
    this.networkBuffer = browserNetworkBufferEnabled()
      ? new NetworkBuffer({
          // Not `send`: bodies are copied between cells, outside any operation lease.
          fetchBody: (requestId, sessionId) => this.sendBestEffort('Network.getResponseBody', { requestId }, sessionId || undefined),
        })
      : null
  }

  isAttached(): boolean {
    return this.debugger.isAttached()
  }

  async attach(): Promise<void> {
    if (this.wc.isDestroyed()) throw new Error('BrowserPageSession target is destroyed.')
    if (!this.debugger.isAttached()) {
      this.debugger.attach(CDP_PROTOCOL_VERSION)
    }
    this.installDebuggerListeners()
    if (!this.domainsEnabled) {
      await this.enableDomains()
    }
  }

  async detach(): Promise<void> {
    try {
      if (this.debugger.isAttached()) this.debugger.detach()
    } finally {
      // Chromium may already have detached (e.g. on close or crash). Our JS
      // listeners and cached contexts still need releasing in that case.
      this.removeDebuggerListeners()
      this.resetTransportState()
      this.hooks.onDetach?.()
    }
  }

  async send(method: string, params: Record<string, unknown> = {}, sessionId?: string, inputLabel?: string, cursorParams?: Record<string, unknown>): Promise<unknown> {
    assertBrowserOperationActive()
    await this.attach()
    const dispatch = async (input: Record<string, unknown>) => {
      await beforeBrowserCursorInput(this.wc.id, method, cursorParams ?? input)
      assertBrowserOperationActive()
      if (inputLabel || method.startsWith('Input.')) noteBrowserInputDispatch(inputLabel ?? method)
      return this.debugger.sendCommand(method, input, sessionId)
    }
    return method === 'Input.dispatchMouseEvent' && !sessionId
      ? this.dragInput.send(params, dispatch,
        // Error cleanup only: DragInput constructs a release at its last
        // successful point. It must work after the control lease is revoked.
        release => this.debugger.sendCommand('Input.dispatchMouseEvent', release))
      : dispatch(params)
  }

  /** Cleanup only: release buttons this transport still holds. Not gated by
   * the operation lease, so it works after a cell has ended (captcha.hold).
   */
  async releaseHeldMouseButtons(): Promise<number> {
    if (!this.debugger.isAttached()) return 0
    return this.dragInput.releaseHeld(release => this.debugger.sendCommand('Input.dispatchMouseEvent', release))
  }

  async sendJson(method: string, params: Record<string, unknown> = {}, sessionId?: string, cursorParams?: Record<string, unknown>): Promise<CdpResult> {
    return parseCdpResult(await this.send(method, params, sessionId, undefined, cursorParams))
  }

  async sendBestEffort(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<CdpResult> {
    try {
      return parseCdpResult(await this.debugger.sendCommand(method, params, sessionId))
    } catch {
      return {}
    }
  }

  async getMainFrameId(): Promise<string> {
    if (this.mainFrameId) return this.mainFrameId
    const frameTreeResult = await this.sendJson('Page.getFrameTree')
    const frameTree = valueRecord(frameTreeResult.frameTree)
    const frame = valueRecord(frameTree.frame)
    const frameId = typeof frame.id === 'string' ? frame.id : null
    if (!frameId) throw new Error('BrowserPageSession could not resolve the main frame id.')
    this.mainFrameId = frameId
    this.rememberedMainFrameId = frameId
    return frameId
  }

  invalidateMainFrameId(): void {
    this.mainFrameId = null
  }

  /** CDP sessionId that owns the given OOPIF content frame, if attached. */
  getSessionForFrame(frameId: string): string | undefined {
    return this.frameSessions.get(frameId)
  }

  /** All currently-attached OOPIF content frame ids. */
  attachedFrameIds(): string[] {
    return Array.from(this.frameSessions.keys())
  }

  /** True when `frameId` is part of the given session's own (same-process) frame tree. */
  async frameBelongsToSession(frameId: string, sessionId?: string): Promise<boolean> {
    const result = await this.sendBestEffort('Page.getFrameTree', {}, sessionId)
    const found = { value: false }
    const visit = (node: Record<string, unknown>): void => {
      const frame = valueRecord(node.frame)
      if (frame.id === frameId) found.value = true
      const children = Array.isArray(node.childFrames) ? node.childFrames : []
      for (const child of children) visit(valueRecord(child))
    }
    visit(valueRecord(result.frameTree))
    return found.value
  }

  /**
   * Waits (bounded) for the session owning an out-of-process frame. Resolves as
   * soon as the mapping exists, after each in-flight attach initialization
   * settles, or at the deadline with whatever is known by then.
   */
  async waitForFrameSession(frameId: string, timeoutMs: number): Promise<string | undefined> {
    const deadline = Date.now() + Math.max(0, timeoutMs)
    while (true) {
      const known = this.frameSessions.get(frameId)
      if (known) return known
      const remaining = deadline - Date.now()
      if (remaining <= 0) return undefined
      const pending = Array.from(this.pendingAttachInits)
      await Promise.race([
        pending.length ? Promise.allSettled(pending) : new Promise<void>(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, Math.min(100, remaining))),
      ])
    }
  }

  hasLifecycleState(state: LifecycleState): boolean {
    return this.lifecycleEvents.has(state) || (state === 'domcontentloaded' && this.lifecycleEvents.has('load'))
  }

  async waitForLifecycleOrDelay(state: LifecycleState, timeoutMs: number): Promise<void> {
    if (this.hasLifecycleState(state) || timeoutMs <= 0) return
    await new Promise<void>((resolve) => {
      const waiter: LifecycleWaiter = {
        state,
        resolve: () => {
          clearTimeout(timer)
          resolve()
        },
      }
      const timer = setTimeout(() => {
        this.lifecycleWaiters.delete(waiter)
        resolve()
      }, timeoutMs)
      this.lifecycleWaiters.add(waiter)
    })
  }

  private installDebuggerListeners(): void {
    if (this.listenersInstalled) return
    const eventSource = debuggerEventSource(this.debugger)
    if (typeof eventSource.on !== 'function') return
    eventSource.on('message', this.onDebuggerMessage as (...args: unknown[]) => void)
    eventSource.on('detach', this.onDebuggerDetach)
    this.listenersInstalled = true
  }

  private removeDebuggerListeners(): void {
    if (!this.listenersInstalled) return
    const eventSource = debuggerEventSource(this.debugger)
    if (typeof eventSource.off === 'function') {
      eventSource.off('message', this.onDebuggerMessage as (...args: unknown[]) => void)
      eventSource.off('detach', this.onDebuggerDetach)
    } else if (typeof eventSource.removeListener === 'function') {
      eventSource.removeListener('message', this.onDebuggerMessage as (...args: unknown[]) => void)
      eventSource.removeListener('detach', this.onDebuggerDetach)
    }
    this.listenersInstalled = false
  }

  private resetTransportState(): void {
    javaScriptDialogs.cancelTarget(this.wc.id, 'cdp')
    this.dragInput.reset()
    this.domainsEnabled = false
    this.networkDomainSessions.clear()
    this.networkBuffer?.clear()
    this.mainFrameId = null
    this.oopifSessions.clear()
    this.frameSessions.clear()
    this.lifecycleEvents.clear()
    // The target is gone, so no lifecycle event will arrive for these waiters.
    // Release them now instead of leaving them to their timeouts.
    this.resolveLifecycleWaiters({ force: true })
  }

  private resetPageContext(): void {
    this.dragInput.reset()
    this.mainFrameId = null
    this.lifecycleEvents.clear()
    this.hooks.onMainFrameReset?.()
  }

  private handleDebuggerMessage(method: string, params: Record<string, unknown>, sessionId?: string): void {
    if (method.startsWith('Network.')) {
      if (this.networkCollectors > 0) this.networkBuffer?.handleEvent(method, params, sessionId || '')
      return
    }
    if (method === 'Page.javascriptDialogOpening') {
      const kind = params.type
      if (kind === 'alert' || kind === 'confirm' || kind === 'prompt' || kind === 'beforeunload') {
        javaScriptDialogs.openCdp(this.wc.id, {
          kind, origin: String(params.url ?? ''), message: String(params.message || (kind === 'beforeunload' ? 'Changes you made may not be saved.' : '')),
          ...(kind === 'prompt' ? { defaultValue: String(params.defaultPrompt ?? '') } : {}),
        }, response => {
          if (response.action === 'closed') return
          const decision = {
            accept: response.action === 'accept',
            ...(response.action === 'accept' && kind === 'prompt' ? { promptText: response.value ?? String(params.defaultPrompt ?? '') } : {}),
          }
          return sessionId
            ? this.debugger.sendCommand('Page.handleJavaScriptDialog', decision, sessionId)
            : this.debugger.sendCommand('Page.handleJavaScriptDialog', decision)
        })
      }
      return
    }
    if (method === 'Page.javascriptDialogClosed') {
      javaScriptDialogs.cancelTarget(this.wc.id)
      return
    }
    if (method === 'Target.attachedToTarget') {
      const attachedSessionId = typeof params.sessionId === 'string' ? params.sessionId : null
      const targetInfo = valueRecord(params.targetInfo)
      const targetId = typeof targetInfo.targetId === 'string' ? targetInfo.targetId : null
      if (attachedSessionId && targetId) {
        this.oopifSessions.set(targetId, attachedSessionId)
        const init = this.initializeAttachedTarget(attachedSessionId).catch(() => undefined)
        this.pendingAttachInits.add(init)
        void init.finally(() => this.pendingAttachInits.delete(init))
      }
      return
    }

    if (method === 'Target.detachedFromTarget') {
      const detachedSessionId = typeof params.sessionId === 'string' ? params.sessionId : null
      for (const [targetId, mappedSessionId] of this.oopifSessions) {
        if (mappedSessionId === detachedSessionId) this.oopifSessions.delete(targetId)
      }
      for (const [frameId, mappedSessionId] of this.frameSessions) {
        if (mappedSessionId === detachedSessionId) this.frameSessions.delete(frameId)
      }
      return
    }

    if (method === 'Page.frameStartedLoading' || method === 'Page.frameNavigated') {
      const frame = valueRecord(params.frame)
      const frameId = typeof params.frameId === 'string'
        ? params.frameId
        : typeof frame.id === 'string'
          ? frame.id
          : null
      // Electron reports the top-level session as an empty string. While the
      // main frame id is being re-resolved mid-navigation, fall back to the
      // remembered one so a same-process iframe's frameStartedLoading is not
      // mistaken for a main-frame navigation (which would clear readiness).
      const knownMainFrameId = this.mainFrameId ?? this.rememberedMainFrameId
      const isMainFrame = !sessionId && (
        method === 'Page.frameStartedLoading'
          ? (knownMainFrameId === null || frameId === knownMainFrameId)
          : (!frame.parentId || (knownMainFrameId !== null && frameId === knownMainFrameId))
      )
      if (isMainFrame) {
        if (method === 'Page.frameNavigated') {
          javaScriptDialogs.cancelTarget(this.wc.id, 'cdp')
          this.networkBuffer?.markNavigation()
        }
        this.resetPageContext()
      }
      return
    }

    if (method === 'Runtime.executionContextDestroyed' || method === 'Runtime.executionContextsCleared') {
      if (!sessionId) this.hooks.onMainExecutionContextDestroyed?.()
      return
    }

    // Lifecycle state describes the main document. Events from out-of-process
    // iframes arrive on child sessions, and same-process iframes tag
    // Page.lifecycleEvent with their own frameId; neither may release a waiter
    // that is holding for the new main document. Electron reports the
    // top-level session as an empty string, not undefined, so test truthiness.
    if (sessionId) return

    if (method === 'Page.domContentEventFired') {
      this.markLifecycleEvent('domcontentloaded')
      return
    }

    if (method === 'Page.loadEventFired') {
      this.markLifecycleEvent('load')
      return
    }

    if (method === 'Page.lifecycleEvent') {
      const frameId = typeof params.frameId === 'string' ? params.frameId : null
      const mainFrameId = this.mainFrameId ?? this.rememberedMainFrameId
      if (frameId && mainFrameId !== null && frameId !== mainFrameId) return
      const name = String(params.name || '').toLowerCase()
      if (name === 'domcontentloaded') this.markLifecycleEvent('domcontentloaded')
      if (name === 'load') this.markLifecycleEvent('load')
    }
  }

  private markLifecycleEvent(state: LifecycleState): void {
    this.lifecycleEvents.add(state)
    if (state === 'load') this.lifecycleEvents.add('domcontentloaded')
    this.resolveLifecycleWaiters()
  }

  private resolveLifecycleWaiters({ force = false }: { force?: boolean } = {}): void {
    for (const waiter of Array.from(this.lifecycleWaiters)) {
      if (!force && !this.hasLifecycleState(waiter.state)) continue
      this.lifecycleWaiters.delete(waiter)
      waiter.resolve()
    }
  }

  private async enableDomains(): Promise<void> {
    // Network is not enabled by default: it streams every request/response of
    // every page and frame into the main process. The network buffer is its one
    // consumer and turns it on (see ensureNetworkDomain).
    for (const method of [
      'Page.enable',
      'Runtime.enable',
      'DOM.enable',
    ]) {
      await this.sendBestEffort(method)
    }
    // Before any navigation the agent starts, so the first data load is seen.
    if (this.networkBuffer && this.networkCollectors > 0) await this.ensureNetworkDomain()
    await this.sendBestEffort('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    })
    await this.sendBestEffort('Page.setLifecycleEventsEnabled', { enabled: true })
    this.domainsEnabled = true
  }

  /**
   * Starts buffering for one controller of this tab (no-op without the network
   * buffer). The returned function ends it; when the last controller lets go
   * the Network domain is switched off and the buffer emptied, so nothing the
   * user loads afterwards is kept.
   */
  async acquireNetworkCollection(): Promise<() => Promise<void>> {
    if (!this.networkBuffer) return async () => undefined
    this.networkCollectors += 1
    if (this.networkCollectors === 1 && this.debugger.isAttached() && this.domainsEnabled) {
      await this.ensureNetworkDomain()
      for (const sessionId of new Set(this.oopifSessions.values())) await this.ensureNetworkDomain(sessionId)
    }
    let released = false
    return async () => {
      if (released) return
      released = true
      this.networkCollectors -= 1
      if (this.networkCollectors > 0) return
      const sessions = Array.from(this.networkDomainSessions)
      this.networkDomainSessions.clear()
      this.networkBuffer?.clear()
      if (!this.debugger.isAttached()) return
      for (const sessionId of sessions) await this.sendBestEffort('Network.disable', {}, sessionId || undefined)
    }
  }

  /**
   * Enable the CDP Network domain for a session. Only the network buffer calls
   * this today. TODO(browser-harness): investigate whether Network events
   * (requestWillBeSent / loadingFinished, or a network-idle signal derived
   * from them) give the agent a better "page is done loading" signal than the
   * `load` event that `goto` waits on today, and whether
   * `tab.network.captureResponses` should read the buffer instead of patching
   * fetch/XHR in the page.
   */
  async ensureNetworkDomain(sessionId = ''): Promise<void> {
    if (this.networkDomainSessions.has(sessionId)) return
    this.networkDomainSessions.add(sessionId)
    await this.sendBestEffort('Network.enable', { ...NETWORK_ENABLE_PARAMS }, sessionId || undefined)
  }

  /**
   * Initializes a newly-attached subordinate session (typically an OOPIF) so
   * it emits the same Page/Runtime/DOM/Network events as the top-level
   * session, then defers to the consumer hook for any additional install
   * (e.g. the RadiusBrowserHarness helper).
   */
  private async initializeAttachedTarget(sessionId: string): Promise<void> {
    for (const method of [
      'Page.enable',
      'Runtime.enable',
      'DOM.enable',
    ]) {
      await this.sendBestEffort(method, {}, sessionId)
    }
    if (this.networkCollectors > 0 && this.networkDomainSessions.has('')) await this.ensureNetworkDomain(sessionId)
    await this.sendBestEffort('Page.setLifecycleEventsEnabled', { enabled: true }, sessionId)
    await this.recordSessionFrames(sessionId)
    if (this.hooks.onAttachedTarget) {
      await this.hooks.onAttachedTarget(sessionId).catch(() => undefined)
    }
  }

  /**
   * Records the frameId(s) owned by a subordinate session so
   * `getSessionForFrame` can route into an OOPIF. The session's frame tree root
   * is the OOPIF content frame; same-process descendants share the session.
   */
  private async recordSessionFrames(sessionId: string): Promise<void> {
    const result = await this.sendBestEffort('Page.getFrameTree', {}, sessionId)
    const collect = (node: Record<string, unknown>): void => {
      const frame = valueRecord(node.frame)
      const frameId = typeof frame.id === 'string' ? frame.id : null
      if (frameId) this.frameSessions.set(frameId, sessionId)
      const children = Array.isArray(node.childFrames) ? node.childFrames : []
      for (const child of children) collect(valueRecord(child))
    }
    collect(valueRecord(result.frameTree))
  }
}
