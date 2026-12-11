import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserWindowModel } from '@inspector/browser-runtime'
import { nativeProductGroups } from '../../src/shared/tabs/native-product-groups'
import { projectAppKitWindow, projectNativeSections } from '../../src/shared/browser-runtime/appkit-projection'
import { sanitizeNativeBrowserShellState } from '../../src/shared/native-shell/sanitize'
import type { NativeBrowserShellState } from '../../src/shared/native-shell/contracts'

const presentation = { shellId: 'native-groups', profileName: 'Test', accentColor: '#4285f4', dark: false, privateWindow: false }
const model = (): BrowserWindowModel => ({ revision: 7, layoutRevision: 2, ids: [1, 2], activeTabId: 1,
  states: [{ id: 1 }, { id: 2, groupId: 9 }],
  groups: [{ id: 8, index: 0, title: 'Native project', collapsed: false, metadataJson: JSON.stringify({
    radius: { group: { id: 'project', name: 'Stale metadata title', pinned: true, kind: 'project-chat',
      projectId: 'project:%2Fwork', workspaceKind: 'project', managed: true, savedGroupId: 'saved', createdAt: 123,
      emptyGroupOrderIndex: 200 } },
  }) }, { id: 9, index: 1, title: 'Native group', collapsed: true }],
  layout: { slots: [{ id: 'one', root: { kind: 'leaf', id: 'one', tabId: 1 } },
    { id: 'two', root: { kind: 'leaf', id: 'two', tabId: 2 } }], activeSlotId: 'one', focusedCellId: 'one' },
})

test('main and AppKit share native group annotations, identities and leaf positions before React', () => {
  const native = model(), before = structuredClone(native), groups = nativeProductGroups(native)
  const state = projectAppKitWindow(native, presentation, 1)
  assert.equal(groups[0].name, 'Native project')
  assert.equal(groups[0].savedGroupId, 'saved')
  assert.equal(groups[0].createdAt, 123)
  assert.deepEqual(groups.map(group => group.tabIds), [[], [2]])
  assert.deepEqual(state.tabGroups.map(({ id, nativeOrderIndex, kind, projectId, workspaceKind, pinned, managed }) =>
    ({ id, nativeOrderIndex, kind, projectId, workspaceKind, pinned, managed })), [
    { id: 'project', nativeOrderIndex: 0, kind: 'project-chat', projectId: 'project:%2Fwork', workspaceKind: 'project', pinned: true, managed: true },
    { id: 'native-9', nativeOrderIndex: 1, kind: undefined, projectId: undefined, workspaceKind: undefined, pinned: false, managed: false },
  ])
  assert.equal(sanitizeNativeBrowserShellState(state).tabGroups[0].nativeOrderIndex, 0)
  assert.deepEqual(native, before)
})

test('stale UI metadata cannot override durable groups; only same-title transient naming projects', () => {
  const native = model(), initial = projectAppKitWindow(native, presentation, 1)
  const stale = { ...initial, tabGroups: initial.tabGroups.map(group => ({ ...group, name: 'stale', pinned: false,
    managed: false, projectId: '/wrong', kind: 'agent', nativeOrderIndex: 99, emptyGroupOrderIndex: 99,
    nameLoading: true, nameGeneration: 4 })) }
  const state = projectAppKitWindow(native, presentation, 2, stale)
  assert.deepEqual(state.tabGroups, initial.tabGroups)
  stale.tabGroups[0].name = 'Native project'
  const transient = projectAppKitWindow(native, presentation, 3, stale).tabGroups[0]
  assert.equal(transient.nameLoading, true); assert.equal(transient.nameGeneration, 4)
  assert.equal(transient.nativeOrderIndex, 0); assert.equal(transient.emptyGroupOrderIndex, undefined)
})

