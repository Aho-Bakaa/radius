import type { BrowserWindow } from 'electron'
import { NATIVE_BROWSER_SHELL_INTENT_EVENT } from '@shared/native-shell/contracts'
import type { WindowPresentation } from '@shared/browser-runtime/appkit-projection'
import { getMainNativeShellPort } from '../features/native-shell/native-browser-shell'
import { BrowserWindowSession } from './window-session'
import { electronWindowDriver, resolveCloseCommand, type NativeSessionWindow, type WindowSessionPolicy } from './electron-window-driver'
import { MainAppKitAdapter } from './main-appkit-adapter'
import type { BrowserWindowCommand, BrowserWindowCloseBatchResult } from '@shared/browser-runtime/window-session'
import { onWindowClosed } from './window-lifetime'
import type { CapabilityRegistration } from '@inspector/browser-runtime'
import { WindowFaviconService } from './window-favicons'
import { WindowTerminalBridge, type TerminalSurfaceWindow } from './window-terminal'
import { observeCloseSelectionFocus } from './close-selection-focus'
import { NEWTAB_URL } from '@shared/internal-pages/urls'
import { generateFolderName } from '@shared/tabs/folder-names'

export interface RadiusWindowPolicy extends WindowSessionPolicy {
  authorize(): Promise<boolean>
  authorizationChanged?(authorized: boolean): void
  presentation(): WindowPresentation
  nativeChrome: boolean
  /** Radius policy for a fresh browser window, not generic runtime behavior. */
  initializeEmptyWindow?: boolean
  /** An incoming URL is the initial tab, not a second tab after a new-tab page. */
  initialUrl?: string
  /** Applied after an accepted native close, never after a rejected prompt.
   * Normal browser windows keep an empty workspace; replacement is opt-in. */
  lastTabDisposition?: 'none' | 'replace' | 'close-window'
  capabilities?: readonly CapabilityRegistration[]
  /** Core input services which must be ready before the window accepts keys. */
  readyCapabilities?: readonly string[]
  closeTab?(tabId: number, authorize: () => boolean, recordRecentlyClosed?: boolean): Promise<{ closed: boolean }>
  /** Wait for removal/rebinding of the closed viewport before native focus. */
  requestCloseFocus?(tabId: number, removedHandleId: number): void
  closeTabs?(tabIds: readonly number[], authorize: () => boolean, expectedRevision?: number, expectedModelRevision?: string, expectedLayoutRevision?: string, expectedGroupMetadata?: Record<string, string>, closeGroupId?: number): Promise<BrowserWindowCloseBatchResult>
  ready(): void
}

/** Product policy is injected here; the session and adapters have no auth dependency. */
export class RadiusWindowRuntime {
  readonly session: BrowserWindowSession
  readonly adapter: MainAppKitAdapter | null
  private authorized = false
  private generation = 0
  private disposed = false
  private initialized = false
  private authorizationPending: Promise<void> = Promise.resolve()
  private rejectClosed: (error: Error) => void = () => {}
  private readonly closed = new Promise<never>((_resolve, reject) => { this.rejectClosed = reject })
  private readonly host: BrowserWindow['webContents']
  private offClosed = () => {}
  private readonly favicons: WindowFaviconService
  private readonly terminal: WindowTerminalBridge

