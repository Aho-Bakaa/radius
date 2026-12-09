import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserWindowModel } from '../../src/shared/browser-runtime/window-session'
import type { NativeBrowserShellState, NativeBrowserShellTabGroup } from '../../src/shared/native-shell/contracts'
import {
  projectAppKitWindow, projectNativeGroups, projectNativeSections, type WindowPresentation,
} from '../../src/shared/browser-runtime/appkit-projection'
import * as linear from './projection-index-reference'

const presentation: WindowPresentation = {
  shellId: 'projection-index', profileName: 'Test', accentColor: '#4285f4', dark: false, privateWindow: false,
}
const annotation = (group: Record<string, unknown>) => JSON.stringify({ radius: { group } })
const metadata = (sourceProjectPath = '/source', projectLabel = 'Feature') => ({ radius: {
  tab: { titleOverride: 'Saved name' },
  tabExtras: { projectPath: '/checkout', projectLabel, workspaceKind: 'worktree', sourceProjectPath },
} })

// Representative native group/worktree/title/icon fixtures from the existing
// main-appkit-adapter and native-product-groups tests, with a native split.
function fixture(): BrowserWindowModel {
  return {
    revision: 7, layoutRevision: 2, ids: [33, 11, 22], activeTabId: 22,
    states: [
      { id: 22, groupId: 7, title: 'Chat', url: 'radius://chat/', metadata: metadata() },
      { id: 11, groupId: 7, title: 'One', url: 'https://one.test/', loading: true, loadProgress: 0.4,
        metadata: metadata('/later'), favicons: ['data:image/png;base64,AA=='] },
      { id: 33, title: 'Terminal', url: 'radius://terminal/?scopeId=test', pinned: true },
    ],
    groups: [
      { id: 7, index: 1, title: 'Feature', color: 'blue', collapsed: false, metadataJson: annotation({
        id: 'workspace', kind: 'project-chat', projectId: 'project:%2Fcheckout', workspaceKind: 'worktree',
      }) },
      { id: 8, index: 0, title: 'Empty project', collapsed: true, metadataJson: annotation({
        id: 'project', kind: 'project-chat', projectId: 'project:%2Fempty', pinned: true, managed: true,
      }) },
    ],
    layout: { slots: [
      { id: 'terminal', root: { kind: 'leaf', id: 'terminal-cell', tabId: 33 } },
      { id: 'split-slot', root: { kind: 'split', id: 'split', axis: 'horizontal', sizes: [0.4, 0.6],
        children: [{ kind: 'leaf', id: 'one', tabId: 11 }, { kind: 'leaf', id: 'two', tabId: 22 }] } },
    ], activeSlotId: 'split-slot', focusedCellId: 'two' },
  }
}

function parity(model: BrowserWindowModel, supplemental: NativeBrowserShellState | null = null,
  chrome: WindowPresentation = presentation) {
  const before = structuredClone({ model, supplemental, chrome })
  const expected = linear.projectAppKitWindow(model, chrome, 19, supplemental)
  const actual = projectAppKitWindow(model, chrome, 19, supplemental)
  assert.deepStrictEqual(actual, expected)
  assert.deepStrictEqual(projectNativeGroups(model, supplemental, chrome.groupNameProgress),
    linear.projectNativeGroups(model, supplemental, chrome.groupNameProgress))
  assert.deepStrictEqual(projectNativeSections(model, supplemental), linear.projectNativeSections(model, supplemental))
  assert.deepStrictEqual({ model, supplemental, chrome }, before, 'projection must not mutate inputs')
  return actual
}

test('projection-index: representative native fixtures preserve complete output and split order', () => {
  const model = fixture()
  const state = parity(model)
  assert.deepEqual(state.tabs.map(tab => tab.tabId), [33, 11, 22])
  assert.deepEqual(state.splitPaneToolbars.map(toolbar => [toolbar.cellId, toolbar.tabId]), [['one', 11], ['two', 22]])
  assert.deepEqual(state.tabGroups.map(group => [group.id, group.tabIds]), [['project', []], ['workspace', [11, 22]]])
  assert.equal(state.tabSections[1].rootPath, '/source')
  assert.equal(state.tabs[1].title, 'Saved name')
  parity(model, state, { ...presentation, dark: true, pagePopup: true, favicons: new Map([[11, 'data:image/png;base64,AQ==']]) })
  model.layout.activeSlotId = 'terminal'
  parity(model, state)
  model.layout.activeSlotId = 'missing'
  model.activeTabId = null
  parity(model, state)
  parity({ ...model, ids: [], states: [], groups: [], layout: { slots: [], activeSlotId: null, focusedCellId: null } })
})

