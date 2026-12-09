import assert from 'node:assert/strict'
import test from 'node:test'
import * as Sentry from '@sentry/react'
import { nativeCommandFailureEvent, type NativeCommandFailureEvent } from '../../src/renderer/features/native-shell/native-command-failure.ts'

import {
  getRendererNativeBrowserShellId,
  NativeBrowserShellSession,
  NativeBrowserShellSessionController,
  type NativeBrowserShellTransport,
} from '../../src/renderer/features/native-shell/native-browser-shell-session.ts'
import {
  NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
  type NativeBrowserShellCommandResult,
  type NativeBrowserShellIntent,
  type NativeBrowserShellState,
} from '../../src/shared/native-shell/contracts.ts'
import {
  nativeTabCloseFailureAttachment,
  nativeTabCloseFailureEvent,
  type NativeTabCloseFailure,
} from '../../src/renderer/features/native-shell/native-tab-close-failure.ts'
import {
  nativeWindowListsTab,
  rendererTabCloseDiagnostics,
  readNativeCloseDiagnostics,
  TabCloseDiagnostics,
} from '../../src/renderer/features/tabs/runtime/tab-close-diagnostics.ts'
import {
  dispatchNativeBrowserShellIntent,
  type NativeBrowserShellCommandActions,
  type NativeBrowserShellIntentEffects,
  type NativeBrowserShellIntentDispatchOutcome,
} from '../../src/renderer/features/native-shell/native-browser-shell-intents.ts'
import { RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER } from '../../src/shared/observability/sentry-config.ts'
import { projectIdForRootPath } from '../../src/renderer/features/chat/lib/chat-project-domain.ts'
import { projectChatGroupId } from '../../src/renderer/features/tabs/groups/tab-groups.ts'

test('renderer native shell identity is stable outside React lifecycle', () => {
  const first = getRendererNativeBrowserShellId()
  const second = getRendererNativeBrowserShellId()
  assert.equal(second, first)
  assert.match(first, /^native-browser-shell:/)
})

function makeState(
  overrides: Partial<NativeBrowserShellState> = {},
): NativeBrowserShellState {
  return {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    revision: 1,
    nativeRevision: 2,
    nativeLayoutRevision: 3,
    shellId: 'native-session-test',
    profileName: 'Profile',
    accentColor: '#3366ff',
    dark: false,
    sidebarCollapsed: false,
    activeTabId: null,
    sidebarWidth: 220,
    sidebarMinimumWidth: 180,
    contentFullscreen: false,
    contentFullscreenWebContentsId: null,
    browserContentHidden: false,
    singlePaneLayout: {
      layoutRevision: 1,
      enabled: false,
      targetWebContentsId: null,
      bookmarksVisible: false,
      extensionToolbarVisible: false,
      terminalActionVisible: false,
      terminalActionEnabled: false,
      diffActionVisible: false,
      siteMenuVisible: false,
    },
    splitPaneToolbars: [],
    addressBarPresentation: {
      tabId: null,
      url: '',
      displayTitle: null,
      displaySubtitle: null,
      displayPathLabel: null,
      displayPathLabelTrailingSlash: false,
      loading: false,
      loadProgress: 1,
      zoomPercent: null,
      zoomSequence: null,
      zoomCommand: null,
      zoomOccurredAtMs: null,
    },
    nativeSplitControlEnabled: false,
    projectsCollapsed: false,
    tabs: [],
    tabGroups: [],
    tabSections: [],
    splitLayout: {
      slots: [],
      activeSlotId: null,
      focusedCellId: null,
    },
    ...overrides,
  }
}

function makeIntent(
  commandId: string,
  revisions: { workspace?: number; native?: number; layout?: number } = {},
): NativeBrowserShellIntent & { action: 'new-tab' } {
  return {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    commandId,
    sourceRevision: revisions.workspace ?? 1,
    sourceNativeRevision: revisions.native ?? 2,
    sourceNativeLayoutRevision: revisions.layout ?? 3,
    shellId: 'native-session-test',
    action: 'new-tab',
  }
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, reject, resolve }
}

