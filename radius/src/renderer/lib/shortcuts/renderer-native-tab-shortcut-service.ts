import type { BrowserShortcutId } from '@shared/shortcuts/contracts'
import type { NativeBrowserShellTabsSource } from '@renderer/features/native-shell/native-browser-shell-tabs-source'
import { getWindowNativeBrowserShellApplicationController } from '@renderer/features/native-shell/native-browser-shell-application-controller'
import { resolvePinnedTabCloseShortcutTarget } from '@renderer/features/tabs/lib/pinned-tab-close-shortcut'
import {
  rendererTabContentRuntimeService,
} from '@renderer/features/tabs/runtime/renderer-tab-content-runtime-service'
import {
  runFocusedTerminalShortcut,
  type TerminalShortcutAction,
} from '@renderer/features/terminal/terminal-shortcut-scope'
import {
  recordBenchmarkDuration,
  recordBenchmarkEvent,
} from '@renderer/features/tabs/lib/benchmark-diagnostics'
import {
  rendererBrowserShortcutRegistry,
  type RendererBrowserShortcutRegistry,
} from './renderer-browser-shortcut-registry'

const OWNED_SHORTCUTS = [
  'tabs.new',
  'tabs.new-web',
  'tabs.new-in-active-group',
  'tabs.close',
  'tabs.previous',
  'tabs.next',
  'tabs.select-1',
  'tabs.select-2',
  'tabs.select-3',
  'tabs.select-4',
  'tabs.select-5',
  'tabs.select-6',
  'tabs.select-7',
  'tabs.select-8',
  'tabs.select-9',
  'tabs.move-left',
  'tabs.move-right',
] as const satisfies readonly BrowserShortcutId[]

type OwnedShortcut = (typeof OWNED_SHORTCUTS)[number]

export interface RendererNativeTabShortcutRuntime {
  closeActiveTabFromShortcut: () => Promise<boolean>
  reorderTabFromShortcut: (tabId: number, newIndex: number) => boolean
  runFocusedContentTerminalShortcut: (action: TerminalShortcutAction) => boolean
  switchToAdjacentTabSlotFromShortcut: (direction: -1 | 1) => boolean
  switchToTabSlotFromShortcut: (target: number | 'last') => boolean
}

export interface RendererNativeTabShortcutServiceHost {
  reportFailure: (operation: BrowserShortcutId, error: unknown) => void
}

export interface RendererNativeTabShortcutApplication {
  openNewTabSearch: () => Promise<boolean>
  addTabToActiveGroupFromShortcut: () => Promise<number | null>
  /** Wrecking ball: Cmd+T opens a chat in the current folder. */
  newChatInCurrentFolder: () => Promise<number | null>
}

type LocalTerminalShortcutRunner = (action: TerminalShortcutAction) => boolean

function nowMs(): number {
  return typeof globalThis.performance?.now === 'function'
    ? globalThis.performance.now()
    : Date.now()
}

/**
 * Native-mode owner for tab keyboard policy.
 *
 * Electron and TabWorkspaceModel remain authoritative for every committed
 * mutation. This service owns only command arbitration and the policy that
 * must happen before a mutation: terminal precedence, pinned-tab close
 * behavior, and exact slot/index targeting. React registrations remain lower
 * priority compatibility fallbacks for non-native windows.
 */
export class RendererNativeTabShortcutService {
  private readonly owner = {}
  private source: Pick<NativeBrowserShellTabsSource, 'getSnapshot'> | null = null
  private releases: Array<() => void> = []
  private pendingCloses = 0
  private drainingCloses = false
  private closeGeneration = 0

  constructor(
    private readonly registry: Pick<RendererBrowserShortcutRegistry, 'register'>,
    private readonly runtime: RendererNativeTabShortcutRuntime,
    private readonly runLocalTerminalShortcut: LocalTerminalShortcutRunner,
    private readonly host: RendererNativeTabShortcutServiceHost,
    private readonly application: RendererNativeTabShortcutApplication,
  ) {}

