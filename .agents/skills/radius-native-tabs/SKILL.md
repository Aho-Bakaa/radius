---
name: radius-native-tabs
description: "Use when implementing, debugging, or reviewing Radius tab behavior in radius/src/renderer/features/tabs or the Electron fork tab APIs: creating tabs, creating tabs to the right, creating tabs in groups, tab ordering/reordering, pinning/unpinning, duplicating, restoring sessions, tab groups, native tab state, or reducing client-side tab complexity. Prefer native Electron fork APIs over Radius-side order/group/pin simulation."
---

# Radius Native Tabs

## Principle

Treat the Electron fork as the source of truth for tab chrome behavior. Radius should request the desired native operation, then mirror native state for React rendering. Avoid adding Radius-side fallbacks that simulate native tab order, group membership, pinned state, active/highlighted state, or restore behavior.

If a tab workflow cannot be expressed with the current fork API, extend the fork API instead of rebuilding the behavior in Radius.

## First Files To Read

- Radius runtime: `radius/src/renderer/features/tabs/runtime/tab-manager.ts`
- Radius orchestration: `radius/src/renderer/features/tabs/hooks/use-contentview-runtime.ts`
- Radius tab model helpers: `radius/src/renderer/features/tabs/groups/tab-groups.ts`
- Radius slot projection: `radius/src/renderer/features/tabs/lib/tab-slots.ts`
- Renderer API types: `radius/src/renderer/global.d.ts`

The Electron fork's source is not part of this repository. `global.d.ts` above is the
renderer-facing contract for its tab APIs.

## Which List Is The Authority

Three things look like "the tab list" and only one is the authority:

- The fork's tab strip, read with `window.webContents.getCurrentWindowSnapshot()`
  (`ids`, `membershipComplete`), is the truth about which tabs exist.
- The renderer's tab list (`TabManager`, the tabs source snapshot) is a mirror folded
  from fork snapshots. It can be stale.
- `NativeBrowserShellState` is the snapshot the renderer publishes to the AppKit
  sidebar. It is built from that same mirror, so comparing it with the renderer's
  tab list proves nothing.

When a decision depends on whether a tab still exists (for example treating a close
for an unknown tab as a no-op), ask the fork. Treat an unreadable snapshot or
`membershipComplete: false` as "unknown", not as "gone".

## Native APIs To Prefer

Use `window.webContents` / `getWebContentsNamespace()` and `TabManager` wrappers around these APIs:

- `createTab(options)` for atomic create with `active`, `placement`, `opener`, `group`, `pinned`, and initial observed state.
- `moveTabs(tabs, { placement })` for order changes.
- `duplicateTab(source, options)` for native duplication.
- `setTabPinned(tab, pinned, options)` for pinning, unpinning, and pin order.
- `groupTabs(tabs, options)` and `ungroupTabs(tabs)` for native group membership.
- `updateTabGroup(groupId, properties)` and `moveTabGroup(groupId, index)` for group metadata/order.
- `restoreWindowSession(session, options)` for restoring tab order, groups, pinned state, active tab, and navigation history.
- `getAll({ adopt: true })`, `fromId(id, { adopt: true })`, `getBrowserTabState`, and `onCurrentWindowChanged` for native snapshots and reconciliation.

Do not add optional compatibility paths for missing native APIs. Radius now requires the fork tab APIs; missing APIs should fail clearly.

## Creation Rules

Use these patterns unless the existing native API is insufficient:

```ts
// Ordinary new tab: do not pass group. It must not inherit any active/source group.
await createTab(undefined, true)

// New tab to the right: native placement only, no group inheritance.
await createTab(undefined, true, {
  placement: { after: sourceHandle },
})

// New tab in an existing group: create near the group, then add via native groupTabs.
const tabId = await createTab(undefined, true, {
  placement: { after: lastGroupHandle },
})
getWebContentsNamespace().groupTabs([tabId], {
  groupId: nativeGroupId,
  index: group.tabIds.length,
})

// Duplicate: let the fork clone browser state and preserve placement/group/pin natively.
const duplicated = manager.duplicate(source, {
  active: true,
  placement: 'after-source',
  group: 'same',
  pinned: 'same',
  muted: 'same',
})
```

Important guardrails:

- Do not pass `group: 'none'` for ordinary tab creation; omit `group` entirely.
- Do not infer group membership from active tab, opener tab, selected row, or clicked source unless the command is explicitly a grouped command.
- Do not create a tab at the end and then repair order in React state. Pass `placement` into `createTab` or call native `moveTabs`.
- Do not update `TabGroup.tabIds` without the corresponding `groupTabs`/`ungroupTabs` native operation succeeding.

## Group Rules

Group state must be native-first:

