import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'

import { BrowserPageSession, getBrowserPageSession, releaseBrowserPageSession } from '../../src/main/features/browser-harness/page-session/index.ts'
import { createPlaywrightFacade } from '../../src/main/features/browser-harness/user-runtime/facades/playwright.ts'
import { createBrowserRunStorageFacade } from '../../src/main/features/browser-harness/user-runtime/facades/storage.ts'
import { withBrowserCursorActivity } from '../../src/main/features/browser-harness/cursor/activity-scope.ts'

type CdpCommand = {
  method: string
  params: Record<string, unknown>
  sessionId?: string
}

class FakeDebugger extends EventEmitter {
  attached = false
  attachCount = 0
  detachCount = 0
  commands: CdpCommand[] = []
  locatorActionResult: unknown = {
    ok: true,
    nodeId: 'css:#submit',
    point: { x: 44, y: 55 },
    box: { x: 10, y: 20, width: 68, height: 70 },
  }

  isAttached(): boolean {
    return this.attached
  }

  attach(version: string): void {
    assert.equal(version, '1.3')
    this.attachCount += 1
    this.attached = true
  }

  detach(): void {
    this.detachCount += 1
    this.attached = false
  }

  async sendCommand(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<Record<string, unknown>> {
    this.commands.push({ method, params, sessionId })
    switch (method) {
      case 'Page.addScriptToEvaluateOnNewDocument':
        return { identifier: 'radius-helper' }
      case 'Page.getFrameTree':
        return { frameTree: { frame: { id: 'main-frame' } } }
      case 'Page.createIsolatedWorld':
        assert.equal(params.frameId, 'main-frame')
        assert.equal(params.worldName, 'RadiusBrowserHarness')
        return { executionContextId: 42 }
      case 'Runtime.evaluate': {
        const expression = String(params.expression || '')
        if (expression.includes('helper["observe"]')) {
          return {
            result: {
              value: {
                url: 'https://example.test/',
                title: 'Example',
                text: 'Submit',
                viewport: { width: 800, height: 600, deviceScaleFactor: 2, scrollX: 0, scrollY: 10 },
                activeElement: null,
                headings: [],
                controls: [],
                links: [],
                buttons: [],
                inputs: [],
                selects: [],
                dialogs: [],
                popovers: [],
                toasts: [],
              },
            },
          }
        }
        if (expression.includes('helper["inspectPage"]')) {
          return {
            result: {
              value: {
                url: 'https://example.test/',
                title: 'Example',
                links: [{ text: 'Next', href: 'https://example.test/next' }],
                forms: [],
                buttons: [{ text: 'Submit', selector: '#submit' }],
                statusText: 'Ready',
              },
            },
          }
        }
        if (expression.includes('helper["performLocatorAction"]')) {
          return {
            result: {
              value: this.locatorActionResult,
            },
          }
        }
        if (expression.includes('viewport')) {
          return { result: { value: { width: 800, height: 600, deviceScaleFactor: 2, scrollX: 0, scrollY: 10 } } }
        }
        return { result: { value: null } }
      }
      case 'Page.captureScreenshot':
        return { data: Buffer.from('fake-png').toString('base64') }
      case 'DOM.getDocument':
        return { root: { nodeId: 1 } }
      case 'DOM.querySelector':
        assert.equal(params.nodeId, 1)
        assert.equal(params.selector, '#submit')
        return { nodeId: 7 }
      case 'DOM.getBoxModel':
        assert.equal(params.nodeId, 7)
        return {
          model: {
            border: [10, 20, 110, 20, 110, 60, 10, 60],
          },
        }
      case 'IndexedDB.enable':
        return {}
      case 'IndexedDB.requestDatabaseNames':
        return { databaseNames: ['linear', 'analytics'] }
      case 'IndexedDB.requestDatabase':
        return {
          databaseWithObjectStores: {
            name: params.databaseName,
            version: 3,
            objectStores: [{
              name: 'issues',
              keyPath: { type: 'string', string: 'id' },
              autoIncrement: false,
              indexes: [{ name: 'byState', keyPath: { type: 'string', string: 'state' }, unique: false, multiEntry: false }],
            }],
          },
        }
      case 'IndexedDB.requestData':
        assert.deepEqual(params.keyRange, {
          lower: { type: 'string', string: 'Done' },
          upper: { type: 'string', string: 'Done' },
          lowerOpen: false,
          upperOpen: false,
        })
        return {
          hasMore: true,
          objectStoreDataEntries: [{
            key: { type: 'string', value: 'issue-1' },
            primaryKey: { type: 'number', value: 1 },
            value: {
              type: 'object',
              objectId: 'object-issue-1',
              description: 'Object',
              preview: {
                type: 'object',
                overflow: true,
                properties: [{ name: 'id', type: 'string', value: 'ISSUE-0' }],
              },
            },
          }],
        }
      case 'Runtime.callFunctionOn': {
        assert.equal(params.objectId, 'object-issue-1')
        assert.equal(params.returnByValue, true)
        assert.deepEqual((params.arguments as Array<{ value: unknown }>)[0]?.value, [
          'id',
          'title',
          'author',
          'authorId',
          'authorName',
          'authority',
          'authoredAt',
          'nested.state',
        ])
        return {
          result: {
            type: 'object',
            value: {
              id: 'ISSUE-0',
              title: 'Fix hover menus',
              author: 'Michael',
              authorId: 'user-1',
              authorName: 'Michael Klikushin',
              authority: 'workspace-owner',
              authoredAt: '2026-06-21T05:00:00Z',
              'nested.state': 'Done',
            },
          },
        }
      }
      default:
        return {}
    }
  }
}

function makeSession(getZoomFactor = () => 1) {
  const fakeDebugger = new FakeDebugger()
  const wc = {
    id: 123,
    debugger: fakeDebugger,
    getURL: () => 'https://example.test/path',
    getZoomFactor,
    isDestroyed: () => false,
    once: () => undefined,
  } as unknown as WebContents
  return {
    fakeDebugger,
    session: new BrowserPageSession(wc),
  }
}

test('recording geometry follows viewport ownership and stays unavailable through temporary overrides', async () => {
  const { fakeDebugger, session } = makeSession()
  assert.deepEqual(session.recordingGeometry, { viewport: null, scale: 1, zoomFactor: 1, revision: 0, changedAtMs: session.recordingGeometry.changedAtMs, updating: false })
  const params = { width: 1024, height: 640, deviceScaleFactor: 0, mobile: false, scale: 0.5 }
  let finish!: () => void
  const send = fakeDebugger.sendCommand.bind(fakeDebugger)
  fakeDebugger.sendCommand = async (method, args, id) => {
    if (method === 'Emulation.setDeviceMetricsOverride') await new Promise<void>(r => { finish = r })
    return send(method, args, id)
  }
  const pending = session.applyViewportEmulation(params, 0.5)
  assert.equal(session.recordingGeometry.updating, true)
  await new Promise(r => setImmediate(r))
  finish(); await pending
  fakeDebugger.sendCommand = send
  const ready = session.recordingGeometry
  assert.equal(ready.updating, false)
  assert.equal(ready.revision, 2)
  assert.ok(ready.changedAtMs > 0)
  assert.deepEqual(ready.viewport, { width: 1024, height: 640 }, 'includes scrollbars, unlike layout-metric clientWidth')
  await assert.rejects(session.withTemporaryViewportOverride({ ...params, width: 1280 }, async () => {
    assert.equal(session.recordingGeometry.updating, true)
    throw new Error('failed screenshot')
  }), /failed screenshot/)
  assert.equal(session.recordingGeometry.updating, false)
  assert.equal(session.recordingGeometry.revision, 4)
  assert.deepEqual(session.recordingGeometry.viewport, ready.viewport)
  await session.clearViewportEmulation()
  assert.equal(session.recordingGeometry.viewport, null)
  assert.equal(session.recordingGeometry.revision, 6)
  assert.equal(fakeDebugger.commands.some(c => c.method === 'Runtime.evaluate'), false, 'geometry inspection never runs website JS')
})

test('recording cannot trust a failed restore or a detached emulation owner', async () => {
  const { fakeDebugger, session } = makeSession()
  const params = { width: 1024, height: 640, deviceScaleFactor: 0, mobile: false, scale: 0.5 }
  await session.applyViewportEmulation(params, 0.5)
  const send = fakeDebugger.sendCommand.bind(fakeDebugger)
  await session.withTemporaryViewportOverride({ ...params, width: 1280 }, async () => {
    fakeDebugger.sendCommand = async () => { throw new Error('restore failed') }
  })
  assert.equal(session.recordingGeometry.updating, true)
  fakeDebugger.sendCommand = send
  await session.clearViewportEmulation()
  assert.equal(session.recordingGeometry.updating, false)
  await session.applyViewportEmulation(params, 0.5)
  fakeDebugger.emit('detach', {}, 'target_closed')
  assert.equal(session.recordingGeometry.updating, true)
})

test('debugger detach publishes a recording gap without reading native zoom during teardown', async () => {
  let tearingDown = false
  let zoomReads = 0
  const { fakeDebugger, session } = makeSession(() => {
    zoomReads++
    // Electron can destroy its zoom controller before isDestroyed() becomes true.
    assert.equal(tearingDown, false, 'native zoom is unavailable during target-closed detach')
    return 1.5
  })
  await session.applyViewportEmulation({ width: 1024, height: 640, scale: 0.5, deviceScaleFactor: 0, mobile: false })
  const before = session.recordingGeometry
  const seen: typeof before[] = []
  const unsubscribe = session.recordingGeometryHistory.subscribe(() => {
    seen.push(session.recordingGeometry)
  })
  const safeReads = zoomReads
  tearingDown = true
  fakeDebugger.attached = false
  fakeDebugger.emit('detach', {}, 'target closed')
  const gap = session.recordingGeometry
  assert.equal(zoomReads, safeReads)
  assert.deepEqual(gap, { ...before, revision: before.revision + 1, changedAtMs: gap.changedAtMs, updating: true })
  assert.deepEqual(session.recordingGeometryHistory.snapshot().at(-1), gap)
  assert.deepEqual(seen, [gap], 'reentrant recording subscribers must remain safe')
  await session.detach()
  assert.equal(zoomReads, safeReads, 'releasing an already detached session must also be safe')
  assert.equal(seen.length, 2, 'the subscriber must not be removed after a failed native read')
  unsubscribe()
})

test('recording zoom refreshes while live and after detached viewport ownership is restored', async () => {
  let zoom = 1.25
  const { session } = makeSession(() => zoom)
  assert.equal(session.recordingGeometry.zoomFactor, 1.25)
  zoom = 1.5
  assert.equal(session.recordingGeometry.zoomFactor, 1.5)
  await session.attach()
  await session.detach()
  zoom = 2
  assert.equal(session.recordingGeometry.zoomFactor, 1.5)
  assert.equal(session.recordingGeometry.updating, true)
  await session.clearViewportEmulation()
  assert.equal(session.recordingGeometry.zoomFactor, 2)
  assert.equal(session.recordingGeometry.updating, false)
  zoom = 1.75
  assert.equal(session.recordingGeometry.zoomFactor, 1.75)
})

test('owned viewport dimensions include scrollbars consistently for evidence and recording', async () => {
  const { fakeDebugger, session } = makeSession()
  const send = fakeDebugger.sendCommand.bind(fakeDebugger)
  fakeDebugger.sendCommand = async (method, params, id) => method === 'Page.getLayoutMetrics'
    ? { cssVisualViewport: { clientWidth: 1009, clientHeight: 625, pageX: 0, pageY: 300, scale: 1 },
      visualViewport: { clientWidth: 2018, clientHeight: 1250 } }
    : send(method, params, id)
  await session.applyViewportEmulation({ width: 1024, height: 640, scale: 0.5, deviceScaleFactor: 0, mobile: false }, 0.5)
  assert.deepEqual(await session.getViewport(), { width: 1024, height: 640, scrollX: 0, scrollY: 300, deviceScaleFactor: 2 })
  await session.withTemporaryViewportOverride({ width: 1280, height: 900, mobile: false, deviceScaleFactor: 1 }, async () => {
    assert.equal((await session.getViewport()).width, 1009, 'a temporary override must not reuse owned dimensions')
  })
  await session.clearViewportEmulation()
  assert.equal((await session.getViewport()).width, 1009)
})

test('releasing and reacquiring a page session does not accumulate destroyed listeners', async () => {
  const wc = Object.assign(new EventEmitter(), {
    id: 901,
    debugger: new FakeDebugger(),
    getZoomFactor: () => 1,
    isDestroyed: () => false,
  })
  const target = wc as unknown as WebContents
  for (let i = 0; i < 1_000; i++) {
    const session = getBrowserPageSession(target)
    assert.equal(getBrowserPageSession(target), session)
    assert.equal(wc.listenerCount('destroyed'), 1)
    await session.attach()
    await releaseBrowserPageSession(target)
    assert.equal(wc.listenerCount('destroyed'), 0)
    assert.equal(wc.debugger.listenerCount('message'), 0)
    assert.equal(wc.debugger.listenerCount('detach'), 0)
  }
  await releaseBrowserPageSession(target)
})

test('page session destruction cleans up even after Chromium has detached the debugger', async () => {
  let destroyed = false
  const wc = Object.assign(new EventEmitter(), {
    id: 902,
    debugger: new FakeDebugger(),
    getZoomFactor: () => 1,
    isDestroyed: () => destroyed,
  })
  const target = wc as unknown as WebContents
  await getBrowserPageSession(target).attach()
  wc.debugger.attached = false
  wc.debugger.emit('detach', {}, 'target_closed')
  destroyed = true
  wc.emit('destroyed')
  assert.equal(wc.listenerCount('destroyed'), 0)
  assert.equal(wc.debugger.listenerCount('message'), 0)
  assert.equal(wc.debugger.listenerCount('detach'), 0)
  assert.throws(() => getBrowserPageSession(target), /target is destroyed/)
  await releaseBrowserPageSession(target)
})

test('explicit detach removes JS listeners when the native debugger is already detached', async () => {
  const { fakeDebugger, session } = makeSession()
  for (let i = 0; i < 20; i++) {
    await session.attach()
    fakeDebugger.attached = false
    fakeDebugger.emit('detach', {}, 'target_closed')
    await session.detach()
    assert.equal(fakeDebugger.listenerCount('message'), 0)
    assert.equal(fakeDebugger.listenerCount('detach'), 0)
  }
  assert.equal(fakeDebugger.detachCount, 0)
})

test('BrowserPageSession attaches once, enables CDP domains, and preserves cdp.send escape hatch', async () => {
  const { fakeDebugger, session } = makeSession()

  await session.send('Runtime.evaluate', { expression: '1 + 1' })
  await session.send('Runtime.evaluate', { expression: '2 + 2' })

  assert.equal(fakeDebugger.attachCount, 1)
  assert.deepEqual(
    fakeDebugger.commands.slice(0, 4).map((command) => command.method),
    ['Page.enable', 'Runtime.enable', 'DOM.enable', 'Target.setAutoAttach'],
  )
  // Network streams every request of every page into main, so it is enabled
  // only for the network buffer (RADIUS_BROWSER_NETWORK_BUFFER=1; see
  // network-buffer-session.test.ts).
  assert.equal(fakeDebugger.commands.some((command) => command.method === 'Network.enable'), false)
  assert.ok(fakeDebugger.commands.some((command) => command.method === 'Page.setLifecycleEventsEnabled'))
  assert.equal(fakeDebugger.commands.filter((command) => command.method === 'Runtime.evaluate').length, 2)

  await session.detach()
  assert.equal(fakeDebugger.detachCount, 1)
  assert.equal(fakeDebugger.isAttached(), false)
})

test('BrowserPageSession reports non-serializable evaluate arguments before CDP execution', async () => {
  const { fakeDebugger, session } = makeSession()

  await assert.rejects(
    () => session.evaluatePageFunction((value) => value, [1n]),
    /Page evaluate arguments must be JSON-serializable/,
  )

  assert.equal(fakeDebugger.commands.length, 0)
})

test('BrowserPageSession resolves load waits from CDP lifecycle events and resets page contexts on navigation', async () => {
  const { fakeDebugger, session } = makeSession()

  const pendingLoad = session.waitForLoadState('load', 1_000, 500)
  await new Promise((resolve) => setTimeout(resolve, 0))
  fakeDebugger.emit('message', {}, 'Page.lifecycleEvent', { name: 'load' })
  await pendingLoad

  await session.performLocatorAction({ kind: 'css', value: '#submit' }, 'click')
  const initialWorldCount = fakeDebugger.commands.filter((command) => command.method === 'Page.createIsolatedWorld').length

  fakeDebugger.emit('message', {}, 'Page.frameStartedLoading', { frameId: 'main-frame' })
  await session.performLocatorAction({ kind: 'css', value: '#submit' }, 'click')

  assert.equal(
    fakeDebugger.commands.filter((command) => command.method === 'Page.createIsolatedWorld').length,
    initialWorldCount + 1,
  )
})

test('BrowserPageSession initializes attached CDP target sessions for OOPIFs', async () => {
  const { fakeDebugger, session } = makeSession()

  await session.send('Runtime.evaluate', { expression: '1' })
  fakeDebugger.emit('message', {}, 'Target.attachedToTarget', {
    sessionId: 'child-session',
    targetInfo: { targetId: 'child-target', type: 'iframe' },
  })
  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.deepEqual(
    fakeDebugger.commands
      .filter((command) => command.sessionId === 'child-session')
      .map((command) => command.method),
    [
      'Page.enable',
      'Runtime.enable',
      'DOM.enable',
      'Page.setLifecycleEventsEnabled',
      'Page.getFrameTree',
      'Page.addScriptToEvaluateOnNewDocument',
    ],
  )
})

test('BrowserPageSession exposes CDP screenshots and page-side observations', async () => {
  const { fakeDebugger, session } = makeSession()

  const screenshot = await session.captureScreenshot({
    format: 'png',
    clip: { x: 1, y: 2, width: 3, height: 4, scale: 1 },
  })
  const observation = await session.observe(123)

  assert.equal(screenshot.data, Buffer.from('fake-png').toString('base64'))
  assert.equal(observation.title, 'Example')
  assert.deepEqual(
    fakeDebugger.commands
      .filter((command) => command.method === 'Page.captureScreenshot')
      .map((command) => command.params),
    [{ format: 'png', clip: { x: 1, y: 2, width: 3, height: 4, scale: 1 } }],
  )
  assert.equal(
    fakeDebugger.commands.filter((command) => (
      command.method === 'Runtime.evaluate' &&
      String(command.params.expression || '').includes('helper["observe"]')
    )).length,
    1,
  )
})

test('read-only page observations work without a lease while native input still requires control', async () => {
  const { fakeDebugger, session } = makeSession()
  let inputChecks = 0
  await withBrowserCursorActivity(() => {}, async () => {
    const observation = await session.observe(123)
    const screenshot = await session.captureScreenshot({ format: 'png' })
    assert.equal(observation.title, 'Example')
    assert.equal(observation.text, 'Submit')
    assert.equal(screenshot.data, Buffer.from('fake-png').toString('base64'))
    assert.equal(inputChecks, 0, 'Read commands preserve the read-only RPC exemption')
    await assert.rejects(session.dispatchMouseClick({ x: 10, y: 20 }), /no control lease/)
  }, () => { inputChecks++; throw new Error('no control lease') })
  assert(inputChecks > 0)
  assert.equal(fakeDebugger.commands.filter(command => command.method.startsWith('Input.')).length, 0)
})

test('BrowserPageSession routes page inspection through the isolated-world helper', async () => {
  const { fakeDebugger, session } = makeSession()

  const inspection = await session.inspectPage({ includeText: true, maxTextChars: 500 })

  assert.equal(inspection.title, 'Example')
  assert.deepEqual(inspection.links, [{ text: 'Next', href: 'https://example.test/next' }])
  assert.equal(
    fakeDebugger.commands.filter((command) => (
      command.method === 'Runtime.evaluate' &&
      String(command.params.expression || '').includes('helper["inspectPage"]')
    )).length,
    1,
  )
})

test('BrowserPageSession batches locator click prep through helper and dispatches native CDP input', async () => {
  const { fakeDebugger, session } = makeSession()

  const result = await session.performLocatorAction(
    { kind: 'role', value: 'button', name: 'Submit' },
    'click',
  )

  assert.equal(typeof result, 'object')
  assert.equal((result as { ok?: unknown }).ok, true)
  assert.equal((result as { nodeId?: unknown }).nodeId, 'css:#submit')
  assert.equal(fakeDebugger.attachCount, 1)
  assert.equal(
    fakeDebugger.commands.filter((command) => command.method === 'Page.addScriptToEvaluateOnNewDocument').length,
    1,
  )
  assert.equal(
    fakeDebugger.commands.filter((command) => (
      command.method === 'Runtime.evaluate' &&
      String(command.params.expression || '').includes('helper["performLocatorAction"]')
    )).length,
    1,
  )
  assert.deepEqual(
    fakeDebugger.commands
      .filter((command) => command.method === 'Input.dispatchMouseEvent')
      .map((command) => command.params.type),
    ['mouseMoved', 'mousePressed', 'mouseReleased'],
  )
  assert.deepEqual(
    fakeDebugger.commands
      .filter((command) => command.method === 'Input.dispatchMouseEvent')
      .map((command) => ({ x: command.params.x, y: command.params.y })),
    [{ x: 44, y: 55 }, { x: 44, y: 55 }, { x: 44, y: 55 }],
  )
})

test('BrowserPageSession dispatches locator hover as a native mouse move', async () => {
  const { fakeDebugger, session } = makeSession()

  const result = await session.performLocatorAction(
    { kind: 'role', value: 'button', name: 'Menu' },
    'hover',
  )

  assert.equal((result as { ok?: unknown }).ok, true)
  assert.ok(fakeDebugger.commands.some((command) => (
    command.method === 'Runtime.evaluate' &&
    String(command.params.expression || '').includes('"hoverPrep"')
  )))
  assert.deepEqual(
    fakeDebugger.commands
      .filter((command) => command.method === 'Input.dispatchMouseEvent')
      .map((command) => command.params.type),
    ['mouseMoved'],
  )
})

test('BrowserPageSession fills locator text through native select-all and insertText', async () => {
  const { fakeDebugger, session } = makeSession()

  const result = await session.performLocatorAction(
    { kind: 'css', value: '#editor' },
    'fill',
    { value: 'hello editor' },
  )

  assert.equal((result as { ok?: unknown }).ok, true)
  assert.ok(fakeDebugger.commands.some((command) => (
    command.method === 'Runtime.evaluate' &&
    String(command.params.expression || '').includes('"fillPrep"')
  )))
  assert.deepEqual(
    fakeDebugger.commands
      .filter((command) => command.method === 'Input.dispatchMouseEvent')
      .map((command) => command.params.type),
    ['mouseMoved', 'mousePressed', 'mouseReleased'],
  )
  // Select-all is a Meta/Control shortcut: dispatched as rawKeyDown (no text),
  // with the virtual key code Chromium needs to treat it as the accelerator.
  assert.ok(fakeDebugger.commands.some((command) => (
    command.method === 'Input.dispatchKeyEvent' &&
    (command.params.type === 'rawKeyDown' || command.params.type === 'keyDown') &&
    command.params.key === 'A' &&
    command.params.windowsVirtualKeyCode === 65
  )))
  assert.ok(fakeDebugger.commands.some((command) => (
    command.method === 'Input.insertText' &&
    command.params.text === 'hello editor'
  )))
})

test('BrowserPageSession clears locator text through native select-all and Backspace', async () => {
  const { fakeDebugger, session } = makeSession()

  const result = await session.performLocatorAction(
    { kind: 'css', value: '#editor' },
    'clear',
  )

  assert.equal((result as { ok?: unknown }).ok, true)
  assert.ok(fakeDebugger.commands.some((command) => command.method === 'Input.dispatchKeyEvent' && command.params.key === 'Backspace'))
  assert.equal(fakeDebugger.commands.some((command) => command.method === 'Input.insertText'), false)
})

test('BrowserPageSession preserves locator click prep errors without dispatching input', async () => {
  const { fakeDebugger, session } = makeSession()
  fakeDebugger.locatorActionResult = {
    ok: false,
    error: 'element is not visible',
    nodeId: 'css:#monthly',
    box: { x: 10, y: 20, width: 0, height: 0 },
  }

  const result = await session.performLocatorAction(
    { kind: 'role', value: 'link', name: 'MONTHLY' },
    'click',
  )

  assert.deepEqual(result, fakeDebugger.locatorActionResult)
  assert.equal(
    fakeDebugger.commands.filter((command) => command.method === 'Input.dispatchMouseEvent').length,
    0,
  )
})

test('BrowserPageSession turns locator click prep without a point into a structured geometry error', async () => {
  const { fakeDebugger, session } = makeSession()
  fakeDebugger.locatorActionResult = {
    ok: true,
    nodeId: 'css:#empty',
    box: { x: 10, y: 20, width: 0, height: 0 },
  }

  const result = await session.performLocatorAction(
    { kind: 'css', value: '#empty' },
    'click',
  )

  assert.equal(typeof result, 'object')
  assert.equal((result as { ok?: unknown }).ok, false)
  assert.equal((result as { error?: unknown }).error, 'element does not have a clickable bounding box')
  assert.equal(
    fakeDebugger.commands.filter((command) => command.method === 'Input.dispatchMouseEvent').length,
    0,
  )
})

test('BrowserPageSession resolves css node geometry with DOM.getBoxModel before falling back to helper', async () => {
  const { fakeDebugger, session } = makeSession()

  const rect = await session.resolveDomNodeRect('css:#submit')

  assert.deepEqual(rect, { x: 10, y: 20, width: 100, height: 40 })
  assert.deepEqual(
    fakeDebugger.commands
      .filter((command) => command.method.startsWith('DOM.'))
      .map((command) => command.method),
    ['DOM.enable', 'DOM.getDocument', 'DOM.querySelector', 'DOM.scrollIntoViewIfNeeded', 'DOM.getBoxModel'],
  )
})

test('tab.playwright.mouse supports Playwright-style move/click/wheel shims', async () => {
  const { fakeDebugger } = makeSession()
  const wc = {
    id: 789,
    debugger: fakeDebugger,
    getURL: () => 'https://example.test/app',
    getZoomFactor: () => 1,
    isDestroyed: () => false,
    once: () => undefined,
  } as unknown as WebContents
  const playwright = createPlaywrightFacade({
    wc,
    getVisibleDom: async () => ({}),
  })
  const mouse = playwright.mouse as {
    move: (input: unknown, ...rest: unknown[]) => Promise<unknown>
    click: (input: unknown, ...rest: unknown[]) => Promise<unknown>
    wheel: (input: unknown, ...rest: unknown[]) => Promise<unknown>
  }

  await mouse.move(10, 20)
  await mouse.click({ x: 30, y: 40, button: 'right' })
  await mouse.wheel(0, 250)

  assert.deepEqual(
    fakeDebugger.commands
      .filter((command) => command.method === 'Input.dispatchMouseEvent')
      .map((command) => command.params.type),
    ['mouseMoved', 'mouseMoved', 'mousePressed', 'mouseReleased', 'mouseWheel'],
  )
  assert.ok(fakeDebugger.commands.some((command) => command.method === 'Input.dispatchMouseEvent' && command.params.deltaY === 250))
})

test('tab.storage.indexedDB exposes current-origin bounded metadata and redacted samples', async () => {
  const { fakeDebugger } = makeSession()
  const wc = {
    id: 456,
    debugger: fakeDebugger,
    getURL: () => 'https://example.test/app',
    getZoomFactor: () => 1,
    isDestroyed: () => false,
    once: () => undefined,
  } as unknown as WebContents
  const storage = createBrowserRunStorageFacade({ wc })
  const indexedDB = storage.indexedDB as {
    listDatabases: (input?: unknown) => Promise<Record<string, unknown>>
    describeDatabase: (input: unknown) => Promise<Record<string, unknown>>
    sampleStore: (input: unknown) => Promise<Record<string, unknown>>
  }

  const names = await indexedDB.listDatabases()
  assert.deepEqual(names, { origin: 'https://example.test', databaseNames: ['linear', 'analytics'], databaseCount: 2 })

  const described = await indexedDB.describeDatabase({ databaseName: 'linear' })
  assert.equal(described.origin, 'https://example.test')
  assert.equal(described.databaseName, 'linear')
  assert.equal(described.objectStoreCount, 1)

  const shapeSample = await indexedDB.sampleStore({
    databaseName: 'linear',
    objectStoreName: 'issues',
    indexName: 'byState',
    key: 'Done',
    limit: 1,
  })
  const [shapeEntry] = shapeSample.entries as Array<{ value: { keys?: string[] } }>
  assert.deepEqual(shapeEntry.value.keys, ['id'])

  const sample = await indexedDB.sampleStore({
    databaseName: 'linear',
    objectStoreName: 'issues',
    indexName: 'byState',
    key: 'Done',
    limit: 200,
    fields: [
      'id',
      'title',
      'author',
      'authorId',
      'authorName',
      'authority',
      'authoredAt',
      'authToken',
      'sessionId',
      'csrfToken',
      'apiKey',
      'nested.state',
    ],
  })
  assert.equal(sample.limit, 50)
  assert.equal(sample.hasMore, true)
  assert.equal(sample.returnedCount, 1)
  const [entry] = sample.entries as Array<{ value: Record<string, unknown> }>
  assert.deepEqual(entry.value.authToken, { redacted: true })
  assert.deepEqual(entry.value.sessionId, { redacted: true })
  assert.deepEqual(entry.value.csrfToken, { redacted: true })
  assert.deepEqual(entry.value.apiKey, { redacted: true })
  assert.deepEqual(entry.value.title, { type: 'string', charCount: 15, preview: 'Fix hover menus' })
  assert.deepEqual(entry.value.author, { type: 'string', charCount: 7, preview: 'Michael' })
  assert.deepEqual(entry.value.authorId, { type: 'string', charCount: 6, preview: 'user-1' })
  assert.deepEqual(entry.value.authorName, { type: 'string', charCount: 17, preview: 'Michael Klikushin' })
  assert.deepEqual(entry.value.authority, { type: 'string', charCount: 15, preview: 'workspace-owner' })
  assert.deepEqual(entry.value.authoredAt, { type: 'string', charCount: 20, preview: '2026-06-21T05:00:00Z' })
  assert.deepEqual(entry.value['nested.state'], { type: 'string', charCount: 4, preview: 'Done' })
  assert.equal(
    fakeDebugger.commands.some((command) => command.method === 'IndexedDB.requestData' && command.params.securityOrigin === 'https://example.test'),
    true,
  )

  await assert.rejects(
    () => indexedDB.listDatabases({ origin: 'https://other.test' }),
    /only allows the current tab origin/,
  )
})

test('BrowserPageSession retries helper install without runImmediately when the first attempt is rejected', async () => {
  class RetryDebugger extends FakeDebugger {
    rejectsRunImmediately = true
    async sendCommand(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
      if (method === 'Page.addScriptToEvaluateOnNewDocument' && params.runImmediately === true && this.rejectsRunImmediately) {
        this.commands.push({ method, params, sessionId })
        this.rejectsRunImmediately = false
        throw new Error('Invalid parameter: runImmediately')
      }
      return super.sendCommand(method, params, sessionId)
    }
  }
  const fakeDebugger = new RetryDebugger()
  const wc = {
    id: 42,
    debugger: fakeDebugger,
    getZoomFactor: () => 1,
    isDestroyed: () => false,
  } as unknown as WebContents
  const session = new BrowserPageSession(wc)

  await session.observe(123)

  const installCalls = fakeDebugger.commands.filter((command) => command.method === 'Page.addScriptToEvaluateOnNewDocument')
  assert.equal(installCalls.length, 2)
  assert.equal(installCalls[0].params.runImmediately, true)
  assert.equal(installCalls[1].params.runImmediately, undefined)
})

test('BrowserPageSession recreates the isolated world after a stale-context error and retries the helper call', async () => {
  class StaleContextDebugger extends FakeDebugger {
    failedHelperOnce = false
    async sendCommand(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
      if (
        method === 'Runtime.evaluate' &&
        !this.failedHelperOnce &&
        String(params.expression || '').includes('helper["observe"]')
      ) {
        this.commands.push({ method, params, sessionId })
        this.failedHelperOnce = true
        throw new Error('{"code":-32000,"message":"Cannot find context with specified id"}')
      }
      return super.sendCommand(method, params, sessionId)
    }
  }
  const fakeDebugger = new StaleContextDebugger()
  const wc = {
    id: 99,
    debugger: fakeDebugger,
    getZoomFactor: () => 1,
    isDestroyed: () => false,
  } as unknown as WebContents
  const session = new BrowserPageSession(wc)

  const observation = await session.observe(100)

  assert.equal(observation.title, 'Example')
  const isolatedWorlds = fakeDebugger.commands.filter((command) => command.method === 'Page.createIsolatedWorld')
  assert.equal(isolatedWorlds.length, 2)
  const observeCalls = fakeDebugger.commands.filter((command) => (
    command.method === 'Runtime.evaluate' &&
    String(command.params.expression || '').includes('helper["observe"]')
  ))
  assert.equal(observeCalls.length, 2)
})

test('BrowserPageSession reads the viewport via Page.getLayoutMetrics when cssVisualViewport is present', async () => {
  class LayoutMetricsDebugger extends FakeDebugger {
    async sendCommand(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
      if (method === 'Page.getLayoutMetrics') {
        return {
          cssVisualViewport: { clientWidth: 1200, clientHeight: 800, pageX: 0, pageY: 250 },
          visualViewport: { clientWidth: 2400, clientHeight: 1600, pageX: 0, pageY: 500 },
        }
      }
      return super.sendCommand(method, params, sessionId)
    }
  }
  const fakeDebugger = new LayoutMetricsDebugger()
  const wc = {
    id: 77,
    debugger: fakeDebugger,
    getZoomFactor: () => 1,
    isDestroyed: () => false,
  } as unknown as WebContents
  const session = new BrowserPageSession(wc)

  const viewport = await session.getViewport()

  assert.deepEqual(viewport, { width: 1200, height: 800, deviceScaleFactor: 2, scrollX: 0, scrollY: 250 })
  assert.equal(
    fakeDebugger.commands.filter((command) => (
      command.method === 'Runtime.evaluate' &&
      String(command.params.expression || '').includes('helper["viewport"]')
    )).length,
    0,
  )
})

test('isolated-world evaluation retries after a navigation the harness did not start destroys the context', async () => {
  const { fakeDebugger, session } = makeSession()
  // Warm the isolated world so the next call uses the cached context.
  await session.performLocatorAction({ kind: 'css', value: '#submit' }, 'click')
  const worldsBefore = fakeDebugger.commands.filter((command) => command.method === 'Page.createIsolatedWorld').length

  // Page JS navigates (location.href = …): the cached context dies under the
  // next helper call. Fail the first two attempts, then let the third succeed
  // once DOMContentLoaded has fired for the new document.
  let evaluateFailures = 0
  const originalSend = fakeDebugger.sendCommand.bind(fakeDebugger)
  fakeDebugger.sendCommand = async (method, params = {}, sessionId) => {
    if (method === 'Runtime.evaluate' && String(params.expression || '').includes('helper["performLocatorAction"]') && evaluateFailures < 2) {
      evaluateFailures += 1
      throw new Error('Execution context was destroyed.')
    }
    return originalSend(method, params, sessionId)
  }
  fakeDebugger.emit('message', {}, 'Page.frameStartedLoading', { frameId: 'main-frame' })
  const pending = session.performLocatorAction({ kind: 'css', value: '#submit' }, 'click')
  // The retry waits for the new document before rebinding; deliver it.
  await new Promise((resolve) => setTimeout(resolve, 20))
  fakeDebugger.emit('message', {}, 'Page.lifecycleEvent', { name: 'DOMContentLoaded' })
  const result = await pending
  assert.equal((result as { ok?: boolean }).ok, true)
  assert.equal(evaluateFailures, 2, 'two stale contexts were tolerated, not one')
  const worldsAfter = fakeDebugger.commands.filter((command) => command.method === 'Page.createIsolatedWorld').length
  assert.ok(worldsAfter >= worldsBefore + 1, 'the isolated world was rebuilt for the new document')
})

test('a non-context error during isolated-world evaluation is not retried', async () => {
  const { fakeDebugger, session } = makeSession()
  await session.performLocatorAction({ kind: 'css', value: '#submit' }, 'click')
  let calls = 0
  const originalSend = fakeDebugger.sendCommand.bind(fakeDebugger)
  fakeDebugger.sendCommand = async (method, params = {}, sessionId) => {
    if (method === 'Runtime.evaluate' && String(params.expression || '').includes('helper["performLocatorAction"]')) {
      calls += 1
      throw new Error('Some unrelated CDP failure')
    }
    return originalSend(method, params, sessionId)
  }
  await assert.rejects(() => session.performLocatorAction({ kind: 'css', value: '#submit' }, 'click'), /unrelated CDP failure/)
  assert.equal(calls, 1)
})

test('a locator wait after page JS navigates binds to the new document, not the transient one, and ignores iframe lifecycle', async () => {
  const { fakeDebugger, session } = makeSession()
  // Distinct isolated-world ids per document: 42 (old), 43 (transient initial
  // document of the new navigation), 44 (the real new document).
  let worlds = 0
  let staleForTransient = 0
  const contextIds: number[] = []
  const originalSend = fakeDebugger.sendCommand.bind(fakeDebugger)
  fakeDebugger.sendCommand = async (method, params = {}, sessionId) => {
    if (method === 'Page.createIsolatedWorld') { worlds += 1; return { executionContextId: 41 + worlds } }
    if (method === 'Runtime.evaluate' && String(params.expression || '').includes('helper["performLocatorAction"]')) {
      contextIds.push(Number(params.contextId))
      if (params.contextId === 43) { staleForTransient += 1; throw new Error('Cannot find context with specified id') }
    }
    return originalSend(method, params, sessionId)
  }
  // Warm world 42, then page JS sets location.href (main-world evaluate, no
  // navigation bookkeeping by the harness), and the frame starts loading.
  await session.performLocatorAction({ kind: 'css', value: '#submit' }, 'click')
  assert.deepEqual(contextIds, [42], 'the warm-up ran in the first document')
  await session.evaluatePageFunction(() => { (globalThis as { location?: { href: string } }).location!.href = '/nav2' }, [], { world: 'main', readonly: false })
  // Electron delivers top-level messages with an empty-string session id.
  fakeDebugger.emit('message', {}, 'Page.frameStartedLoading', { frameId: 'main-frame' }, '')
  fakeDebugger.emit('message', {}, 'Runtime.executionContextsCleared', {}, '')

  const pending = session.performLocatorAction({ kind: 'css', value: '#target' }, 'click')
  await new Promise((resolve) => setTimeout(resolve, 20))
  // An OOPIF's DOMContentLoaded (child session) and a same-process iframe's
  // lifecycle event must not release the wait for the main document.
  fakeDebugger.emit('message', {}, 'Page.lifecycleEvent', { name: 'DOMContentLoaded' }, 'child-session')
  fakeDebugger.emit('message', {}, 'Page.lifecycleEvent', { name: 'DOMContentLoaded', frameId: 'child-frame' }, '')
  // A same-process iframe starting to load mid-navigation must not reset the main document's state.
  fakeDebugger.emit('message', {}, 'Page.frameStartedLoading', { frameId: 'child-frame' }, '')
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.ok(contextIds.filter((id) => id === 44).length === 0, 'no retry ran before the main document was ready')
  // Electron delivers top-level messages with an empty-string session id.
  fakeDebugger.emit('message', {}, 'Page.lifecycleEvent', { name: 'DOMContentLoaded', frameId: 'main-frame' }, '')
  const result = await pending
  assert.equal((result as { ok?: boolean }).ok, true)
  assert.equal(contextIds.at(-1), 44, 'the successful call ran in the real new document, not the transient one')
  assert.ok(staleForTransient >= 1)
})

test('a same-process iframe starting to load does not clear main-document readiness, even while the main frame id is being re-resolved', async () => {
  const { fakeDebugger, session } = makeSession()
  await session.performLocatorAction({ kind: 'css', value: '#submit' }, 'click')
  fakeDebugger.emit('message', {}, 'Page.lifecycleEvent', { name: 'load', frameId: 'main-frame' }, '')
  // Mid-navigation the current main frame id is null and only the remembered
  // one is known; an iframe's frameStartedLoading arriving then must still be
  // recognised as foreign.
  const transport = (session as unknown as { transport: { invalidateMainFrameId: () => void } }).transport
  transport.invalidateMainFrameId()
  const worldsBefore = fakeDebugger.commands.filter((command) => command.method === 'Page.createIsolatedWorld').length
  fakeDebugger.emit('message', {}, 'Page.frameStartedLoading', { frameId: 'child-frame' }, '')
  assert.equal((session as unknown as { transport: { hasLifecycleState: (s: string) => boolean } }).transport.hasLifecycleState('load'), true, 'readiness survived the iframe load')
  await session.performLocatorAction({ kind: 'css', value: '#submit' }, 'click')
  assert.equal(fakeDebugger.commands.filter((command) => command.method === 'Page.createIsolatedWorld').length, worldsBefore, 'the isolated world survived the iframe load')
  // The main frame itself starting to load, by contrast, does reset readiness.
  fakeDebugger.emit('message', {}, 'Page.frameStartedLoading', { frameId: 'main-frame' }, '')
  assert.equal((session as unknown as { transport: { hasLifecycleState: (s: string) => boolean } }).transport.hasLifecycleState('load'), false)
})

test('BrowserPageSession check() clicks natively and re-reads state after the round trip', async () => {
  const { fakeDebugger, session } = makeSession()
  const base = { ok: true, nodeId: 'css:#cb', point: { x: 44, y: 55 }, box: { x: 10, y: 20, width: 68, height: 70 }, isRadio: false }
  let state = 'unchecked'
  // The fake answers every helper call with locatorActionResult; make the
  // state flip only after the native click has been dispatched, and only on
  // the second read (framework flushing asynchronously).
  let readsAfterClick = 0
  let clicked = false
  const original = fakeDebugger.sendCommand.bind(fakeDebugger)
  fakeDebugger.sendCommand = async (method, params = {}, sessionId) => {
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased') clicked = true
    if (method === 'Runtime.evaluate' && String(params.expression || '').includes('"checkedStateInfo"')) {
      if (clicked) {
        readsAfterClick += 1
        if (readsAfterClick >= 2) state = 'checked'
      }
      fakeDebugger.locatorActionResult = { ...base, state }
    } else {
      fakeDebugger.locatorActionResult = { ...base, state }
    }
    return original(method, params, sessionId)
  }
  const result = await session.performLocatorAction({ kind: 'css', value: '#cb' }, 'check') as Record<string, unknown>
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(clicked, true)
  assert.ok(readsAfterClick >= 2)
  assert.deepEqual(
    fakeDebugger.commands.filter((command) => command.method === 'Input.dispatchMouseEvent').map((command) => command.params.type),
    ['mouseMoved', 'mousePressed', 'mouseReleased'],
  )
})

test('BrowserPageSession check() is a no-op when already checked and refuses to uncheck a radio', async () => {
  const { fakeDebugger, session } = makeSession()
  fakeDebugger.locatorActionResult = { ok: true, state: 'checked', isRadio: false, nodeId: 'css:#cb', point: { x: 1, y: 1 }, box: { x: 0, y: 0, width: 2, height: 2 } }
  const already = await session.performLocatorAction({ kind: 'css', value: '#cb' }, 'check') as Record<string, unknown>
  assert.equal(already.ok, true)
  assert.equal(fakeDebugger.commands.filter((command) => command.method === 'Input.dispatchMouseEvent').length, 0)

  fakeDebugger.locatorActionResult = { ok: true, state: 'checked', isRadio: true, nodeId: 'css:#r', point: { x: 1, y: 1 }, box: { x: 0, y: 0, width: 2, height: 2 } }
  const radio = await session.performLocatorAction({ kind: 'css', value: '#r' }, 'uncheck') as Record<string, unknown>
  assert.equal(radio.ok, false)
  assert.match(String(radio.error), /Cannot uncheck radio button/)
})

test('BrowserPageSession check() reports a state that never flips, without a synthetic re-click', async () => {
  const { fakeDebugger, session } = makeSession()
  fakeDebugger.locatorActionResult = { ok: true, state: 'unchecked', isRadio: false, nodeId: 'css:#cb', point: { x: 1, y: 1 }, box: { x: 0, y: 0, width: 2, height: 2 } }
  const result = await session.performLocatorAction({ kind: 'css', value: '#cb' }, 'check') as Record<string, unknown>
  assert.equal(result.ok, false)
  assert.equal(result.error, 'element is not checked')
  assert.equal(fakeDebugger.commands.filter((command) => command.method === 'Input.dispatchMouseEvent').length, 3)
})

test('BrowserPageSession skips the native click when a forced prep already dispatched in-page', async () => {
  const { fakeDebugger, session } = makeSession()
  fakeDebugger.locatorActionResult = { ok: true, dispatched: true, nodeId: 'css:#covered', point: { x: 5, y: 5 }, box: { x: 0, y: 0, width: 10, height: 10 } }
  const result = await session.performLocatorAction({ kind: 'css', value: '#covered' }, 'click', { force: true }) as Record<string, unknown>
  assert.equal(result.ok, true)
  assert.equal(fakeDebugger.commands.filter((command) => command.method === 'Input.dispatchMouseEvent').length, 0)
})

test('BrowserPageSession commits deferred offscreen focus before typing without a native pointer click', async () => {
  const { fakeDebugger, session } = makeSession()
  fakeDebugger.locatorActionResult = { ok: true, deferredInput: 'focus', preparedRef: 'e1', nodeId: 'css:#field', point: { x: 20, y: 1200 }, box: { x: 0, y: 1190, width: 40, height: 20 } }
  const result = await session.performLocatorAction({ kind: 'css', value: '#field' }, 'fill', { value: 'updated' }) as Record<string, unknown>
  assert.equal(result.ok, true)
  assert.equal(fakeDebugger.commands.filter(command => command.method === 'Input.dispatchMouseEvent').length, 0)
  const focus = fakeDebugger.commands.findIndex(command => String(command.params.expression).includes('focusPrepared'))
  const insert = fakeDebugger.commands.findIndex(command => command.method === 'Input.insertText')
  assert.ok(focus >= 0 && insert > focus)
})

test('BrowserPageSession rescales CDP mouse coordinates under a scaled viewport override', async () => {
  const { fakeDebugger, session } = makeSession()
  await session.applyViewportEmulation({
    width: 1024,
    height: 640,
    deviceScaleFactor: 0,
    mobile: false,
    scale: 0.5,
    screenWidth: 1024,
    screenHeight: 640,
  }, 0.5)
  assert.equal(session.inputScale, 0.5)
  assert.equal(session.hasViewportEmulation(), true)

  await session.dispatchMouseClick({ x: 950, y: 590 })
  assert.deepEqual(
    fakeDebugger.commands
      .filter((command) => command.method === 'Input.dispatchMouseEvent')
      .map((command) => ({ x: command.params.x, y: command.params.y })),
    [{ x: 475, y: 295 }, { x: 475, y: 295 }, { x: 475, y: 295 }],
  )
  await session.dispatchWheel({ x: 300, y: 200, deltaX: 0, deltaY: 100 })
  const wheel = fakeDebugger.commands.findLast((command) => command.params.type === 'mouseWheel')
  assert.deepEqual({ x: wheel?.params.x, y: wheel?.params.y, deltaY: wheel?.params.deltaY }, { x: 150, y: 100, deltaY: 100 })

  await session.clearViewportEmulation()
  assert.equal(session.inputScale, 1)
  await session.dispatchMouseClick({ x: 950, y: 590 })
  const last = fakeDebugger.commands.findLast((command) => command.method === 'Input.dispatchMouseEvent')
  assert.deepEqual({ x: last?.params.x, y: last?.params.y }, { x: 950, y: 590 })
})

test('BrowserPageSession restores the owned viewport override after a temporary one', async () => {
  const { fakeDebugger, session } = makeSession()
  const owned = { width: 1024, height: 640, deviceScaleFactor: 0, mobile: false, scale: 0.6 }
  await session.applyViewportEmulation(owned, 0.6)
  const temporary = { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }
  const result = await session.withTemporaryViewportOverride(temporary, async () => 'shot')
  assert.equal(result, 'shot')
  const metrics = fakeDebugger.commands
    .filter((command) => command.method.includes('DeviceMetricsOverride'))
    .map((command) => [command.method, command.params])
  // Every override keeps the native view at its real size (dontSetVisibleSize),
  // including the temporary screenshot one and the restore of the owned one.
  const keepView = { dontSetVisibleSize: true }
  assert.deepEqual(metrics, [
    ['Emulation.setDeviceMetricsOverride', { ...keepView, ...owned }],
    ['Emulation.setDeviceMetricsOverride', { ...keepView, ...temporary }],
    ['Emulation.setDeviceMetricsOverride', { ...keepView, ...owned }],
  ])
  assert.equal(session.inputScale, 0.6)

  // With no owned override the temporary one is simply cleared.
  await session.clearViewportEmulation()
  await session.withTemporaryViewportOverride(temporary, async () => undefined)
  assert.equal(fakeDebugger.commands.at(-1)?.method, 'Emulation.clearDeviceMetricsOverride')
})

// Route `document.readyState` reads to a scripted value; every other command
// keeps the fake's behavior. Models a session that attached after the page
// finished loading (borrowed tab), where no lifecycle event was ever recorded.
function scriptReadyState(fakeDebugger: FakeDebugger, readyState: () => string) {
  const original = fakeDebugger.sendCommand.bind(fakeDebugger)
  fakeDebugger.sendCommand = async (method, params = {}, sessionId) => {
    if (method === 'Runtime.evaluate' && String(params.expression ?? '').includes('document.readyState')) {
      fakeDebugger.commands.push({ method, params, sessionId })
      return { result: { value: readyState() } }
    }
    return original(method, params, sessionId)
  }
}

test('BrowserPageSession waitForLoadState resolves from document.readyState when no lifecycle event was recorded', async () => {
  const { fakeDebugger, session } = makeSession()
  scriptReadyState(fakeDebugger, () => 'interactive')

  // No Page.lifecycleEvent ever arrives (late attach); readyState alone must satisfy DCL...
  const startedAt = Date.now()
  await session.waitForLoadState('domcontentloaded', 1_000, 20)
  assert.ok(Date.now() - startedAt < 500, 'DCL wait should return on the first readyState poll')

  // ...but not `load` while the document is still interactive.
  await assert.rejects(() => session.waitForLoadState('load', 120, 20), /waitForLoadState timed out after 120ms/)
})

test('BrowserPageSession waitForLoadState fails fast when the page is closed mid-wait', async () => {
  const fakeDebugger = new FakeDebugger()
  let destroyed = false
  const wc = {
    id: 124,
    debugger: fakeDebugger,
    getURL: () => 'https://example.test/path',
    getZoomFactor: () => 1,
    isDestroyed: () => destroyed,
    once: () => undefined,
  } as unknown as WebContents
  const session = new BrowserPageSession(wc)
  scriptReadyState(fakeDebugger, () => 'loading')

  const startedAt = Date.now()
  const pending = session.waitForLoadState('load', 10_000, 20)
  setTimeout(() => {
    destroyed = true
    fakeDebugger.attached = false
    fakeDebugger.emit('detach', {}, 'target closed')
  }, 50)

  await assert.rejects(pending, /the page was closed before it reached 'load'/)
  assert.ok(Date.now() - startedAt < 1_000, 'a closed page must not wait out the 10s timeout')
})

test('tab.playwright.waitForLoadState honors the object call shape and clamps to the cell budget', async () => {
  const { fakeDebugger } = makeSession()
  let readyState = 'complete'
  scriptReadyState(fakeDebugger, () => readyState)
  const wc = {
    id: 790,
    debugger: fakeDebugger,
    getURL: () => 'https://example.test/spa',
    getZoomFactor: () => 1,
    isDestroyed: () => false,
    once: () => undefined,
  } as unknown as WebContents
  let remainingMs = 8_000
  const playwright = createPlaywrightFacade({
    wc,
    getVisibleDom: async () => ({}),
    cellGuard: { remainingMs: () => remainingMs },
  }) as { waitForLoadState: (...args: unknown[]) => Promise<void>; waitForURL: (...args: unknown[]) => Promise<void> }

  // The shape 91% of model cells use: an object first. Page already past DCL → immediate.
  const startedAt = Date.now()
  await playwright.waitForLoadState({ state: 'domcontentloaded', timeout: 7_000 })
  assert.ok(Date.now() - startedAt < 500, 'object-form wait must return at once on a loaded document')

  // A still-loading document with a long requested wait inside a nearly spent
  // cell: the wait ends before the cell does and says so.
  readyState = 'loading'
  remainingMs = 400
  const clampedAt = Date.now()
  await assert.rejects(
    () => playwright.waitForLoadState('load', { timeout: 25_000 }),
    /waitForLoadState \(clamped to the cell's remaining budget; asked for 25000ms\) timed out after 150ms/,
  )
  assert.ok(Date.now() - clampedAt < 1_000, 'clamped wait must not run past the cell budget')

  // waitForURL accepts { url, timeout } and matches the current URL immediately.
  await playwright.waitForURL({ url: /\/spa$/, timeout: 5_000 })
  await assert.rejects(() => playwright.waitForURL(undefined), /requires a URL pattern/)
})

test('recording history publishes begin/end revisions and preserves old geometry during a delayed viewport mutation', async () => {
  const { fakeDebugger: debuggerInstance, session: page } = makeSession()
  await page.applyViewportEmulation({ width: 1024, height: 640, deviceScaleFactor: 0, mobile: false, scale: 0.5 })
  const old = page.recordingGeometry
  let release!: () => void
  const original = debuggerInstance.sendCommand.bind(debuggerInstance)
  debuggerInstance.sendCommand = async (method, params, session) => {
    if (method === 'Emulation.setDeviceMetricsOverride') await new Promise<void>(resolve => { release = resolve })
    return original(method, params, session)
  }
  const seen: boolean[] = []
  const unsubscribe = page.recordingGeometryHistory.subscribe(() => { seen.push(page.recordingGeometry.updating) })
  const pending = page.applyViewportEmulation({ width: 768, height: 640, deviceScaleFactor: 0, mobile: false, scale: 1 })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(seen, [true])
  release()
  await pending
  assert.deepEqual(seen, [true, false])
  const history = page.recordingGeometryHistory.snapshot()
  assert.deepEqual(history.find(entry => entry.revision === old.revision)?.viewport, { width: 1024, height: 640 })
  assert.deepEqual(history.at(-1)?.viewport, { width: 768, height: 640 })
  unsubscribe()
})