  constructor(private readonly window: BrowserWindow, private readonly policy: RadiusWindowPolicy,
    private readonly report: (error: unknown) => void = console.error) {
    void this.closed.catch(() => {})
    // BrowserWindow.webContents throws after native window destruction. Keep
    // the EventEmitter reference for closed-event cleanup, never reacquire it.
    const host = this.host = window.webContents
    const driver = electronWindowDriver(window as BrowserWindow & NativeSessionWindow, {
      ...policy,
      confirmBeforeUnload: async (tabId, isReload) => {
        const generation = this.generation
        if (!this.authorized) return false
        const accepted = await policy.confirmBeforeUnload(tabId, isReload)
        return accepted && !this.disposed && this.authorized && this.generation === generation
      },
    })
    this.session = new BrowserWindowSession({ ...driver,
      capabilities: policy.capabilities,
      authorize: () => this.authorized && !this.disposed,
      captureAuthorization: () => this.captureAuthorization(),
      execute: async intent => {
        // Capture the native target before policy can await loading undo or a
        // beforeunload prompt. Never retarget to a later active renderer tab.
        const command = resolveCloseCommand(window as BrowserWindow & NativeSessionWindow, intent)
        if (!command) return { closed: false }
        const generation = this.generation
        const singleClose = command.type === 'close' || command.type === 'close-page'
        const closingIds = singleClose ? [command.tabId] : command.type === 'close-tabs' ? command.tabIds : []
        const releaseFocus = closingIds.length && policy.requestCloseFocus
          ? observeCloseSelectionFocus(this.session, window, closingIds, this.captureAuthorization(),
            (id, removedHandleId) => policy.requestCloseFocus?.(id, removedHandleId)) : () => {}
        let result: unknown
        try {
          result = singleClose && policy.closeTab
          ? await policy.closeTab(command.tabId, this.captureAuthorization(), command.type !== 'close-page')
          : command.type === 'close-tabs' && policy.closeTabs
          ? await policy.closeTabs(command.tabIds, this.captureAuthorization(), command.expectedRevision, command.expectedModelRevision, command.expectedLayoutRevision, command.expectedGroupMetadata, command.closeGroupId)
          : await driver.execute(command)
        } catch (error) { releaseFocus(); throw error }
        const acceptedClose = singleClose ? (result as { closed: boolean }).closed === true
          : command.type === 'close-tabs' && (result as BrowserWindowCloseBatchResult).closedTabIds.length > 0
        releaseFocus(singleClose && acceptedClose ? [command.tabId]
          : command.type === 'close-tabs' ? (result as BrowserWindowCloseBatchResult).closedTabIds : [])
        if (!acceptedClose
          || !policy.lastTabDisposition || policy.lastTabDisposition === 'none' || this.disposed || !this.authorized
          || this.generation !== generation || window.isDestroyed()) return result
        // Beforeunload is asynchronous. Re-read Chromium after acceptance: a
        // concurrent open/close may have changed whether this was the last tab.
        // Never create a replacement from the pre-command renderer projection.
        if (driver.read().ids.length !== 0) return result
        if (policy.lastTabDisposition === 'close-window') window.close()
        else await driver.execute({ type: 'open', url: NEWTAB_URL })
        return result
      },
    }, report, `browser-window:${window.id}`)
    this.session.start()
    this.terminal = new WindowTerminalBridge(window as BrowserWindow & TerminalSurfaceWindow, () => this.isAuthorized(),
      undefined, report, () => this.session.getSnapshot().model.states, () => this.captureAuthorization())
    const imageWindow = window as BrowserWindow & {
      getBrowserTabFavicon(tabId: number, size: number): Promise<{ pageUrl: string; dataUrl: string }>
    }
    if (policy.nativeChrome && typeof imageWindow.getBrowserTabFavicon !== 'function') {
      throw Error('The Electron fork must provide BrowserWindow.getBrowserTabFavicon()')
    }
    this.favicons = new WindowFaviconService({
      read: () => this.session.getSnapshot().model,
      observe: changed => this.session.subscribe(changed),
      observeImage: changed => {
        const listener = (_event: unknown, tabId: number) => changed(tabId)
        host.on('browser-tab-favicon-updated' as never, listener)
        return () => host.removeListener('browser-tab-favicon-updated' as never, listener)
      },
      image: tabId => imageWindow.getBrowserTabFavicon(tabId, 32),
      changed: () => this.adapter?.refresh(),
    })
    if (policy.nativeChrome) {
      const port = getMainNativeShellPort()
      this.adapter = new MainAppKitAdapter(this.session, {
        show: (state, intent) => port.show(host, state, intent),
        update: state => port.update(host, state),
        hide: shellId => port.hide(host, shellId),
        acknowledge: result => port.acknowledge(result),
        showTabMenu: request => port.showContextMenu(host, policy.presentation().shellId, request),
        forward: intent => { if (!host.isDestroyed()) host.send(NATIVE_BROWSER_SHELL_INTENT_EVENT, intent) },
      }, () => ({ ...policy.presentation(), favicons: this.favicons.images }), report)
    } else this.adapter = null
    if (policy.nativeChrome) this.favicons.start()
    host.on('did-start-navigation', this.navigation)
    host.on('render-process-gone', this.detached)
    host.on('browser-tab-close-requested' as never, this.pageClose)
    this.offClosed = onWindowClosed(window, this.dispose)
    void this.refreshAuthorization()
  }