test('malformed optional annotations cannot remove or rename the native identity', () => {
  for (const metadataJson of ['{', 'null', '[]', '{"radius":{"group":{"id":"","createdAt":"bad"}}}']) {
    const native = model(); native.groups[0].metadataJson = metadataJson
    const group = nativeProductGroups(native)[0]
    assert.equal(group.id, 'native-8'); assert.equal(group.name, 'Native project'); assert.equal(group.nativeOrderIndex, 0)
  }
  const native = model(); native.groups[0].metadataJson = '{'
  assert.throws(() => nativeProductGroups(native, { rejectMalformedMetadata: true }), SyntaxError,
    'main policy must reject unreadable metadata instead of clearing protection')
})

test('projection preserves first-match semantics for duplicate supplemental entries and section extras', () => {
  const native: BrowserWindowModel = {
    revision: 1,
    layoutRevision: 1,
    ids: [1, 2],
    activeTabId: 1,
    states: [
      { id: 1, url: 'https://one.test', groupId: 9, metadata: { radius: { tabExtras: { projectPath: '/first-project', projectLabel: 'First' } } } },
      { id: 2, url: 'https://two.test', groupId: 9, metadata: { radius: { tabExtras: { projectPath: '/second-project', projectLabel: 'Second' } } } },
    ],
    groups: [
      {
        id: 9,
        index: 0,
        title: 'Group',
        collapsed: false,
        metadataJson: JSON.stringify({ radius: { group: { id: 'proj-group', kind: 'project-chat', projectId: 'project:%2Ffirst-project' } } }),
      },
    ],
    layout: {
      slots: [
        {
          id: 'split-slot',
          root: {
            kind: 'split',
            id: 'split-root',
            axis: 'horizontal',
            children: [
              { kind: 'leaf', id: 'cell-1', tabId: 1 },
              { kind: 'leaf', id: 'cell-2', tabId: 2 },
            ],
          },
        },
      ],
      activeSlotId: 'split-slot',
      focusedCellId: 'cell-1',
    },
  }

  const base = projectAppKitWindow(native, presentation, 1)
  const firstTabExtra = { ...base.tabs[0], faviconStatus: 'ready' as const }
  const secondTabExtra = { ...base.tabs[0], faviconStatus: 'error' as const }
  const firstToolbar = { ...base.splitPaneToolbars[0], bookmarkActionBookmarked: true }
  const secondToolbar = { ...base.splitPaneToolbars[0], bookmarkActionBookmarked: false }
  const nativeAliasFirst = { ...base.tabGroups[0], id: 'native-9', name: 'Group', nameLoading: true, nameGeneration: 11 }
  const productIdSecond = { ...base.tabGroups[0], id: 'proj-group', name: 'Group', nameLoading: false, nameGeneration: 22 }
  const firstSection = { ...base.tabSections[0], collapsed: true }
  const secondSection = { ...base.tabSections[0], collapsed: false }

  const supplemental: NativeBrowserShellState = {
    ...base,
    tabs: [firstTabExtra, secondTabExtra],
    splitPaneToolbars: [firstToolbar, secondToolbar],
    tabGroups: [nativeAliasFirst, productIdSecond],
    tabSections: [firstSection, secondSection],
  }

  const projected = projectAppKitWindow(native, presentation, 2, supplemental)
  assert.equal(projected.tabs[0].faviconStatus, 'ready')
  assert.equal(projected.splitPaneToolbars[0].bookmarkActionBookmarked, true)
  assert.equal(projected.tabGroups[0].nameLoading, true)
  assert.equal(projected.tabGroups[0].nameGeneration, 11)
  assert.equal(projected.tabSections[0].collapsed, true)
  assert.equal(projected.tabSections[0].rootPath, '/first-project')

  // Reverse native/product alias order: whichever appears first in supplemental.tabGroups wins.
  const reversedGroups = projectAppKitWindow(native, presentation, 3, {
    ...supplemental,
    tabGroups: [productIdSecond, nativeAliasFirst],
  })
  assert.equal(reversedGroups.tabGroups[0].nameLoading, false)
  assert.equal(reversedGroups.tabGroups[0].nameGeneration, 22)
})