async function flushPromises(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

class FakeNativeBrowserShellTransport implements NativeBrowserShellTransport {
  readonly commandFailures: NativeCommandFailureEvent[] = []
  reportCommandFailure = (event: NativeCommandFailureEvent): void => { this.commandFailures.push(event) }
  readonly closeFailures: NativeTabCloseFailure[] = []
  acknowledgeResult = true
  reportCloseFailure = (failure: NativeTabCloseFailure): void => { this.closeFailures.push(failure) }
  readonly acknowledgements: NativeBrowserShellCommandResult[] = []
  readonly hiddenShellIds: string[] = []
  readonly shownStates: NativeBrowserShellState[] = []
  readonly updatedStates: NativeBrowserShellState[] = []
  listener: ((intent: NativeBrowserShellIntent) => void) | null = null
  showResult: Promise<boolean> = Promise.resolve(true)
  updateResult: Promise<boolean> = Promise.resolve(true)
  unsubscribeCount = 0

  acknowledgeCommand = async (result: NativeBrowserShellCommandResult): Promise<boolean> => {
    this.acknowledgements.push(result)
    return this.acknowledgeResult
  }

  hide = async (shellId: string): Promise<boolean> => {
    this.hiddenShellIds.push(shellId)
    return true
  }

  onIntent = (listener: (intent: NativeBrowserShellIntent) => void): (() => void) => {
    this.listener = listener
    return () => {
      this.unsubscribeCount += 1
      if (this.listener === listener) this.listener = null
    }
  }

  show = (state: NativeBrowserShellState): Promise<boolean> => {
    this.shownStates.push(state)
    return this.showResult
  }

  update = (state: NativeBrowserShellState): Promise<boolean> => {
    this.updatedStates.push(state)
    return this.updateResult
  }

  emit(intent: NativeBrowserShellIntent): void {
    this.listener?.(intent)
  }
}

test('both sidebar close routes report every acknowledged rejection in one Sentry issue', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  const state = makeState()
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId,
    getState: () => state,
    onIntent: (intent) => dispatchNativeBrowserShellIntent({
      intent, state,
      actions: { tabs: [{ tabId: 2 }], removeTab: async () => ({ closed: false }) } as unknown as NativeBrowserShellCommandActions,
      effects: {} as NativeBrowserShellIntentEffects,
    }),
    onUnavailable: () => assert.fail('unexpected unavailable'),
  })
  session.start()
  for (let index = 0; index < 4; index++) {
    transport.emit(index % 2 === 0
      ? { ...makeIntent(`close-${index}`), action: 'close-tab', tabId: 2 }
      : { ...makeIntent(`close-${index}`), action: 'tab-command', command: 'close', tabId: 2 })
    await flushPromises()
  }
  assert.equal(transport.closeFailures.length, 4)
  for (const failure of transport.closeFailures) {
    assert.equal(failure.result.message, 'The tab could not be closed.')
    assert.equal(failure.command.tabId, 2)
    assert.equal(failure.command.sourceNativeRevision, 2)
  }
  const events = transport.closeFailures.map(nativeTabCloseFailureEvent)
  assert.equal(new Set(events.map((event) => event.message)).size, 4)
  assert.equal(new Set(events.map((event) => event.fingerprint.join(':'))).size, 1)
  assert.equal(events[0]?.level, 'error')
  // Use the installed SDK with its normal dedupe integration and production
  // ignore rules, but an in-memory transport: this never sends a test bug.
  const sent: unknown[] = []
  Sentry.init({
    dsn: 'https://public@example.invalid/1',
    ignoreErrors: [...RADIUS_BROWSER_SENTRY_IGNORE_ERRORS_RENDERER],
    transport: () => ({
      send: async (envelope) => { sent.push(envelope); return { statusCode: 200 } },
      flush: async () => true,
    }),
  })
  for (const event of events) Sentry.captureEvent(event)
  await Sentry.flush(1_000)
  assert.equal(sent.length, 4, 'SDK must not deduplicate consecutive popup occurrences')
  await Sentry.close()
  const oversized: NativeTabCloseFailure = {
    ...transport.closeFailures[0]!,
    closeAttempts: Array.from({ length: 20 }, (_, index) => ({
      sequence: index + 1, startedAt: Date.now(), path: 'runtime.close-tab',
      tabIds: [2], closingTabIds: [], status: 'exception', phase: 'native-close-tabs',
      error: { name: 'Error', message: 'm'.repeat(4_000), stack: 's'.repeat(4_000) },
    })),
  }
  const bounded = nativeTabCloseFailureAttachment(oversized).data
  assert.ok(bounded.length <= 64_000)
  const parsed = JSON.parse(bounded)
  assert.ok(parsed.omittedCloseAttempts > 0)
  assert.equal(parsed.closeAttempts.at(-1).sequence, 20)
  assert.equal(parsed.command.commandId, 'close-0')
  session.stop()
})

test('failure reports freeze before/after state, overlapping close attempts and safe command history', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  const pending = deferred<NativeBrowserShellIntentDispatchOutcome>()
  const state = makeState({
    tabs: [{ tabId: 2, active: true, pinned: false, loading: true, audible: false, muted: false,
      title: 'secret page title', url: 'https://user:password@example.test/private?token=secret',
      canGoBack: false, canGoForward: false, favicons: [] }],
  })
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId, getState: () => state,
    onIntent: () => pending.promise,
    onUnavailable: () => assert.fail('unexpected unavailable'),
  })
  session.start()
  transport.emit({ ...makeIntent('close-context'), action: 'close-tab', tabId: 2 })
  const attempt = rendererTabCloseDiagnostics.begin({ path: 'runtime.close-tab', tabIds: [2], closingTabIds: [2] })
  rendererTabCloseDiagnostics.finish(attempt, 'deduplicated')
  state.nativeRevision = 9
  pending.resolve({ status: 'rejected', message: 'The tab could not be closed.', acceptedRevision: null, acceptedLayoutRevision: null })
  await flushPromises()
  const failure = transport.closeFailures[0]!
  assert.equal(failure.before.nativeRevision, 2)
  assert.equal(failure.after?.nativeRevision, 9)
  assert.ok(attempt.sequence > failure.closeAttemptSequenceAtDispatch)
  assert.equal(failure.closeAttempts.at(-1)?.status, 'deduplicated')
  assert.equal(failure.before.targets[0]?.pageKind, 'https')
  const serialized = nativeTabCloseFailureAttachment(failure).data
  assert.doesNotMatch(serialized, /secret|password|example.test|private\?token/)
  assert.doesNotMatch(JSON.stringify(nativeTabCloseFailureEvent(failure)), /secret|password|example.test|private\?token/)
  state.nativeRevision = 10
  assert.equal(failure.after?.nativeRevision, 9)
  session.stop()
})