  private readonly navigation = (_event: unknown, _url: string, inPlace: boolean, main: boolean) => {
    if (main && !inPlace) this.detached()
  }
  private readonly detached = () => { this.adapter?.detach() }

  private readonly pageClose = (event: { preventDefault(): void }, tabId: number): void => {
    // Claim synchronously, including while authorization is revoked. Letting
    // the renderer retry would bypass this window session's policy boundary.
    event.preventDefault()
    if (!Number.isSafeInteger(tabId) || tabId <= 0 || tabId > 0x7fff_ffff) {
      this.report(new Error('Invalid native page-close identity'))
      return
    }
    void this.session.execute({ type: 'close-page', tabId }).catch(this.report)
  }

  refreshAuthorization(): Promise<void> {
    const pending = this.applyAuthorization()
    this.authorizationPending = pending
    return pending
  }

  isAuthorized(): boolean { return this.authorized && !this.disposed }

  captureAuthorization(): () => boolean {
    const generation = this.generation
    return () => this.isAuthorized() && generation === this.generation
  }

  /** Main intents may arrive before initial auth settles, with no UI mounted. */
  async executeWhenReady(command: BrowserWindowCommand): Promise<unknown> {
    if (this.isAuthorized()) return this.session.execute(command)
    const authorized = await this.whenAuthorized()
    if (!authorized()) throw new Error('Browser window authorization changed')
    return this.session.execute(command)
  }

  async whenAuthorized(): Promise<() => boolean> {
    while (!this.disposed) {
      const pending = this.authorizationPending
      await Promise.race([pending, this.closed])
      if (pending !== this.authorizationPending) continue
      const authorized = this.captureAuthorization()
      if (!authorized()) throw new Error('Browser window is not authorized')
      return authorized
    }
    throw new Error('Browser window is closed')
  }

  private async applyAuthorization(): Promise<void> {
    if (this.disposed) return
    const generation = ++this.generation
    // Revoke immediately; a slow earlier authentication read cannot reopen chrome.
    this.authorized = false
    this.notifyAuthorization()
    this.adapter?.dispose()
    try {
      const allowed = await this.policy.authorize()
      if (this.disposed || generation !== this.generation || this.window.isDestroyed()) return
      this.authorized = allowed
      this.notifyAuthorization()
      if (allowed) {
        if (!this.initialized) {
          this.initialized = true
          try {
            if (this.policy.initializeEmptyWindow && this.session.getSnapshot().model.ids.length === 0) {
              if (this.policy.initialUrl) await this.session.execute({ type: 'open', url: this.policy.initialUrl })
              else await this.openFirstFolderChat()
            }
          } catch (error) { this.initialized = false; throw error }
        }
        await Promise.all((this.policy.readyCapabilities ?? []).map(id => this.session.capabilities.prepare(id)))
        if (this.disposed || generation !== this.generation || !this.authorized) return
        this.adapter?.start()
        this.policy.ready()
      }
    } catch (error) {
      if (!this.disposed && generation === this.generation) { this.authorized = false; this.notifyAuthorization(); this.report(error) }
    }
  }