test('projection-index: first supplemental tab wins while last native state and native topology stay authoritative', () => {
  const model = fixture()
  model.states.push({ id: 11, groupId: 7, title: 'Native latest', url: 'https://latest.test/', muted: true })
  model.ids.push(11, 404)
  const stale = linear.projectAppKitWindow(model, presentation, 1)
  const tab = stale.tabs.find(tab => tab.tabId === 11)!
  stale.tabs = [
    { ...tab, title: 'Stale', active: true, pinned: true, loading: true, url: 'https://latest.test/',
      favicons: ['data:image/png;base64,AQ=='], faviconStatus: 'streaming' },
    { ...tab, favicons: ['data:image/png;base64,Ag=='], faviconStatus: 'done' },
    ...stale.tabs,
  ]
  stale.activeTabId = 33
  const state = parity(model, stale)
  assert.deepEqual(state.tabs.map(tab => tab.tabId), model.ids)
  assert.equal(state.tabs[1].title, 'Native latest')
  assert.equal(state.tabs[1].faviconStatus, 'streaming')
  assert.equal(state.tabs[1].pinned, false)
  assert.equal(state.tabs[1].loading, false)
  assert.equal(state.tabs[1].muted, true)
  assert.equal(state.tabs[1].active, false)
  assert.deepEqual(state.tabs[1], state.tabs[3])
  assert.equal(state.tabs[4].title, 'New Tab')
  assert.equal(state.activeTabId, 22)
})

test('projection-index: native and product aliases compete by first array position, not alias priority or matching title', () => {
  const model = fixture()
  const stale = linear.projectAppKitWindow(model, presentation, 1)
  const group = stale.tabGroups.find(group => group.id === 'workspace')!
  for (const aliases of [['workspace', 'native-7'], ['native-7', 'workspace']]) {
    stale.tabGroups = [
      { ...group, id: aliases[0], nameLoading: false, nameGeneration: 11 },
      { ...group, id: aliases[1], nameLoading: true, nameGeneration: 22 },
      { ...group, id: aliases[0], nameLoading: true, nameGeneration: 33 },
    ]
    let state = parity(model, stale)
    assert.equal(state.tabGroups[1].nameGeneration, 11)
    assert.equal(state.tabGroups[1].nameLoading, false)
    stale.tabGroups[0].name = 'Stale title'
    state = parity(model, stale)
    assert.equal(Object.hasOwn(state.tabGroups[1], 'nameGeneration'), false)
    state = parity(model, stale, { ...presentation, groupNameProgress: new Map([['workspace', { loading: true, generation: 44 }]]) })
    assert.equal(state.tabGroups[1].nameGeneration, 44)
  }
  model.groups[0].metadataJson = annotation({ id: 'native-8' })
  model.groups[1].metadataJson = annotation({ id: 'product' })
  stale.tabGroups = [
    { ...group, id: 'native-8', name: 'Feature', nameGeneration: 55 },
    { ...group, id: 'native-7', name: 'Feature', nameGeneration: 66 },
    { ...group, id: 'product', name: 'Empty project', nameGeneration: 77 },
  ]
  const groups = parity(model, stale).tabGroups
  assert.equal(groups.find(group => group.id === 'native-8')?.nameGeneration, 55)
  assert.equal(Object.hasOwn(groups.find(group => group.id === 'product')!, 'nameGeneration'), false)
})

test('projection-index: empty managed extras retain duplicates and order without replacing native aliases', () => {
  const model = fixture()
  const stale = linear.projectAppKitWindow(model, presentation, 1)
  const empty: NativeBrowserShellTabGroup = { ...stale.tabGroups[0], id: 'extra', tabIds: [], managed: true }
  stale.tabGroups = [empty, { ...empty, name: 'Second' }, { ...empty, id: 'workspace' },
    { ...empty, id: 'native-99' }, { ...empty, id: 'unmanaged', managed: false },
    { ...empty, id: 'foreign-members', tabIds: [999] }]
  const state = parity(model, stale)
  assert.deepEqual(state.tabGroups.map(group => group.id), ['project', 'workspace', 'extra', 'extra'])
  assert.equal(state.tabGroups[2], empty, 'supplemental empty-group identity remains unchanged')
})