test('close failure tags name the refusing step, and the full report travels as an attachment', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  const pending = deferred<NativeBrowserShellIntentDispatchOutcome>()
  const state = makeState()
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId, getState: () => state,
    onIntent: () => pending.promise,
    onUnavailable: () => assert.fail('unexpected unavailable'),
  })
  session.start()
  transport.emit({ ...makeIntent('ghost-row'), action: 'close-tab', tabId: 2 })
  // The ISSUE-0 shape: the row is still listed but its WebContents is gone.
  const attempt = rendererTabCloseDiagnostics.begin({ path: 'runtime.close-tab', tabIds: [2], closingTabIds: [] })
  attempt.phase = 'resolve-handles'
  attempt.handles = []
  rendererTabCloseDiagnostics.finish(attempt, 'handle-unavailable')
  pending.resolve({ status: 'rejected', message: 'The tab could not be closed.', acceptedRevision: null, acceptedLayoutRevision: null })
  await flushPromises()
  const failure: NativeTabCloseFailure = {
    ...transport.closeFailures[0]!,
    native: {
      capturedAt: Date.now(), revision: 3, layoutRevision: 3, membershipComplete: true, activeTabId: 1,
      tabCount: 1, orderedTabIds: [1], targets: [], layout: transport.closeFailures[0]!.before.layout,
    } as unknown as NativeTabCloseFailure['native'],
  }
  const event = nativeTabCloseFailureEvent(failure)
  assert.equal(event.tags.closeStatus, 'handle-unavailable')
  assert.equal(event.tags.closeHandle, 'missing')
  assert.equal(event.tags.nativeListsTab, 'no')
  assert.equal(event.extra.closePhase, 'resolve-handles')
  assert.equal('diagnostics' in event.extra, false, 'no long string left for Sentry to cut at 1,024')
  for (const value of Object.values({ ...event.tags, ...event.extra })) {
    assert.ok(String(value).length <= 200)
  }
  // Unknown when native authority was unreadable or the id list was capped.
  assert.equal(nativeTabCloseFailureEvent({ ...failure, native: { capturedAt: 0, error: { name: 'Error', message: 'x' } } as unknown as NativeTabCloseFailure['native'] }).tags.nativeListsTab, 'unknown')

  // A queued duplicate and a group close's closed tab are not the refusal.
  const at = failure.command.receivedAt
  const attemptAt = (sequence: number, status: string, startedAt = at + 1) => ({
    sequence, startedAt, path: 'runtime.close-tab', tabIds: [2], closingTabIds: [], phase: 'done', status,
  })
  const overlapping: NativeTabCloseFailure = {
    ...failure, closeAttemptSequenceAtDispatch: 10, durationMs: 50,
    closeAttempts: [attemptAt(9, 'exception'), attemptAt(11, 'closed'), attemptAt(12, 'native-blocked'),
      attemptAt(13, 'deduplicated'), attemptAt(14, 'exception', at + 500)],
  }
  assert.equal(nativeTabCloseFailureEvent(overlapping).tags.closeStatus, 'native-blocked')
  // A home path at the end of a message must not swallow the JSON around it.
  const withPath: NativeTabCloseFailure = { ...overlapping, error: { name: 'Error', message: 'failed in /Users/alice', stack: 'at /Users/alice' } as NativeTabCloseFailure['error'] }
  const redacted = nativeTabCloseFailureAttachment(withPath).data
  assert.doesNotMatch(redacted, /alice/)
  assert.equal(JSON.parse(redacted).closeAttempts.length, 5)

  const sent: unknown[] = []
  Sentry.init({
    dsn: 'https://public@example.invalid/1',
    transport: () => ({
      send: async (envelope) => { sent.push(envelope); return { statusCode: 200 } },
      flush: async () => true,
    }),
  })
  const attachment = nativeTabCloseFailureAttachment(failure)
  Sentry.captureEvent(event, { attachments: [attachment] })
  await Sentry.flush(1_000)
  await Sentry.close()
  const items = (sent[0] as [unknown, Array<[{ type: string; filename?: string }, unknown]>])[1]
  const attached = items.find(([header]) => header.type === 'attachment')
  assert.equal(attached?.[0].filename, 'tab-close-diagnostics.json')
  const payload = attached?.[1]
  const report = JSON.parse(typeof payload === 'string' ? payload : new TextDecoder().decode(payload as Uint8Array))
  assert.ok(attachment.data.length > 1_024, 'the report this test sends is longer than the old cut')
  assert.equal(report.closeAttempts.at(-1).status, 'handle-unavailable')
  session.stop()
})