  /**
   * Wrecking ball: an empty window starts with one chat inside a first folder
   * rather than a blank page. A chat that could not be grouped is still usable,
   * so a failed grouping is reported without failing startup.
   */
  private async openFirstFolderChat(): Promise<void> {
    let tabId: number | undefined
    try {
      const receipt = await this.session.execute({ type: 'capability', capability: 'tab-creation', command: 'open',
        argument: { url: NEWTAB_URL } }) as { tabId?: unknown } | null
      if (Number.isSafeInteger(receipt?.tabId)) tabId = receipt?.tabId as number
    } catch (error) {
      this.report(error)
    }
    if (tabId === undefined) {
      await this.session.execute({ type: 'open', url: NEWTAB_URL })
      return
    }
    try {
      await this.session.execute({ type: 'capability', capability: 'tab-groups', command: 'create',
        argument: { tabId, name: generateFolderName() } })
    } catch (error) {
      this.report(error)
    }
  }

  /** Set by the window owner: whether a preloaded chat page can be promoted now. */
  chatWarmAvailable: (() => boolean) | null = null

  /**
   * Wrecking ball: Cmd+T opens a chat in the folder that holds the active tab.
   * Outside a folder, or when that folder refuses the tab, it starts a folder.
   */
  async openChatInCurrentFolder(): Promise<void> {
    if (!this.isAuthorized()) {
      const authorized = await this.whenAuthorized()
      if (!authorized()) throw new Error('Browser window authorization changed')
    }
    const model = this.session.getSnapshot().model
    const groupId = model.states.find(tab => tab.id === model.activeTabId)?.groupId
    if (groupId !== undefined && Number.isSafeInteger(groupId) && groupId > 0) {
      const folder = `native-${groupId}`
      // Fast path: plain creation can promote the pre-warmed chat page, which
      // grouped creation cannot. Open it, then move it into the folder. The
      // sidebar is shown only the final state, so the row never appears at its
      // default position first.
      const openAndPlace = async (): Promise<boolean> => {
        let tabId: number | undefined
        try {
          const receipt = await this.session.execute({ type: 'capability', capability: 'tab-creation', command: 'open',
            argument: { url: NEWTAB_URL } }) as { tabId?: unknown } | null
          if (Number.isSafeInteger(receipt?.tabId)) tabId = receipt?.tabId as number
        } catch (error) {
          this.report(error)
        }
        if (tabId === undefined) return false
        try {
          await this.session.execute({ type: 'capability', capability: 'tab-groups', command: 'join',
            argument: { tabId, groupId: folder } })
        } catch (error) {
          // The chat exists and is usable; it only failed to enter the folder.
          this.report(error)
        }
        return true
      }
      // Without a preloaded page there is nothing to promote, so create the
      // chat directly in its folder: one native step instead of create, select
      // and move.
      const openInFolder = async (): Promise<boolean> => {
        try {
          await this.session.execute({ type: 'capability', capability: 'group-creation', command: 'open',
            argument: { groupId: folder } })
          return true
        } catch (error) {
          this.report(error)
          return false
        }
      }
      const place = (): Promise<boolean> => this.adapter ? this.adapter.coalesce(openAndPlace) : openAndPlace()
      if (this.chatWarmAvailable?.() === true) {
        if (await place() || await openInFolder()) return
      } else if (await openInFolder() || await place()) return
    }
    await this.openFirstFolderChat()
  }

  refreshPresentation(): void { this.adapter?.refresh() }
  private notifyAuthorization(): void {
    this.terminal?.refresh()
    try { this.policy.authorizationChanged?.(this.isAuthorized()) }
    catch (error) { this.report(error) }
  }

  readonly dispose = (): void => {
    if (this.disposed) return
    this.disposed = true
    this.rejectClosed(new Error('Browser window is closed'))
    this.generation++
    this.authorized = false
    this.notifyAuthorization()
    this.host.removeListener('did-start-navigation', this.navigation)
    this.host.removeListener('render-process-gone', this.detached)
    this.host.removeListener('browser-tab-close-requested' as never, this.pageClose)
    this.offClosed()
    this.favicons.dispose()
    this.terminal.dispose()
    this.adapter?.dispose()
    this.session.dispose()
  }
}
