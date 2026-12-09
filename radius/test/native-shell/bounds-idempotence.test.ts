import assert from 'node:assert/strict'
import test from 'node:test'
import { NativeBrowserShellMainRendererGeometryController } from '../../src/shared/native-shell/viewport-geometry-controller'
import { sanitizeNativeBrowserShellState } from '../../src/shared/native-shell/sanitize'
import { NATIVE_BROWSER_SHELL_PROTOCOL_VERSION, type NativeBrowserShellGeometry,
  type NativeBrowserShellRect } from '../../src/shared/native-shell/contracts'

// Regression guards for rejecting a TS-only last-rectangle cache. The target
// contract has no exclusive-owner lease or reset/reparent notification. These
// controlled targets exercise that contract; they are not native runtime proof.
function fixture(shellId = 'bounds-owner') {
  const state = sanitizeNativeBrowserShellState({ shellId, sidebarWidth: 240, sidebarMinimumWidth: 200 })
  const bounds = { x: 0, y: 0, width: 1200, height: 800 }
  const expected = { x: 240, y: 0, width: 960, height: 800 }
  const native = {
    available: true,
    acceptsRelease: true,
    parentWidth: bounds.width,
    applied: null as NativeBrowserShellRect | null,
    calls: [] as Array<NativeBrowserShellRect | null>,
  }
  const controller = new NativeBrowserShellMainRendererGeometryController({
    setMainWebContentsViewBoundsOverride(rect) {
      native.calls.push(rect ? { ...rect } : null)
      if (!native.available || rect === null && !native.acceptsRelease) return false
      // The native leased-view path clips against its current physical parent,
      // not a retained JS copy of the requested rectangle.
      native.applied = rect ? { ...rect, width: Math.max(0, Math.min(rect.width, native.parentWidth - rect.x)) } : null
      return true
    },
  })
  const geometry: NativeBrowserShellGeometry = {
    protocolVersion: NATIVE_BROWSER_SHELL_PROTOCOL_VERSION, shellId,
    sequence: 1, nativeLayoutRevision: state.nativeLayoutRevision,
    layoutRevision: state.singlePaneLayout.layoutRevision,
    enabled: false, targetWebContentsId: null, windowContentBounds: bounds,
    mainRendererFrame: expected, sidebarFrame: { x: 0, y: 0, width: 240, height: 800 },
    browserCardFrame: null, toolbarFrame: null, addressBarFrame: null,
    omniboxActivationFrame: null, splitControlFrame: null, tearOutTargetLayout: null,
    bookmarksFrame: null, viewportRect: null, splitViewports: [],
    viewportVisibilityAuthoritative: true,
    managedViewportTargetWebContentsIds: [], visibleViewportTargetWebContentsIds: [],
  }
  return { state, bounds, expected, native, controller, geometry }
}

test('equal state bounds repair an external native reset without a new publication revision', () => {
  const f = fixture()
  assert.equal(f.controller.applyState(f.state, f.bounds), 'applied')
  assert.deepEqual(f.native.applied, f.expected)
  f.native.applied = null // Public native reset; no target-contract notification.
  assert.equal(f.controller.applyState(f.state, f.bounds), 'applied')
  assert.deepEqual(f.native.applied, f.expected)
})

test('reapplyLatest repairs external bounds changes even at the same geometry sequence', () => {
  const f = fixture()
  assert.equal(f.controller.receive(f.geometry, f.state), 'applied')
  f.native.applied = { ...f.bounds }
  assert.equal(f.controller.reapplyLatest(f.state), 'applied')
  assert.deepEqual(f.native.applied, f.expected)
})

test('equal requested bounds are reapplied after physical-parent clipping and restoration', () => {
  const f = fixture()
  f.controller.receive(f.geometry, f.state)
  f.native.parentWidth = 900
  assert.equal(f.controller.reapplyLatest(f.state), 'applied')
  assert.deepEqual(f.native.applied, { ...f.expected, width: 660 })
  f.native.parentWidth = 1200
  assert.equal(f.controller.applyState(f.state, f.bounds), 'applied')
  assert.deepEqual(f.native.applied, f.expected)
})

test('retained Space source targets remain independent when their requested rectangles match', () => {
  const a = fixture('space-a'), b = fixture('space-b')
  a.controller.applyState(a.state, a.bounds)
  b.controller.applyState(b.state, b.bounds)
  a.native.applied = null
  a.controller.reapplyLatest(a.state) // No geometry has been received yet.
  assert.equal(a.native.applied, null)
  assert.equal(a.controller.receive(a.geometry, a.state), 'applied')
  assert.deepEqual(a.native.applied, a.expected)
  assert.deepEqual(b.native.applied, b.expected)
  assert.equal(a.controller.release(), 'released')
  assert.equal(a.native.applied, null)
  assert.deepEqual(b.native.applied, b.expected)
})

test('an equal rectangle still checks native availability and retries after recovery', () => {
  const f = fixture()
  f.controller.receive(f.geometry, f.state)
  f.native.available = false
  f.native.applied = null
  assert.equal(f.controller.applyState(f.state, f.bounds), 'pending')
  assert.equal(f.controller.reapplyLatest(f.state), 'pending')
  f.native.available = true
  assert.equal(f.controller.reapplyLatest(f.state), 'applied')
  assert.deepEqual(f.native.applied, f.expected)
})

test('release failure remains retryable and reattachment accepts the previous geometry sequence', () => {
  const f = fixture()
  f.controller.receive(f.geometry, f.state)
  f.native.acceptsRelease = false
  assert.equal(f.controller.release(), 'pending')
  assert.deepEqual(f.native.applied, f.expected)
  assert.equal(f.controller.reapplyLatest(f.state), 'pending')
  f.native.acceptsRelease = true
  assert.equal(f.controller.release(), 'released')
  assert.equal(f.native.applied, null)
  assert.equal(f.controller.receive(f.geometry, f.state), 'applied')
  assert.deepEqual(f.native.applied, f.expected)
})

test('a rejected geometry application does not prevent restoration of the prior state bounds', () => {
  const f = fixture()
  f.controller.applyState(f.state, f.bounds)
  f.native.available = false
  assert.equal(f.controller.receive({ ...f.geometry, mainRendererFrame: { ...f.expected, x: 300, width: 900 } }, f.state), 'pending')
  f.native.available = true
  assert.equal(f.controller.applyState(f.state, f.bounds), 'applied')
  assert.deepEqual(f.native.calls.at(-1), f.expected)
  assert.deepEqual(f.native.applied, f.expected)
})