  update(source: Pick<NativeBrowserShellTabsSource, 'getSnapshot'>): void {
    this.source = source
    if (this.releases.length > 0) return
    this.releases = OWNED_SHORTCUTS.map((id) => (
      this.registry.register(id, this.owner, () => this.execute(id))
    ))
  }

  stop(): void {
    this.source = null
    this.pendingCloses = 0
    this.closeGeneration += 1
    for (const release of this.releases.splice(0)) release()
  }

  private execute(id: OwnedShortcut): void {
    const snapshot = this.source?.getSnapshot()
    if (!snapshot) return

    switch (id) {
      case 'tabs.new':
        this.createTab(snapshot)
        return
      case 'tabs.close':
        this.pendingCloses += 1
        void this.drainCloses()
        return
      case 'tabs.new-web':
        this.runAsync(id, this.application.openNewTabSearch())
        return
      case 'tabs.new-in-active-group':
        this.runAsync(id, this.application.addTabToActiveGroupFromShortcut())
        return
      case 'tabs.previous':
        this.runtime.switchToAdjacentTabSlotFromShortcut(-1)
        return
      case 'tabs.next':
        this.runtime.switchToAdjacentTabSlotFromShortcut(1)
        return
      case 'tabs.move-left':
        this.moveActiveTab(snapshot, -1)
        return
      case 'tabs.move-right':
        this.moveActiveTab(snapshot, 1)
        return
      default:
        this.selectNumberedTab(id)
    }
  }

  private createTab(
    snapshot: ReturnType<NativeBrowserShellTabsSource['getSnapshot']>,
  ): void {
    const startedAtMs = nowMs()
    recordBenchmarkEvent('shortcut.tabs.new.received', {
      activeTabId: snapshot.activeTabId,
      tabCount: snapshot.tabs.length,
    })
    const handledByTerminal = this.routeTerminalShortcut('new-tab')
    if (handledByTerminal) {
      recordBenchmarkDuration('shortcut.tabs.new.total', startedAtMs, {
        handledBy: handledByTerminal,
      })
      return
    }

    recordBenchmarkEvent('shortcut.tabs.new.addTabDispatch', {
      activeTabId: snapshot.activeTabId,
      tabCount: snapshot.tabs.length,
    })
    globalThis.queueMicrotask?.(() => {
      const latest = this.source?.getSnapshot()
      recordBenchmarkDuration('shortcut.tabs.new.microtaskAfterDispatch', startedAtMs, {
        activeTabId: latest?.activeTabId ?? null,
        tabCount: latest?.tabs.length ?? 0,
      })
    })
    if (typeof globalThis.requestAnimationFrame === 'function') {
      globalThis.requestAnimationFrame(() => {
        const latest = this.source?.getSnapshot()
        recordBenchmarkDuration('shortcut.tabs.new.nextAnimationFrameAfterDispatch', startedAtMs, {
          activeTabId: latest?.activeTabId ?? null,
          tabCount: latest?.tabs.length ?? 0,
        })
      })
    }
    void this.application.newChatInCurrentFolder().then((tabId) => {
      if (tabId === null) throw new Error('A new chat could not be opened.')
      recordBenchmarkDuration('shortcut.tabs.new.total', startedAtMs, {
        handledBy: 'folder-chat',
        tabCountAfter: this.source?.getSnapshot().tabs.length ?? 0,
        tabId,
      })
    }).catch((error) => {
      recordBenchmarkDuration('shortcut.tabs.new.failed', startedAtMs, {
        error: error instanceof Error ? error.message : String(error),
      })
      this.host.reportFailure('tabs.new', error)
    })
  }

  private async drainCloses(): Promise<void> {
    if (this.drainingCloses) return
    this.drainingCloses = true
    const generation = this.closeGeneration
    try {
      while (this.pendingCloses > 0 && generation === this.closeGeneration) {
        this.pendingCloses -= 1
        // Resolve each target only after the preceding native close settles.
        // Repeated keypresses must not hit the close service's in-flight
        // deduplication fence for the same stale active pane.
        const latest = this.source?.getSnapshot()
        if (!latest) break
        try { await this.closeTab(latest) }
        catch (error) { this.host.reportFailure('tabs.close', error) }
      }
    } finally {
      this.drainingCloses = false
      if (this.pendingCloses > 0 && this.source) void this.drainCloses()
    }
  }