test('Sentry group aliases hide project paths while preserving references across the complete report', async () => {
  const projectPaths = ['/Users/alice/Private Acme', 'C:\\Users\\bob\\Secret Beta']
  const groupIds = projectPaths.map((path) => projectChatGroupId(projectIdForRootPath(path)))
  const transport = new FakeNativeBrowserShellTransport()
  const state = makeState({
    tabs: [2, 3, 4].map((tabId) => ({
      tabId, active: tabId === 2, pinned: false, loading: false, audible: false, muted: false,
      title: '', url: 'about:blank', canGoBack: false, canGoForward: false, favicons: [],
    })),
    tabGroups: groupIds.map((id, index) => ({
      id, name: '', tabIds: [index + 3], collapsed: false, pinned: true,
      kind: 'project-chat', managed: true,
    })),
  })
  const pending = deferred<NativeBrowserShellIntentDispatchOutcome>()
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId, getState: () => state,
    onIntent: (intent) => intent.commandId === 'close-project'
      ? pending.promise
      : Promise.resolve({ status: 'accepted', message: null, acceptedRevision: null, acceptedLayoutRevision: null }),
    onUnavailable: () => assert.fail('unexpected unavailable'),
  })
  session.start()
  transport.emit({ ...makeIntent('earlier-project'), action: 'group-command', command: 'toggle-collapsed', groupId: groupIds[1]!, value: null })
  await flushPromises()
  transport.emit({ ...makeIntent('close-project'), action: 'group-command', command: 'close-group', groupId: groupIds[0]!, value: null })
  state.tabGroups = [...state.tabGroups].reverse()
  pending.resolve({ status: 'rejected', message: 'One or more tabs in the group could not be closed.', acceptedRevision: null, acceptedLayoutRevision: null })
  await flushPromises()

  const failure = transport.closeFailures[0]!
  const event = nativeTabCloseFailureEvent(failure)
  const attachment = nativeTabCloseFailureAttachment(failure)
  const report = JSON.parse(attachment.data)
  assert.doesNotMatch(JSON.stringify(event), /alice|bob|Private|Secret|%2F|%5C|project-chat:project:/)
  assert.doesNotMatch(attachment.data, /alice|bob|Private|Secret|%2F|%5C|project-chat:project:/)
  assert.match(report.command.groupId, /^group-\d+$/)
  assert.equal(report.before.groups[0].id, report.command.groupId)
  assert.equal(report.after.groups[1].id, report.command.groupId)
  assert.equal(report.before.targets[0].groupIds[0], report.command.groupId)
  assert.equal(report.after.targets[0].groupIds[0], report.command.groupId)
  assert.equal(report.recentCommands[1].groupId, report.command.groupId)
  assert.equal(report.recentCommands[0].groupId, report.before.groups[1].id)
  assert.notEqual(report.before.groups[0].id, report.before.groups[1].id)
  assert.equal(failure.command.groupId, groupIds[0], 'reporting must not mutate the command used for routing')

  // A failure of an unrelated, ungrouped tab still includes the window's groups.
  const unrelatedFailure: NativeTabCloseFailure = {
    ...failure, command: { ...failure.command, action: 'close-tab', command: undefined, groupId: undefined, tabId: 2 },
  }
  assert.doesNotMatch(JSON.stringify(nativeTabCloseFailureEvent(unrelatedFailure)), /alice|bob|Private|Secret|%2F|%5C|project-chat:project:/)
  assert.doesNotMatch(nativeTabCloseFailureAttachment(unrelatedFailure).data, /alice|bob|Private|Secret|%2F|%5C|project-chat:project:/)
  // Alias allocation belongs to a report, not a persistent window-global map.
  const next = JSON.parse(nativeTabCloseFailureAttachment({
    ...failure, command: { ...failure.command, groupId: groupIds[1] },
  }).data)
  assert.equal(next.command.groupId, report.command.groupId)
  session.stop()
})

test('unacknowledged or successful closes and unrelated rejections do not report close popups', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  const state = makeState()
  let accepted = false
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId, getState: () => state,
    onIntent: async () => accepted
      ? { status: 'accepted', acceptedRevision: null, acceptedLayoutRevision: null, message: null }
      : { status: 'rejected', acceptedRevision: null, acceptedLayoutRevision: null, message: 'blocked' },
    onUnavailable: () => {},
  })
  session.start()
  transport.acknowledgeResult = false
  transport.emit({ ...makeIntent('obsolete'), action: 'close-tab', tabId: 2 })
  await flushPromises()
  transport.acknowledgeResult = true
  accepted = true
  transport.emit({ ...makeIntent('closed'), action: 'close-tab', tabId: 2 })
  await flushPromises()
  accepted = false
  transport.emit(makeIntent('unrelated'))
  await flushPromises()
  assert.equal(transport.closeFailures.length, 0)
  session.stop()
})

test('sync and async close exceptions and future revisions get one report each', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  const state = makeState()
  let sync = true
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId, getState: () => state,
    onIntent: () => {
      if (sync) throw new Error('close threw synchronously')
      return Promise.reject(new Error('close rejected asynchronously'))
    },
    onUnavailable: () => {},
  })
  session.start()
  transport.emit({ ...makeIntent('sync'), action: 'close-tab', tabId: 2 })
  await flushPromises()
  sync = false
  transport.emit({ ...makeIntent('async'), action: 'close-tab', tabId: 2 })
  await flushPromises()
  transport.emit({ ...makeIntent('future-close', { native: 3 }), action: 'close-tab', tabId: 2 })
  await flushPromises()
  assert.deepEqual(transport.closeFailures.map((failure) => failure.result.status), ['failed', 'failed', 'rejected'])
  assert.match(transport.closeFailures[0]?.error?.stack ?? '', /close threw synchronously/)
  session.stop()
})

test('the close journal is bounded and reports remain detached', () => {
  const journal = new TabCloseDiagnostics()
  for (let index = 0; index < 100; index++) {
    journal.finish(journal.begin({ path: 'test', tabIds: [index], closingTabIds: [] }), 'closed')
  }
  const snapshot = journal.snapshot()
  assert.equal(snapshot.length, 20)
  assert.equal(snapshot[0]?.sequence, 81)
  snapshot[0]!.status = 'changed'
  assert.equal(journal.snapshot()[0]?.status, 'closed')
  const delayed = journal.begin({ path: 'slow-close', tabIds: [2], closingTabIds: [] })
  for (let index = 0; index < 30; index++) {
    journal.finish(journal.begin({ path: 'test', tabIds: [3], closingTabIds: [] }), 'closed')
  }
  journal.finish(delayed, 'native-blocked')
  assert.equal(journal.snapshot().at(-1)?.sequence, delayed.sequence)
  assert.equal(journal.snapshot().length, 20)
})

test('native failure snapshots preserve live authority and target lifecycle without page data', () => {
  const snapshot = {
    revision: 42, layoutRevision: 43, membershipComplete: true,
    activeTabId: 101, ids: Array.from({ length: 120 }, (_, index) => index + 1),
    states: [{ id: 101, browserTabId: 301, browserWindowId: 7,
      materialized: false, discarded: true, frozen: false, groupId: 5,
      url: 'https://private.test/?secret=token', title: 'secret title', metadata: { secret: 'value' } }],
    layout: { slots: [], activeSlotId: null, focusedCellId: null },
  } as unknown as BrowserShellElectronWebContentsCurrentWindowSnapshot
  const native = readNativeCloseDiagnostics(() => snapshot, [101])
  assert.equal(native.revision, 42)
  assert.equal(native.targets?.[0]?.index, 100)
  assert.equal(native.targets?.[0]?.discarded, true)
  assert.equal(native.targets?.[0]?.browserTabId, 301)
  assert.equal(native.orderedTabIds?.length, 80)
  assert.doesNotMatch(JSON.stringify(native), /secret|private.test|metadata/)
  const unavailable = readNativeCloseDiagnostics(() => { throw new Error('native holder unavailable') }, [101])
  assert.equal(unavailable.error?.message, 'native holder unavailable')
})