test('projection-index: section extras preserve state order, duplicate membership, and first truthy project path', () => {
  const model = fixture()
  // Native membership comes from the last duplicate state, but metadata may
  // come from an earlier record with another groupId. Orphans never contribute.
  model.states = [
    { id: 999, groupId: 7, metadata: metadata('/orphan') },
    { id: 22, groupId: 8, metadata: { radius: { tabExtras: { projectLabel: 'No path' } } } },
    { id: 22, groupId: 8, metadata: metadata('/first') },
    { id: 11, groupId: 7, metadata: metadata('/later') },
    { id: 22, groupId: 7, metadata: metadata('/last') },
  ]
  let state = parity(model)
  assert.equal(state.tabSections[1].rootPath, '/first')
  assert.deepEqual(state.tabGroups[1].tabIds, [11, 22])
  model.states[2].metadata = { radius: { tabExtras: { projectPath: '   ', sourceProjectPath: '/ignored' } } }
  state = parity(model)
  assert.equal(state.tabSections[1].rootPath, '/checkout', 'truthy whitespace wins selection before project normalization')
  // Duplicate native group records/project IDs retain Object.fromEntries and
  // sidebar-map overwrite behavior; indexes must not deduplicate output groups.
  model.groups.push({ ...model.groups[0], title: 'Duplicate native group' })
  parity(model)
})

test('projection-index: null and undefined optional values retain first-match and property-presence semantics', () => {
  const model = fixture()
  model.states[0] = { ...model.states[0], title: 'Two', url: 'https://two.test/' }
  const stale = linear.projectAppKitWindow(model, presentation, 1)
  stale.tabGroups[1].nameLoading = undefined
  stale.tabGroups[1].nameGeneration = undefined
  stale.tabGroups.push({ ...stale.tabGroups[1], nameLoading: true, nameGeneration: 99 })
  // Exercise wire-like optional nulls as well as absent/undefined fields.
  stale.tabSections = [
    { ...stale.tabSections[1], collapsed: null as unknown as boolean },
    { ...stale.tabSections[1], collapsed: true },
  ]
  stale.addressBarPresentation.displayTitle = null
  model.states[0].metadata = null
  model.states[1].metadata = undefined
  const state = parity(model, stale)
  assert.equal(state.tabSections[1].collapsed, false)
  assert.equal(Object.hasOwn(state.tabGroups[1], 'nameLoading'), true)
  assert.equal(state.tabGroups[1].nameLoading, undefined)
  stale.tabSections[0].collapsed = undefined as unknown as boolean
  parity(model, stale)
  parity(model, stale, { ...presentation, groupNameProgress: new Map() })
})

test('projection-index: reused objects expose fresh metadata, aliases, flags and supplemental values at unchanged revisions', () => {
  const model = fixture()
  const stale = linear.projectAppKitWindow(model, presentation, 1)
  const progress = new Map([['workspace', { loading: true, generation: 1 }]])
  const icons = new Map([[11, 'data:image/png;base64,AQ==']])
  const chrome = { ...presentation, groupNameProgress: progress, favicons: icons }
  const before = parity(model, stale, chrome)
  const extras = model.states[0].metadata as ReturnType<typeof metadata>
  extras.radius.tab.titleOverride = 'Mutated title'
  extras.radius.tabExtras.sourceProjectPath = '/fresh-source'
  model.states[1].url = 'https://navigated.test/'
  model.states[1].loading = false
  model.states[1].audible = true
  model.states[1].canGoBack = true
  model.groups[0].title = 'Renamed'
  model.groups[0].collapsed = true
  model.groups[0].metadataJson = annotation({ id: 'renamed', kind: 'project-chat',
    projectId: 'project:%2Fcheckout', workspaceKind: 'worktree' })
  progress.set('renamed', { loading: false, generation: 2 })
  icons.set(11, 'data:image/png;base64,Ag==')
  stale.tabs.reverse()
  stale.tabGroups[1].id = 'renamed'
  stale.tabGroups[1].name = 'Renamed'
  stale.tabGroups[1].nameGeneration = 55
  stale.tabSections.push({ id: 'project:%2Ffresh-source', title: 'Foreign', rootPath: '/foreign', groupIds: ['foreign'], collapsed: true })
  const after = parity(model, stale, chrome)
  assert.equal(after.nativeRevision, before.nativeRevision)
  assert.equal(after.nativeLayoutRevision, before.nativeLayoutRevision)
  assert.equal(after.tabs[2].title, 'Mutated title')
  assert.equal(after.tabs[1].url, 'https://navigated.test/')
  assert.equal(after.tabs[1].audible, true)
  assert.equal(after.tabGroups[1].id, 'renamed')
  assert.equal(after.tabGroups[1].nameGeneration, 2)
  assert.equal(after.tabSections[1].rootPath, '/fresh-source')
  assert.equal(after.tabSections[1].collapsed, true)
  assert.notDeepEqual(after, before)
  progress.clear()
  assert.equal(parity(model, stale, chrome).tabGroups[1].nameGeneration, 55)
})

