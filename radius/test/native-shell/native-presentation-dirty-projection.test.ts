import assert from 'node:assert/strict'
import test from 'node:test'
import { MainAppKitAdapter } from '../../src/main/browser-runtime/main-appkit-adapter'
import { BrowserWindowSession } from '../../src/main/browser-runtime/window-session'
import type { BrowserWindowCommand, BrowserWindowModel } from '../../src/shared/browser-runtime/window-session'
import type { WindowPresentation } from '../../src/shared/browser-runtime/appkit-projection'
import type { NativeBrowserShellState } from '../../src/shared/native-shell/contracts'

// Exercise the real session -> adapter -> port boundary, not a test-only dirty
// classifier. Native revisions deliberately stay constant in metadata cases.
function fixture(t: test.TestContext) {
  let model: BrowserWindowModel = {
    revision: 7, layoutRevision: 11, ids: [1, 2], activeTabId: 1,
    states: [{ id: 1, title: 'One', url: 'https://one.test/', loading: true },
      { id: 2, title: 'Two', url: 'https://two.test/' }], groups: [],
    layout: { activeSlotId: 'one', focusedCellId: 'cell-1', slots: [
      { id: 'one', root: { kind: 'leaf', id: 'cell-1', tabId: 1 } },
      { id: 'two', root: { kind: 'leaf', id: 'cell-2', tabId: 2 } },
    ] },
  }
  let changed = () => {}
  let accepts = true
  const presentation: WindowPresentation = {
    shellId: 'dirty-audit', profileName: 'Test', accentColor: '#4285f4', dark: false, privateWindow: false,
  }
  const states: NativeBrowserShellState[] = []
  const commands: BrowserWindowCommand[] = []
  const session = new BrowserWindowSession({ read: () => model,
    observe: listener => { changed = listener; return () => {} },
    execute: async command => { commands.push(command); return {} },
  })
  session.start()
  const adapter = new MainAppKitAdapter(session, {
    show: state => { states.push(state); return true },
    update: state => { states.push(state); return accepts },
    hide: () => true, acknowledge: () => true, forward: () => {},
  }, () => presentation)
  adapter.start()
  t.after(() => { adapter.dispose(); session.dispose() })
  return { adapter, presentation, states, commands,
    get model() { return model }, get latest() { return states.at(-1)! },
    accept(value: boolean) { accepts = value },
    change(patch: Partial<BrowserWindowModel>) { model = { ...model, ...patch }; changed() },
  }
}

test('same-native-revision title/loading/navigation/audio metadata reaches AppKit immediately', t => {
  const f = fixture(t)
  const before = f.latest
  f.change({ states: [{ ...f.model.states[0], title: 'Fresh', loading: false, loadProgress: 1,
    canGoBack: true, canGoForward: true, audible: true, muted: true }, f.model.states[1]] })
  const next = f.latest
  assert.equal(next.nativeRevision, before.nativeRevision)
  assert.equal(next.nativeLayoutRevision, before.nativeLayoutRevision)
  assert.equal(next.tabs[0].title, 'Fresh')
  assert.equal(next.tabs[0].loading, false)
  assert.equal(next.tabs[0].canGoBack, true)
  assert.equal(next.tabs[0].canGoForward, true)
  assert.equal(next.tabs[0].audible, true)
  assert.equal(next.tabs[0].muted, true)
  assert.equal(next.addressBarPresentation.loadProgress, 1)
  assert.deepEqual(next.splitLayout, before.splitLayout)
  assert.deepEqual(f.commands, [], 'presentation must not mutate native selection or topology')
})