- Resolve a Radius group to `nativeGroupId` with existing helpers such as `resolveNativeTabGroupId`.
- If a persisted/model group lacks a native id, create or mirror the native group with `groupTabs(group.tabIds, { title, color, collapsed })` before adding new tabs to it.
- Add existing tabs to groups with `groupTabs([tabId], { groupId, index })`.
- Remove tabs from groups with `ungroupTabs([tabId])`.
- Rename, recolor, collapse, and move groups with `updateTabGroup` / `moveTabGroup`.
- Keep `TabGroup` models as projection/cache state for UI metadata and project-group annotations, not as an alternate implementation of browser grouping.

Pinned tabs and grouped tabs have browser-level constraints. Prefer `setTabPinned` options over manual array surgery. When pinning should ungroup, let the native API do it.

## Split Rules

- Treat a native split as one tab-collection node for moves and grouping. Never
  send only one split member through `MoveSelectedTabsTo`; expand it to the
  complete split collection first.
- Chromium `AddToNewSplit` inherits the active anchor's native group onto the
  new partner. Reconcile from the returned native snapshot before issuing any
  follow-up `groupTabs` call, and skip the JOIN when the partner already has
  the intended native group id.
- Distinguish multi-selected split panes from the singular active/focus owner.
  `highlighted` may be true for both panes; use snapshot `activeTabId`,
  `TabStripModel::active_index()`, and the layout `focusedCellId` for focus.
- Activate a pane through the native `activateTab` path. Only the active pane
  may update layout focus or run active-tab lifecycle side effects.
- Keep drag-resize presentation live in Radius on animation frames, then commit
  the final sizes once. Layout-only commits must preserve the active/focused
  pane and must not trigger browser-tab selection side effects.

## Ordering Rules

Native order is the canonical order:

- Prefer `createTab({ placement })` for insertion.
- Prefer `moveTabs` for drag/drop and reorder.
- After a native operation, call `manager.syncLocalOrderFromNative()` or `syncTabs()` as appropriate.
- `tabSlotsFromTabIds` should project the native tab id order into the UI; it should not be used to invent browser order.
- If UI state and native state disagree, investigate why the native operation did not express the command instead of adding a compensating client reorder.

## Refactor Direction

When touching tab code, look for client-side complexity that can move into the fork:

- multi-step create then reorder
- model-only group membership changes
- manual pin index calculations
- restore fallbacks that rebuild tabs one at a time
- local ordering repairs after native tab events
- duplicated logic across sidebar, horizontal tab bar, and context menu actions

Prefer adding one native primitive with clear semantics over spreading more ordering/group logic across React hooks.

## Sidebar Drag Presentation Rules

Keep committed order and membership native-first, but debug drag-preview size and
animation in the renderer. Do not move a presentation-only discrepancy into the
Electron tab model.

- Derive real rows and drag targets from one named geometry contract. Normal
  sidebar rows currently use asymmetric list insets (`normalLeftInset: 8`,
  `normalRightInset: 2`); grouped previews use `groupedLeftInset: 32` and
  `groupedRightInset: 8`. Never replace these with a symmetric `paddingX * 2`
  shortcut.
- Check every normal-preview path: initial lift from the source rect, pointer
  fallback rects, prepared normal slots, runtime pending-drop targets, and the
  return from grouped to normal. A matching initial frame does not prove later
  recomputed frames are correct.
- Share the favicon/title/trailing DOM structure between real rows and ordinary
  drag ghosts. A stale ghost copy can preserve the outer rect while shifting or
  shortening its contents.
- Keep the trailing close affordance absolutely positioned. Its visibility must
  not consume title width; use an explicit drag-preview visual state instead of
  overloading hover or group-membership state.
- Treat `contain: paint` as a visual-geometry decision: it clips descendant
  shadows at the ghost bounds and can make an equal-width ghost look narrower.
  Preserve layout/style containment separately when ink overflow must match the
  source tab.

Validate three distinct states: normal source versus normal ghost, normal ghost
after slot recomputation, and the first intentional grouped-shape frame.

## Validation

For Radius-only tab changes, run focused checks:

```bash
cd radius && pnpm exec eslint src/renderer/features/tabs --max-warnings=0
cd radius && pnpm exec tsc --noEmit --pretty false
```

Fork API changes are made in the Electron fork, which is not part of this
repository. If a tab workflow needs a native primitive that does not exist, open an
issue describing the semantic operation instead of simulating it in the renderer.

For split focus, resize, or grouping regressions, cover repeated pane activation,
every published resize revision, and stale one-leaf group JOINs. A crash in
`TabCollection::FindMovePositionRecursive` / `MoveTabsRecursive` means a
partial collection reached Chromium's recursive move path.