test('projection-index: supplemental numeric keys retain strict equality for NaN and signed zero', () => {
  const model = fixture()
  model.ids = [NaN, -0]
  model.states = [{ id: NaN, title: 'Native NaN' }, { id: 0, title: 'Native zero' }]
  model.groups = []
  const stale = linear.projectAppKitWindow(model, presentation, 1)
  stale.tabs = stale.tabs.map(tab => ({ ...tab, faviconStatus: 'done' }))
  const state = parity(model, stale)
  assert.equal(Object.hasOwn(state.tabs[0], 'faviconStatus'), false)
  assert.equal(state.tabs[1].faviconStatus, 'done')
})

test('projection-index: large generated inputs match the linear oracle without timing assumptions', () => {
  const model = fixture()
  const count = 1500
  model.ids = Array.from({ length: count }, (_, index) => index + 1)
  model.states = model.ids.map(id => ({ id, groupId: Math.floor((id - 1) / 10), title: `Tab ${id}`,
    url: `https://generated.test/${id}`, pinned: id % 11 === 0, loading: id % 3 === 0,
    metadata: { radius: { tabExtras: { projectPath: `/project-${Math.floor((id - 1) / 10)}`,
      projectLabel: `Label ${id}`, workspaceKind: 'worktree', sourceProjectPath: `/source-${id % 9}` } } },
  })).reverse()
  model.groups = Array.from({ length: count / 10 }, (_, id) => ({ id, index: id * 10,
    title: `Group ${id}`, collapsed: id % 2 === 0, metadataJson: annotation({
      id: `product-${id}`, kind: 'project-chat', projectId: `project:%2Fproject-${id}`, workspaceKind: 'worktree',
    }) }))
  const stale = linear.projectAppKitWindow(model, presentation, 1)
  stale.tabs.reverse()
  stale.tabs.unshift({ ...stale.tabs[0], faviconStatus: 'streaming' })
  stale.tabGroups = stale.tabGroups.flatMap((group, id) => [
    { ...group, id: id % 2 ? group.id : `native-${id}`, nameGeneration: id, nameLoading: true },
    { ...group, nameGeneration: id + 1000 },
  ]).reverse()
  const state = parity(model, stale)
  assert.equal(state.tabs.length, count)
  assert.equal(state.tabGroups.length, count / 10)
  assert.deepEqual(state.tabs.map(tab => tab.tabId), model.ids)
  const changedMetadata = model.states[0].metadata as { radius: { tabExtras: { sourceProjectPath: string } } }
  changedMetadata.radius.tabExtras.sourceProjectPath = '/changed'
  parity(model, stale)
})

test('projection-index: deterministic duplicate and cross-alias permutations retain linear parity', () => {
  let seed = 1729
  const pick = (count: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % count
  }
  const shuffle = <T>(values: T[]) => {
    for (let index = values.length - 1; index > 0; index--) {
      const other = pick(index + 1)
      ;[values[index], values[other]] = [values[other], values[index]]
    }
    return values
  }
  for (let trial = 0; trial < 40; trial++) {
    const model = fixture()
    model.ids = shuffle(Array.from({ length: 36 }, (_, index) => index % 30 + 1))
    model.states = shuffle(Array.from({ length: 50 }, (_, index) => ({
      id: index % 30 + 1, groupId: pick(6), title: `Native ${index}`,
      metadata: pick(3) ? { radius: { tabExtras: { projectPath: `/project-${pick(3)}`,
        workspaceKind: 'worktree', sourceProjectPath: `/source-${pick(4)}` } } } : undefined,
    })))
    model.groups = shuffle(Array.from({ length: 9 }, (_, index) => ({
      id: index % 6, index, title: `Group ${index % 3}`, collapsed: Boolean(pick(2)),
      metadataJson: annotation({ id: pick(2) ? `alias-${pick(4)}` : `native-${pick(6)}`,
        kind: 'project-chat', projectId: `project:%2Fproject-${pick(3)}`, workspaceKind: 'worktree',
      }),
    })))
    const stale = linear.projectAppKitWindow(model, presentation, 1)
    stale.tabs = shuffle(stale.tabs.flatMap(tab => [tab, { ...tab, faviconStatus: 'done' as const }]))
    stale.tabGroups = shuffle(stale.tabGroups.flatMap((group, index) => [
      { ...group, id: `native-${index % 6}`, nameGeneration: index },
      { ...group, nameGeneration: index + 100, name: pick(2) ? group.name : 'Stale' },
    ]))
    stale.tabSections = shuffle(stale.tabSections.flatMap(section => [section, { ...section, collapsed: true }]))
    parity(model, stale)
  }
})