test('same-native-revision URL and title override invalidate presentation independently', t => {
  const f = fixture(t)
  f.change({ states: [{ ...f.model.states[0], url: 'about:blank', loading: false,
    metadata: { radius: { tab: { titleOverride: 'Saved title' } } } }, f.model.states[1]] })
  assert.equal(f.latest.tabs[0].url, 'about:blank')
  assert.equal(f.latest.tabs[0].title, 'Saved title')
  assert.equal(f.latest.addressBarPresentation.url, 'about:blank')
  f.change({ states: [{ ...f.model.states[0], metadata: {}, title: 'Restored page' }, f.model.states[1]] })
  assert.equal(f.latest.tabs[0].title, 'Restored page')
})

test('external appearance and favicon refreshes are not fenced by native revisions', t => {
  const f = fixture(t)
  const before = f.latest
  f.presentation.dark = true
  f.presentation.accentColor = '#112233'
  f.presentation.favicons = new Map([[1, 'data:image/png;base64,AQ==']])
  f.adapter.refresh()
  assert.equal(f.latest.nativeRevision, before.nativeRevision)
  assert.equal(f.latest.dark, true)
  assert.equal(f.latest.accentColor, '#112233')
  assert.deepEqual(f.latest.tabs[0].favicons, ['data:image/png;base64,AQ=='])
})

test('supplemental toolbar changes reach AppKit without replacing native identity', t => {
  const f = fixture(t)
  const before = f.latest
  assert.equal(f.adapter.present({ ...before, shellId: 'optional-renderer', revision: 100,
    activeTabId: 999, tabs: [],
    singlePaneLayout: { ...before.singlePaneLayout, bookmarksVisible: true,
      terminalActionVisible: true, terminalActionEnabled: true },
  }), true)
  assert.equal(f.latest.nativeRevision, before.nativeRevision)
  assert.equal(f.latest.activeTabId, 1)
  assert.deepEqual(f.latest.tabs.map(tab => tab.tabId), [1, 2])
  assert.equal(f.latest.singlePaneLayout.targetWebContentsId, 1)
  assert.equal(f.latest.singlePaneLayout.bookmarksVisible, true)
  assert.equal(f.latest.singlePaneLayout.terminalActionVisible, true)
  assert.deepEqual(f.commands, [])
})

test('native selection changes the hosted target even if structural revisions are unchanged', t => {
  const f = fixture(t)
  const before = f.latest
  f.change({ activeTabId: 2, layout: { ...f.model.layout, activeSlotId: 'two', focusedCellId: 'cell-2' } })
  assert.equal(f.latest.nativeLayoutRevision, before.nativeLayoutRevision)
  assert.equal(f.latest.activeTabId, 2)
  assert.equal(f.latest.singlePaneLayout.targetWebContentsId, 2)
  assert.equal(f.latest.addressBarPresentation.tabId, 2)
  assert.deepEqual(f.latest.tabs.map(tab => tab.active), [false, true])
  assert.deepEqual(f.commands, [])
})

test('metadata publication preserves geometry inputs and a non-stale handshake revision', t => {
  const f = fixture(t)
  const before = f.latest
  f.change({ states: [{ ...f.model.states[0], title: 'Metadata only' }, f.model.states[1]] })
  // A future semantic geometry key may reuse the revision; never require
  // metadata alone to trigger another native geometry cycle.
  assert(f.latest.singlePaneLayout.layoutRevision >= before.singlePaneLayout.layoutRevision)
  const oldInputs = { ...before.singlePaneLayout, layoutRevision: undefined }
  const nextInputs = { ...f.latest.singlePaneLayout, layoutRevision: undefined }
  assert.deepEqual(nextInputs, oldInputs)
})

test('a rejected publication is retried with fresh metadata at unchanged native revisions', t => {
  const f = fixture(t)
  f.accept(false)
  f.change({ states: [{ ...f.model.states[0], title: 'Retry me' }, f.model.states[1]] })
  const rejected = f.latest
  f.accept(true)
  f.adapter.refresh()
  assert(f.latest.revision > rejected.revision)
  assert.equal(f.latest.nativeRevision, rejected.nativeRevision)
  assert.equal(f.latest.tabs[0].title, 'Retry me')
})