test('split/group close failures are captured, and telemetry exceptions never change the acknowledgement', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const transport = new FakeNativeBrowserShellTransport()
  const state = makeState()
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId, getState: () => state,
    onIntent: async () => ({ status: 'rejected', message: 'close blocked', acceptedRevision: null, acceptedLayoutRevision: null }),
    onUnavailable: () => assert.fail('telemetry must not make the native shell unavailable'),
  })
  session.start()
  transport.emit({ ...makeIntent('split-close'), action: 'close-split-cell', tabId: 2, cellId: 'cell-2' })
  transport.emit({ ...makeIntent('group-close'), action: 'group-command', groupId: 'group-2', command: 'close-group', value: null })
  await flushPromises()
  assert.equal(transport.closeFailures.length, 2)
  transport.reportCloseFailure = () => { throw new Error('reporting failed') }
  transport.emit({ ...makeIntent('report-fails'), action: 'close-tab', tabId: 2 })
  await flushPromises()
  assert.equal(transport.acknowledgements.length, 3)
  assert.equal(transport.acknowledgements[2]?.status, 'rejected')
  session.stop()
})

test('command failures report once after acknowledgement without payload data or close duplicates', async (t) => {
  t.mock.method(console, 'warn', () => {})
  const transport = new FakeNativeBrowserShellTransport()
  const state = makeState()
  let status: 'rejected' | 'accepted' = 'rejected'
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId, getState: () => state,
    onIntent: async () => status === 'accepted'
      ? { status, message: null, acceptedRevision: null, acceptedLayoutRevision: null }
      : { status, message: 'https://private.test/?token=secret /Users/private title', acceptedRevision: null, acceptedLayoutRevision: null },
    onUnavailable: () => assert.fail('telemetry must not affect the shell'),
  })
  session.start()
  const intent: NativeBrowserShellIntent = { ...makeIntent('move'), action: 'reorder-tab', tabId: 1,
    tabIds: [1], targetTabId: 2, targetGroupId: null, targetGroupTabIndex: null,
    targetPinned: false, targetPinnedIndex: null, targetPosition: 'after', index: 1 }
  transport.emit(intent)
  transport.emit(intent)
  await flushPromises()
  assert.equal(transport.acknowledgements.length, 1)
  assert.equal(transport.commandFailures.length, 1)
  assert.deepEqual(transport.commandFailures[0]?.tags, {
    component: 'native-shell',
    action: 'reorder-tab',
    status: 'rejected',
    rejectionReason: 'other',
    revisionStale: 'false',
  })
  assert.deepEqual(transport.commandFailures[0]?.contexts.nativeCommand, {
    sourceRevision: 1,
    sourceNativeRevision: 2,
    sourceNativeLayoutRevision: 3,
    currentRevision: 1,
    currentNativeRevision: 2,
    currentNativeLayoutRevision: 3,
    revisionStale: false,
    rejectionReason: 'other',
  })
  assert.doesNotMatch(JSON.stringify(transport.commandFailures), /private|secret|title|tabId|commandId|shellId/)
  transport.acknowledgeResult = false
  transport.emit({ ...intent, commandId: 'obsolete' })
  await flushPromises()
  status = 'accepted'
  transport.acknowledgeResult = true
  transport.emit({ ...intent, commandId: 'retry' })
  await flushPromises()
  assert.equal(transport.commandFailures.length, 1)
  status = 'rejected'
  transport.emit({ ...makeIntent('close'), action: 'close-tab', tabId: 1 })
  await flushPromises()
  assert.equal(transport.closeFailures.length, 1)
  assert.equal(transport.commandFailures.length, 1)
  const future = { ...intent, commandId: 'future-move', sourceNativeRevision: 99 }
  transport.emit(future)
  transport.emit(future)
  await flushPromises()
  assert.equal(transport.commandFailures.length, 2)
  assert.equal(transport.acknowledgements.filter(a => a.commandId === future.commandId).length, 1)
  transport.reportCommandFailure = () => { throw new Error('offline') }
  transport.emit({ ...intent, commandId: 'report-fails' })
  await flushPromises()
  assert.equal(transport.acknowledgements.at(-1)?.status, 'rejected')
  session.stop()
})

test('privacy-minimal command events reach a real Sentry SDK test transport and deduplicate', async () => {
  const envelopes: unknown[] = []
  const client = Sentry.init({
    dsn: 'https://fixture@localhost/1', sendClientReports: false,
    transport: () => ({ send: async envelope => { envelopes.push(envelope); return { statusCode: 200 } }, flush: async () => true }),
  })!
  try {
    const intent = makeIntent('private-command-id')
    const event = nativeCommandFailureEvent(intent, { ...intent, status: 'failed',
      acceptedRevision: null, acceptedLayoutRevision: null, message: 'private page title https://private.test' })
    assert.equal(event.tags.rejectionReason, 'other')
    Sentry.captureEvent(event)
    Sentry.captureEvent(event)
    await Sentry.flush(1000)
    assert.equal(envelopes.length, 1)
    const receipt = JSON.stringify(envelopes)
    assert.match(receipt, /radius-native-command-failure/)
    assert.doesNotMatch(receipt, /private-command-id|private page|private.test/)
  } finally { await client.close() }
})

