import assert from 'node:assert/strict'
import test from 'node:test'
import { NativeBrowserShellMainRendererGeometryController, NativeBrowserShellViewportGeometryController,
  nativeBrowserShellMainRendererBoundsForState,
  type NativeBrowserShellBrowserTabViewport } from '../../src/shared/native-shell/viewport-geometry-controller'
import { NativeBrowserShellViewportFocusController } from '../../src/main/features/native-shell/native-browser-shell-viewport-focus'
import { sanitizeNativeBrowserShellState } from '../../src/shared/native-shell/sanitize'
import { NATIVE_BROWSER_SHELL_PROTOCOL_VERSION, type NativeBrowserShellGeometry,
  type NativeBrowserShellRect, type NativeBrowserShellState,
  type NativeBrowserShellViewportsReady } from '../../src/shared/native-shell/contracts'

function fixture() {
  const state = sanitizeNativeBrowserShellState({ shellId: 'dirty-geometry', activeTabId: 2,
    nativeRevision: 3, nativeLayoutRevision: 7, sidebarWidth: 240, sidebarMinimumWidth: 200,
    tabs: [{ tabId: 1, title: 'Left', url: 'https://left.test/' },
      { tabId: 2, title: 'Right', url: 'https://right.test/' }],
    splitLayout: { activeSlotId: 'slot', focusedCellId: 'right', slots: [{ id: 'slot', root: {
      kind: 'split', id: 'split', axis: 'horizontal', children: [
        { kind: 'leaf', id: 'left', tabId: 1 }, { kind: 'leaf', id: 'right', tabId: 2 },
      ],
    } }] },
  })
  const geometry: NativeBrowserShellGeometry = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION, shellId: state.shellId,
    sequence: 1, nativeLayoutRevision: 7, layoutRevision: state.singlePaneLayout.layoutRevision,
    enabled: false, targetWebContentsId: null,
    windowContentBounds: { x: 0, y: 0, width: 1200, height: 800 },
    mainRendererFrame: { x: 240, y: 0, width: 960, height: 800 },
    sidebarFrame: { x: 0, y: 0, width: 240, height: 800 },
    browserCardFrame: { x: 246, y: 6, width: 948, height: 788 },
    toolbarFrame: null, addressBarFrame: null, omniboxActivationFrame: null,
    splitControlFrame: null, tearOutTargetLayout: null, bookmarksFrame: null, viewportRect: null,
    splitViewports: [1, 2].map((tabId, index) => ({ tabId, targetWebContentsId: tabId,
      cellId: index === 0 ? 'left' : 'right', viewportRect: { x: 246 + index * 474, y: 44, width: 466, height: 750 } })),
    viewportVisibilityAuthoritative: true, managedViewportTargetWebContentsIds: [1, 2],
    visibleViewportTargetWebContentsIds: [1, 2],
  }
  return { state, geometry }
}

test('main renderer bounds have a narrow value dependency, not a revision dependency', () => {
  const { state, geometry } = fixture()
  const bounds = geometry.windowContentBounds
  const initial = nativeBrowserShellMainRendererBoundsForState(state, bounds)
  assert.deepEqual(initial, geometry.mainRendererFrame)
  const neutral: Partial<NativeBrowserShellState>[] = [
    { revision: 99, nativeRevision: 99, nativeLayoutRevision: 99 }, { activeTabId: 1 },
    { dark: true, accentColor: '#123456' }, { browserContentHidden: true },
    { tabs: state.tabs.map(tab => ({ ...tab, title: 'Fresh', url: 'about:blank', loading: false })) },
    { singlePaneLayout: { ...state.singlePaneLayout, bookmarksVisible: true } },
  ]
  for (const patch of neutral) assert.deepEqual(nativeBrowserShellMainRendererBoundsForState({ ...state, ...patch }, bounds), initial)
  for (const patch of [{ contentFullscreen: true }, { sidebarCollapsed: true }, { pagePopup: true }]) {
    assert.deepEqual(nativeBrowserShellMainRendererBoundsForState({ ...state, ...patch }, bounds), bounds)
  }
  assert.equal(nativeBrowserShellMainRendererBoundsForState({ ...state, sidebarWidth: 280 }, bounds).x, 280)
  assert.equal(nativeBrowserShellMainRendererBoundsForState({ ...state, sidebarMinimumWidth: 300 }, bounds).x, 300)
  assert.deepEqual(nativeBrowserShellMainRendererBoundsForState(state, { x: 5, y: 6, width: 100.4, height: 200.6 }),
    { x: 100, y: 0, width: 0, height: 201 })
})