  private async closeTab(
    snapshot: ReturnType<NativeBrowserShellTabsSource['getSnapshot']>,
  ): Promise<void> {
    const startedAtMs = nowMs()
    recordBenchmarkEvent('shortcut.tabs.close.received', {
      activeTabId: snapshot.activeTabId,
      tabCount: snapshot.tabs.length,
    })
    const handledByTerminal = this.routeTerminalShortcut('close-tab')
    if (handledByTerminal) {
      recordBenchmarkDuration('shortcut.tabs.close.total', startedAtMs, {
        handledBy: handledByTerminal,
      })
      return
    }

    const activeTab = snapshot.activeTabId === null
      ? null
      : snapshot.tabs.find((tab) => tab.tabId === snapshot.activeTabId) ?? null
    if (!activeTab) {
      recordBenchmarkDuration('shortcut.tabs.close.total', startedAtMs, {
        handledBy: 'no-active-tab',
      })
      return
    }

    const pinnedTarget = resolvePinnedTabCloseShortcutTarget(
      activeTab,
      snapshot.tabs,
      snapshot.splitLayout,
    )
    if (pinnedTarget !== undefined) {
      if (pinnedTarget !== null) {
        await snapshot.setActiveTab(pinnedTarget)
      }
      recordBenchmarkDuration('shortcut.tabs.close.total', startedAtMs, {
        handledBy: 'pinned-close-target',
        pinnedCloseShortcutTarget: pinnedTarget,
      })
      return
    }

    await this.runtime.closeActiveTabFromShortcut().then(() => {
      recordBenchmarkDuration('shortcut.tabs.close.total', startedAtMs, {
        handledBy: 'tabs-runtime',
        tabCountAfter: this.source?.getSnapshot().tabs.length ?? 0,
      })
    }).catch((error) => {
      this.host.reportFailure('tabs.close', error)
    })
  }

  private routeTerminalShortcut(
    action: TerminalShortcutAction,
  ): 'local-terminal' | 'content-terminal' | null {
    if (this.runLocalTerminalShortcut(action)) return 'local-terminal'
    if (this.runtime.runFocusedContentTerminalShortcut(action)) return 'content-terminal'
    return null
  }

  private moveActiveTab(
    snapshot: ReturnType<NativeBrowserShellTabsSource['getSnapshot']>,
    direction: -1 | 1,
  ): void {
    if (snapshot.activeTabId === null) return
    const currentIndex = snapshot.tabs.findIndex((tab) => tab.tabId === snapshot.activeTabId)
    const targetIndex = currentIndex + direction
    if (currentIndex < 0 || targetIndex < 0 || targetIndex >= snapshot.tabs.length) return
    this.runtime.reorderTabFromShortcut(snapshot.activeTabId, targetIndex)
  }

  private selectNumberedTab(id: Extract<OwnedShortcut, `tabs.select-${number}`>): void {
    const number = Number(id.slice('tabs.select-'.length))
    this.runtime.switchToTabSlotFromShortcut(number === 9 ? 'last' : number - 1)
  }

  private runAsync(id: BrowserShortcutId, operation: Promise<unknown>): void {
    void operation.catch((error) => this.host.reportFailure(id, error))
  }
}

export const rendererNativeTabShortcutService = new RendererNativeTabShortcutService(
  rendererBrowserShortcutRegistry,
  rendererTabContentRuntimeService,
  runFocusedTerminalShortcut,
  {
    reportFailure: (operation, error) => {
      console.error(`[browser-shortcuts] ${operation} failed`, error)
    },
  },
  {
    openNewTabSearch: () => getWindowNativeBrowserShellApplicationController().openNewTabSearch(),
    addTabToActiveGroupFromShortcut: () => (
      getWindowNativeBrowserShellApplicationController().addTabToActiveGroupFromShortcut()
    ),
    newChatInCurrentFolder: () => (
      getWindowNativeBrowserShellApplicationController().newChatInCurrentFolder()
    ),
  },
)