test('projects large windows with many tabs, groups, and split panes accurately', () => {
  const groupCount = 250
  const tabsPerGroup = 4
  const totalTabs = groupCount * tabsPerGroup
  const ids = Array.from({ length: totalTabs }, (_, index) => index + 1)
  const states = ids.map((id) => {
    const groupNumber = Math.floor((id - 1) / tabsPerGroup) + 1
    return {
      id,
      url: `https://example.test/${id}`,
      groupId: groupNumber,
      metadata: { radius: { tabExtras: { projectPath: `/repo-${groupNumber}`, projectLabel: `Repo ${groupNumber}` } } },
    }
  })
  const groups = Array.from({ length: groupCount }, (_, index) => {
    const groupNumber = index + 1
    return {
      id: groupNumber,
      index,
      title: `Group ${groupNumber}`,
      collapsed: false,
      metadataJson: JSON.stringify({
        radius: {
          group: {
            id: `group-${groupNumber}`,
            kind: 'project-chat',
            projectId: `project:%2Frepo-${groupNumber}`,
          },
        },
      }),
    }
  })
  const splitLeaves = ids.slice(0, 100).map((tabId) => ({ kind: 'leaf' as const, id: `cell-${tabId}`, tabId }))
  const largeModel: BrowserWindowModel = {
    revision: 1,
    layoutRevision: 1,
    ids,
    activeTabId: 1,
    states,
    groups,
    layout: {
      slots: [{ id: 'split', root: { kind: 'split', id: 'split-root', axis: 'horizontal', children: splitLeaves } }],
      activeSlotId: 'split',
      focusedCellId: 'cell-1',
    },
  }

  const base = projectAppKitWindow(largeModel, presentation, 1)
  const supplemental: NativeBrowserShellState = {
    ...base,
    tabs: [...base.tabs].reverse(),
    splitPaneToolbars: [...base.splitPaneToolbars].reverse(),
    tabGroups: [...base.tabGroups].reverse(),
    tabSections: [...base.tabSections].reverse(),
  }

  const projected = projectAppKitWindow(largeModel, presentation, 2, supplemental)
  assert.equal(projected.tabs.length, totalTabs)
  assert.equal(projected.tabGroups.length, groupCount)
  assert.equal(projected.splitPaneToolbars.length, 100)
  assert.equal(projected.tabSections.length, groupCount)
  assert.equal(projectNativeSections(largeModel, supplemental).length, groupCount)
})

test('split pane toolbar lookup avoids delimiter collisions and handles falsy tab ids', () => {
  const native: BrowserWindowModel = {
    revision: 1,
    layoutRevision: 1,
    ids: [0, 1, 12],
    activeTabId: 0,
    states: [
      { id: 0, url: 'https://zero.test', title: 'Zero Tab' },
      { id: 1, url: 'https://one.test', title: 'One Tab' },
      { id: 12, url: 'https://twelve.test', title: 'Twelve Tab' },
    ],
    groups: [],
    layout: {
      slots: [
        {
          id: 'split-slot',
          root: {
            kind: 'split',
            id: 'split-root',
            axis: 'horizontal',
            children: [
              { kind: 'leaf', id: '2:3', tabId: 1 },
              { kind: 'leaf', id: '3', tabId: 12 },
            ],
          },
        },
      ],
      activeSlotId: 'split-slot',
      focusedCellId: '2:3',
    },
  }

  const base = projectAppKitWindow(native, presentation, 1)
  const supplemental: NativeBrowserShellState = {
    ...base,
    tabs: [
      { ...base.tabs[0], faviconStatus: 'loading' },
      ...base.tabs.slice(1),
    ],
    splitPaneToolbars: [
      { ...base.splitPaneToolbars[0], tabId: 1, cellId: '2:3', trailingDiffActionVisible: true },
      { ...base.splitPaneToolbars[1], tabId: 12, cellId: '3', trailingDiffActionVisible: false },
    ],
  }

  const projected = projectAppKitWindow(native, presentation, 2, supplemental)
  assert.equal(projected.tabs[0].tabId, 0)
  assert.equal(projected.tabs[0].faviconStatus, 'loading')
  assert.equal(projected.splitPaneToolbars[0].trailingDiffActionVisible, true)
  assert.equal(projected.splitPaneToolbars[1].trailingDiffActionVisible, false)
})