test('state and latest-geometry paths agree on the accepted main bounds', () => {
  const { state, geometry } = fixture()
  const calls: Array<NativeBrowserShellRect | null> = []
  const controller = new NativeBrowserShellMainRendererGeometryController({
    setMainWebContentsViewBoundsOverride: rect => { calls.push(rect); return true },
  })
  controller.applyState(state, geometry.windowContentBounds)
  controller.receive(geometry, state)
  controller.reapplyLatest({ ...state, revision: state.revision + 1 })
  // Correctness must not require redundant writes if a future owner can
  // safely deduplicate them. Every write must retain the exact bounds.
  assert(calls.length > 0)
  assert(calls.every(rect => JSON.stringify(rect) === JSON.stringify(geometry.mainRendererFrame)))
})

test('failed bounds application retries; release invalidates the previous accepted bounds', () => {
  const { state, geometry } = fixture()
  let accepts = false
  const calls: Array<NativeBrowserShellRect | null> = []
  const controller = new NativeBrowserShellMainRendererGeometryController({
    setMainWebContentsViewBoundsOverride: rect => { calls.push(rect); return accepts },
  })
  assert.equal(controller.applyState(state, geometry.windowContentBounds), 'pending')
  accepts = true
  assert.equal(controller.applyState(state, geometry.windowContentBounds), 'applied')
  assert.equal(controller.release(), 'released')
  assert.equal(controller.applyState(state, geometry.windowContentBounds), 'applied')
  assert.equal(calls.length, 4)
  assert.equal(calls[2], null)
})

test('metadata may leave viewport values equal but pane selection changes order and readiness', () => {
  const { state, geometry } = fixture()
  const batches: Array<readonly NativeBrowserShellBrowserTabViewport[]> = []
  const receipts: NativeBrowserShellViewportsReady[] = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: batch => { batches.push(batch); return true },
  }, receipt => receipts.push(receipt))
  assert.equal(controller.receive(geometry, state), 'applied')
  const initial = batches.at(-1)
  assert.equal(controller.reconcile({ ...state, tabs: state.tabs.map(tab => ({ ...tab, title: 'Fresh' })) }), 'applied')
  assert.deepEqual(batches.at(-1), initial)
  assert.equal(receipts.length, 1)
  assert.equal(controller.reconcile({ ...state, activeTabId: 1 }), 'applied')
  assert.deepEqual(batches.at(-1)!.map(viewport => viewport.webContentsHandleId), [2, 1])
  assert.equal(receipts.at(-1)!.activeTabId, 1)
  assert.equal(receipts.at(-1)!.focusedCellId, 'left')
})

test('theme changes transition coverage at the same layout revision', () => {
  const { state, geometry } = fixture()
  const batches: Array<readonly NativeBrowserShellBrowserTabViewport[]> = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: batch => { batches.push(batch); return true },
    waitForBrowserTabViewportPresentation: async () => true,
  })
  controller.receive(geometry, state)
  assert.equal(batches.at(-1)![0].transitionBackgroundColor, '#ffffff')
  controller.reconcile({ ...state, dark: true })
  assert.equal(batches.at(-1)![0].transitionBackgroundColor, '#101010')
})