test('command failure reports classify known rejections and stale revisions while ignoring vanished permission pills', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  const state = makeState()
  state.revision = 12
  state.nativeRevision = 9
  state.nativeLayoutRevision = 4
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId,
    getState: () => state,
    onIntent: async (intent) => {
      if (intent.action === 'open-permission-prompt') {
        return {
          status: 'rejected',
          message: 'The permission prompt is no longer available.',
          acceptedRevision: null,
          acceptedLayoutRevision: null,
        }
      }
      return {
        status: 'rejected',
        message: 'The tab move was not committed.',
        acceptedRevision: null,
        acceptedLayoutRevision: null,
      }
    },
    onUnavailable: () => assert.fail('unexpected unavailable'),
  })
  session.start()

  transport.emit({
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    shellId: state.shellId,
    commandId: 'cmd-perm-vanished',
    sourceRevision: 12,
    sourceNativeRevision: 9,
    sourceNativeLayoutRevision: 4,
    action: 'open-permission-prompt',
    tabId: 1,
    cellId: 'cell-1',
    promptId: 'prompt-1',
    anchorRect: { x: 0, y: 0, width: 10, height: 10 },
  })
  await flushPromises()
  assert.equal(transport.commandFailures.length, 0, 'vanished permission prompt race is not a Sentry error')

  transport.emit({
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION,
    shellId: state.shellId,
    commandId: 'cmd-reorder-stale',
    sourceRevision: 10,
    sourceNativeRevision: 7,
    sourceNativeLayoutRevision: 4,
    action: 'reorder-tab',
    tabId: 1,
    tabIds: [1],
    index: 0,
    targetTabId: 2,
    targetPosition: 'before',
    targetGroupId: null,
    targetGroupTabIndex: null,
    targetPinned: false,
    targetPinnedIndex: null,
  })
  await flushPromises()
  assert.equal(transport.commandFailures.length, 1)
  assert.equal(transport.commandFailures[0].tags.action, 'reorder-tab')
  assert.equal(transport.commandFailures[0].tags.rejectionReason, 'move-not-committed')
  assert.equal(transport.commandFailures[0].tags.revisionStale, 'true')
  assert.equal(transport.commandFailures[0].contexts.nativeCommand.currentNativeRevision, 9)
  session.stop()
})

test('native shell session publishes the latest authoritative snapshot after attachment', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  const pendingShow = deferred<boolean>()
  transport.showResult = pendingShow.promise
  let state = makeState()
  let willHideCount = 0
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId,
    getState: () => state,
    onIntent: async () => ({
      status: 'accepted',
      acceptedRevision: null,
      acceptedLayoutRevision: null,
      message: null,
    }),
    onUnavailable: () => assert.fail('session unexpectedly became unavailable'),
    onWillHide: () => { willHideCount += 1 },
  })

  session.start()
  state = makeState({ revision: 4, nativeRevision: 5, nativeLayoutRevision: 6 })
  session.publishState()
  assert.equal(transport.updatedStates.length, 0)

  pendingShow.resolve(true)
  await flushPromises()
  assert.equal(transport.shownStates[0]?.revision, 1)
  assert.equal(transport.updatedStates.at(-1)?.revision, 4)

  session.stop()
  await flushPromises()
  assert.deepEqual(transport.hiddenShellIds, ['native-session-test'])
  assert.equal(transport.unsubscribeCount, 1)
  assert.equal(willHideCount, 1)
})

test('native shell session rejects future intents and de-duplicates committed commands', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  const state = makeState()
  const dispatched: string[] = []
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId,
    getState: () => state,
    onIntent: async (intent) => {
      dispatched.push(intent.commandId)
      return {
        status: 'accepted',
        acceptedRevision: 7,
        acceptedLayoutRevision: 8,
        message: null,
      }
    },
    onUnavailable: () => assert.fail('session unexpectedly became unavailable'),
  })

  session.start()
  await flushPromises()
  transport.emit(makeIntent('future', { native: state.nativeRevision + 1 }))
  transport.emit(makeIntent('accepted'))
  transport.emit(makeIntent('accepted'))
  await flushPromises()

  assert.deepEqual(dispatched, ['accepted'])
  assert.equal(transport.acknowledgements.length, 2)
  assert.deepEqual(
    transport.acknowledgements.map(({ commandId, status }) => ({ commandId, status })),
    [
      { commandId: 'future', status: 'rejected' },
      { commandId: 'accepted', status: 'accepted' },
    ],
  )
  assert.equal(transport.acknowledgements[1]?.acceptedRevision, 7)
  assert.equal(transport.acknowledgements[1]?.acceptedLayoutRevision, 8)
  session.stop()
})

test('native shell session reports dispatch and transport failures through one boundary', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  const state = makeState()
  const unavailable: string[] = []
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId,
    getState: () => state,
    onIntent: async () => {
      throw new Error('mutation failed')
    },
    onUnavailable: (reason) => unavailable.push(reason),
  })

  session.start()
  await flushPromises()
  transport.emit(makeIntent('failure'))
  await flushPromises()
  assert.equal(transport.acknowledgements[0]?.status, 'failed')
  assert.equal(transport.acknowledgements[0]?.message, 'mutation failed')

  transport.updateResult = Promise.reject(new Error('native update failed'))
  state.revision += 1
  session.publishState()
  await flushPromises()
  session.publishState()
  await flushPromises()
  assert.deepEqual(unavailable, ['native update failed'])
  session.stop()
})

test('unchanged snapshots never cross IPC, but toolbar and revision changes do', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  let state = makeState()
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId, getState: () => state,
    onIntent: async () => ({ status: 'accepted', acceptedRevision: null, acceptedLayoutRevision: null, message: null }),
    onUnavailable: reason => assert.fail(reason),
  })
  session.start(); await flushPromises()
  for (let i = 0; i < 120; i++) { state = { ...state }; session.publishState() }
  assert.equal(transport.updatedStates.length, 0)
  state = { ...state, profileName: 'Renamed Space' }
  session.publishState()
  assert.equal(transport.updatedStates.length, 1, 'leading update is immediate')
  await flushPromises()
  state = { ...state, nativeRevision: state.nativeRevision + 1 }
  session.publishState(); await flushPromises()
  assert.equal(transport.updatedStates.length, 2)
  session.stop()
})

test('an in-flight update coalesces to the latest state without delaying commands', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  let state = makeState()
  let commands = 0
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId, getState: () => state,
    onIntent: async () => { commands++; return { status: 'accepted', acceptedRevision: null, acceptedLayoutRevision: null, message: null } },
    onUnavailable: reason => assert.fail(reason),
  })
  session.start(); await flushPromises()
  const pending = deferred<boolean>()
  transport.updateResult = pending.promise
  for (let revision = 2; revision <= 50; revision++) {
    state = { ...state, revision }; session.publishState()
  }
  assert.deepEqual(transport.updatedStates.map(value => value.revision), [2])
  transport.emit(makeIntent('while-updating'))
  await flushPromises()
  assert.equal(commands, 1)
  assert.equal(transport.acknowledgements.length, 1)
  transport.updateResult = Promise.resolve(true)
  pending.resolve(true); await flushPromises()
  assert.deepEqual(transport.updatedStates.map(value => value.revision), [2, 50])
  session.stop()
})

test('teardown discards queued state and rejects stale completion', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  let state = makeState()
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId, getState: () => state,
    onIntent: async () => ({ status: 'accepted', acceptedRevision: null, acceptedLayoutRevision: null, message: null }),
    onUnavailable: reason => assert.fail(reason),
  })
  session.start(); await flushPromises()
  const pending = deferred<boolean>(); transport.updateResult = pending.promise
  state = { ...state, revision: 2 }; session.publishState()
  state = { ...state, revision: 3 }; session.publishState()
  session.stop(); pending.resolve(false); await flushPromises()
  assert.equal(transport.updatedStates.length, 1)
  transport.updateResult = Promise.resolve(true)
  session.start(); await flushPromises()
  assert.equal(transport.shownStates.at(-1)?.revision, 3)
  session.stop()
})

test('editor publication waits for an in-flight update and its coalesced successor', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  let state = makeState()
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId, getState: () => state,
    onIntent: async () => ({ status: 'accepted', acceptedRevision: null, acceptedLayoutRevision: null, message: null }),
    onUnavailable: reason => assert.fail(reason),
  })
  session.start(); await flushPromises()
  const first = deferred<boolean>(), second = deferred<boolean>()
  transport.updateResult = first.promise
  state = { ...state, revision: 2 }; session.publishState()
  state = { ...state, revision: 3 }; session.publishState()
  let flushed = false
  const completion = session.flush().then(result => { flushed = true; return result })
  transport.updateResult = second.promise
  first.resolve(true); await flushPromises()
  assert.equal(flushed, false, 'the new tab is not yet published to AppKit')
  assert.deepEqual(transport.updatedStates.map(value => value.revision), [2, 3])
  second.resolve(true)
  assert.equal(await completion, true)
  session.stop()
  assert.equal(await session.flush(), false)
})

test('editor publication rejects a stopped session even if its update succeeds', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  const pending = deferred<boolean>()
  transport.showResult = pending.promise
  const state = makeState()
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId, getState: () => state,
    onIntent: async () => ({ status: 'accepted', acceptedRevision: null, acceptedLayoutRevision: null, message: null }),
    onUnavailable: reason => assert.fail(reason),
  })
  session.start()
  const completion = session.flush()
  session.stop()
  pending.resolve(true)
  assert.equal(await completion, false)
})

test('renderer-window controller keeps one session for ordinary publication changes', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  const controller = new NativeBrowserShellSessionController(transport)
  const handled: string[] = []
  let state = makeState()

  controller.update({
    state,
    onIntent: async (intent) => {
      handled.push(`first:${intent.commandId}`)
      return {
        status: 'accepted',
        acceptedRevision: null,
        acceptedLayoutRevision: null,
        message: null,
      }
    },
    onUnavailable: () => assert.fail('controller unexpectedly became unavailable'),
  })
  await flushPromises()

  state = makeState({ revision: 4 })
  controller.update({
    state,
    onIntent: async (intent) => {
      handled.push(`latest:${intent.commandId}`)
      return {
        status: 'accepted',
        acceptedRevision: null,
        acceptedLayoutRevision: null,
        message: null,
      }
    },
    onUnavailable: () => assert.fail('controller unexpectedly became unavailable'),
  })
  transport.emit(makeIntent('updated-callback', { workspace: 4 }))
  await flushPromises()

  assert.equal(transport.shownStates.length, 1)
  assert.equal(transport.updatedStates.at(-1)?.revision, 4)
  assert.deepEqual(handled, ['latest:updated-callback'])

  controller.stop()
  await flushPromises()
  assert.deepEqual(transport.hiddenShellIds, ['native-session-test'])
})

test('renderer-window controller replaces the session only when shell identity changes', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  const controller = new NativeBrowserShellSessionController(transport)
  const binding = {
    state: makeState(),
    onIntent: async () => ({
      status: 'accepted' as const,
      acceptedRevision: null,
      acceptedLayoutRevision: null,
      message: null,
    }),
    onUnavailable: () => assert.fail('controller unexpectedly became unavailable'),
  }

  controller.update(binding)
  await flushPromises()
  controller.update({
    ...binding,
    state: makeState({ shellId: 'native-session-test-2' }),
  })
  await flushPromises()

  assert.equal(transport.shownStates.length, 2)
  assert.deepEqual(transport.hiddenShellIds, ['native-session-test'])
  assert.equal(transport.unsubscribeCount, 1)

  controller.stop()
})