test('hidden Space viewports eagerly accept new bounds without waiting for visibility', () => {
  const { state, geometry } = fixture()
  const batches: Array<readonly NativeBrowserShellBrowserTabViewport[]> = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: batch => { batches.push(batch); return true },
  })
  const hiddenState = { ...state, browserContentHidden: true }
  const hidden = { ...geometry, visibleViewportTargetWebContentsIds: [] }
  assert.equal(controller.receive(hidden, hiddenState), 'applied')
  const resized = { ...hidden, sequence: 2,
    splitViewports: hidden.splitViewports.map(pane => ({ ...pane, viewportRect: { ...pane.viewportRect, width: 390 } })) }
  assert.equal(controller.receive(resized, hiddenState), 'applied')
  assert(batches.at(-1)!.every(viewport => !viewport.visible && viewport.bounds.width === 390))
  assert.equal(controller.hasReadyViewports, true)
})

test('new geometry sequence and Space resume still require fresh presentation receipts for equal bounds', async () => {
  const { state, geometry } = fixture()
  const waits: number[] = []
  const receipts: number[] = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: () => true,
    waitForBrowserTabViewportPresentation: async id => { waits.push(id); return true },
  }, undefined, sequence => receipts.push(sequence))
  const drain = () => new Promise<void>(resolve => setImmediate(resolve))
  controller.receive(geometry, state)
  await drain()
  controller.reconcile(state)
  await drain()
  assert.equal(waits.length, 2)
  controller.receive({ ...geometry, sequence: 2 }, state)
  await drain()
  assert.deepEqual(receipts, [1, 1, 2, 2])
  controller.resumePresentation(state)
  await drain()
  assert.deepEqual(receipts, [1, 1, 2, 2, 2, 2])
})

test('late old-sequence presentation receipts cannot satisfy current geometry', async () => {
  const { state, geometry } = fixture()
  const replies: Array<(value: boolean) => void> = []
  const received: number[] = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: () => true,
    waitForBrowserTabViewportPresentation: () => new Promise(resolve => replies.push(resolve)),
  }, undefined, sequence => received.push(sequence))
  controller.receive(geometry, state)
  await new Promise(resolve => setImmediate(resolve))
  controller.receive({ ...geometry, sequence: 2 }, state)
  await new Promise(resolve => setImmediate(resolve))
  replies[0](true); replies[1](true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(received, [])
  replies[2](true); replies[3](true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(received, [2, 2])
})

test('layout mismatch revokes removed pane ownership without granting new geometry', () => {
  const { state, geometry } = fixture()
  const batches: Array<readonly NativeBrowserShellBrowserTabViewport[]> = []
  const controller = new NativeBrowserShellViewportGeometryController({
    setBrowserTabViewports: batch => { batches.push(batch); return true },
  })
  controller.receive(geometry, state)
  assert.equal(controller.reconcile({ ...state, nativeLayoutRevision: 8,
    tabs: state.tabs.filter(tab => tab.tabId === 2) }), 'pending')
  assert.deepEqual(batches.at(-1)!.map(viewport => viewport.webContentsHandleId), [2])
  assert.equal(controller.hasReadyViewports, false)
})

test('removed-pane focus guard remains required when the surviving pane already has equal bounds', () => {
  const calls: number[] = []
  let completed = 0
  const target = { isDestroyed: () => false, getBrowserTabs: () => [],
    getBrowserTab: (id: number) => ({ id, webContentsHandleId: id, focused: id === 2 }),
    focusBrowserTabViewport: (id: number) => { calls.push(id); return true },
    setBrowserTabHighlighted: () => null, setBrowserTabViewports: () => true }
  const controller = new NativeBrowserShellViewportFocusController(target, error => { throw error })
  const panes = [1, 2].map(webContentsHandleId => ({ webContentsHandleId, visible: true,
    bounds: { x: webContentsHandleId * 100, y: 0, width: 100, height: 100 } }))
  controller.setViewports(panes)
  controller.requestFocus(2, () => true, () => { completed++ }, 1)
  controller.setViewports(panes)
  assert.deepEqual(calls, [])
  controller.setViewports([panes[1]])
  assert.deepEqual(calls, [2])
  assert.equal(completed, 1)
  controller.setViewports([panes[1]])
  assert.equal(completed, 1)
  controller.release()
})