test('core-to-Radius adapter handoff keeps the shell and cannot regress its presentation revision', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  const controller = new NativeBrowserShellSessionController(transport)
  const binding = {
    state: makeState({ revision: 50 }),
    onIntent: async () => ({ status: 'accepted' as const, acceptedRevision: null, acceptedLayoutRevision: null, message: null }),
    onUnavailable: () => assert.fail('adapter handoff must not detach the shell'),
  }
  controller.update(binding)
  await flushPromises()
  controller.update({ ...binding, state: makeState({ revision: 1, profileName: 'Radius services attached' }) })
  await controller.flush()
  assert.equal(transport.shownStates.length, 1)
  assert.equal(transport.updatedStates.at(-1)?.revision, 50)
  assert.equal(transport.updatedStates.at(-1)?.profileName, 'Radius services attached')
  assert.deepEqual(transport.hiddenShellIds, [])
  controller.stop()
})


test('cancelled beforeunload closes resolve sidebar commands without a red failure or mutation', async () => {
  const transport = new FakeNativeBrowserShellTransport()
  const state = makeState({
    splitPaneToolbars: [{ tabId: 2, cellId: 'cell-2', closeSplitVisible: true, closeSplitEnabled: true } as NativeBrowserShellState['splitPaneToolbars'][number]],
  })
  const cancelled = { closed: false, reason: 'beforeunload-cancelled' }
  const actions = {
    tabs: [{ tabId: 2 }],
    removeTab: async () => cancelled,
    closeSplitCell: async () => cancelled,
  } as unknown as NativeBrowserShellCommandActions
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId,
    getState: () => state,
    onIntent: (intent) => dispatchNativeBrowserShellIntent({
      intent, state, actions, effects: {} as NativeBrowserShellIntentEffects,
    }),
    onUnavailable: () => assert.fail('unexpected unavailable'),
  })
  session.start()
  for (const intent of [
    { ...makeIntent('cancel-tab'), action: 'close-tab', tabId: 2 },
    { ...makeIntent('cancel-sidebar-tab'), action: 'tab-command', command: 'close', tabId: 2, value: null },
    { ...makeIntent('cancel-pane'), action: 'close-split-cell', tabId: 2, cellId: 'cell-2' },
  ] as NativeBrowserShellIntent[]) {
    transport.emit(intent)
    await flushPromises()
  }
  assert.deepEqual(transport.acknowledgements.map(({ status, message, acceptedRevision }) => (
    { status, message, acceptedRevision }
  )), Array.from({ length: 3 }, () => ({ status: 'accepted', message: null, acceptedRevision: null })))
  assert.deepEqual(transport.closeFailures, [])
  assert.equal(state.nativeRevision, 2)
  assert.equal(state.nativeLayoutRevision, 3)
  session.stop()
})

async function closeTabUnknownToRenderer(nativeListsTab: (tabId: number) => boolean | null) {
  const transport = new FakeNativeBrowserShellTransport()
  const state = makeState({ tabs: [] })
  const session = new NativeBrowserShellSession(transport, {
    shellId: state.shellId,
    getState: () => state,
    onIntent: (intent) => dispatchNativeBrowserShellIntent({
      intent, state,
      actions: {
        tabs: [],
        removeTab: () => assert.fail('a tab the renderer does not list must not be closed again'),
      } as unknown as NativeBrowserShellCommandActions,
      effects: { nativeListsTab } as unknown as NativeBrowserShellIntentEffects,
    }),
    onUnavailable: () => assert.fail('unexpected unavailable'),
  })
  session.start()
  transport.emit({ ...makeIntent('close-unknown'), action: 'close-tab', tabId: 42 })
  await flushPromises()
  session.stop()
  return transport
}

test('closing a tab the fork no longer lists is a no-op, not a failure', async () => {
  const asked: number[] = []
  const transport = await closeTabUnknownToRenderer((tabId) => { asked.push(tabId); return false })
  assert.deepEqual(asked, [42])
  assert.equal(transport.acknowledgements.length, 1)
  assert.equal(transport.acknowledgements[0]?.status, 'accepted')
  assert.equal(transport.acknowledgements[0]?.message, null)
  assert.equal(transport.closeFailures.length, 0, 'no failure reported for an already-closed tab')
})

test('closing a tab the fork still lists but the renderer lost is still reported', async () => {
  const transport = await closeTabUnknownToRenderer(() => true)
  assert.equal(transport.acknowledgements.length, 1)
  assert.equal(transport.acknowledgements[0]?.status, 'rejected')
  assert.equal(transport.acknowledgements[0]?.message, 'The requested tab no longer exists.')
  assert.equal(transport.closeFailures.length, 1, 'a tab the renderer lost track of is a real failure')
})

test('closing a tab the renderer does not list is still reported when the fork cannot answer', async () => {
  const transport = await closeTabUnknownToRenderer(() => null)
  assert.equal(transport.acknowledgements[0]?.status, 'rejected')
  assert.equal(transport.closeFailures.length, 1, 'an unreadable tab strip cannot prove the tab is gone')
})

test('the fork tab-strip read proves absence only from a complete id list', () => {
  const snapshot = (ids: number[], membershipComplete: boolean) => (
    () => ({ ids, membershipComplete }) as BrowserShellElectronWebContentsCurrentWindowSnapshot
  )
  assert.equal(nativeWindowListsTab(snapshot([1, 42], true), 42), true)
  assert.equal(nativeWindowListsTab(snapshot([1, 42], false), 42), true)
  assert.equal(nativeWindowListsTab(snapshot([1], true), 42), false)
  assert.equal(nativeWindowListsTab(snapshot([1], false), 42), null)
  assert.equal(nativeWindowListsTab(() => { throw new Error('no namespace') }, 42), null)
})
