import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

// Source contracts only: AppKit behavior is covered by RadiusNativeAgentTabOwnershipTests.
const root = resolve(import.meta.dirname, '../../native/macos-native-browser-shell/src/swift/Sources/RadiusNativeTabs')
const favicon = readFileSync(resolve(root, 'RadiusNativeTabFaviconView.swift'), 'utf8')
const controller = readFileSync(resolve(root, 'RadiusNativeBrowserShellController.swift'), 'utf8')
const stack = favicon.slice(favicon.indexOf('final class RadiusNativeSplitFaviconStackView'),
  favicon.indexOf('final class RadiusNativeChatActivityView'))

test('the visible split stack owns a badge using whole-row ownership, not just the front pane', () => {
  assert.ok(stack.includes('private let agentBadge = RadiusNativeAgentTabBadgeView(frame: .zero)'),
    'The visible stack must carry the badge; iconView is hidden in stacked mode')
  assert.ok(stack.includes('addSubview(agentBadge)'))
  const start = controller.indexOf('private func updateFaviconStack()')
  const update = controller.slice(start, controller.indexOf('private func updateClosePresentation()', start))
  assert.ok(update.includes('agentOwnership: item.agentOwnership'),
    'Ownership of a non-front or non-displayed pane must still mark the split')
})

test('ownership-only changes and release update the stack before the unchanged-image fast path', () => {
  const guard = stack.indexOf('guard imagesChanged || self.dark != dark else { return }')
  const update = stack.indexOf('agentBadge.ownership = agentOwnership')
  assert.ok(update >= 0 && update < guard,
    'Claim, borrow, and release must update even when favicons, focus, and theme are unchanged')
  assert.ok(stack.includes('agentBadge.updateAppearance(dark: dark)'))
  assert.ok(stack.includes('RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000'))
  assert.ok(stack.includes('override func hitTest(_ point: NSPoint) -> NSView? { nil }'))
})

test('single favicons and split stacks reuse the same noninteractive badge and clear its tooltip', () => {
  const badge = favicon.slice(favicon.indexOf('final class RadiusNativeAgentTabBadgeView'),
    favicon.indexOf('final class RadiusNativeTabFaviconView'))
  assert.ok(badge.includes('isHidden = ownership == nil'))
  assert.ok(badge.includes('toolTip = ownership?.label'))
  assert.ok(badge.includes('setAccessibilityElement(false)'))
  assert.ok(badge.includes('override func hitTest(_ point: NSPoint) -> NSView? { nil }'))
  assert.equal(favicon.match(/private let agentBadge = RadiusNativeAgentTabBadgeView\(frame: \.zero\)/g)?.length, 2)
  assert.ok(stack.includes('y: bounds.minY, width: 12, height: 12'),
    'The unflipped stack keeps the badge inside its lower trailing bounds')
})

test('normal, pinned, and projected drag copies retain reactive ownership and share stack rendering', () => {
  const layout = readFileSync(resolve(root, 'RadiusTabLayout.swift'), 'utf8')
  assert.ok(layout.includes('agentOwnership: .combined(ids.map { tabsById[$0]?.agentOwnership })'))
  assert.ok(layout.includes('agentOwnership: .combined(descriptor.tabIds.map { tabsById[$0]?.agentOwnership })'))
  assert.ok(layout.includes('&& agentOwnership == other.agentOwnership'))
  assert.ok(controller.includes('didSet { if !item.hasSameContent(as: oldValue) { invalidatePresentation() } }'))
  const drag = readFileSync(resolve(root, 'RadiusTabDragPresentation.swift'), 'utf8')
  assert.ok(drag.includes('agentOwnership: source.agentOwnership'))
  const projection = readFileSync(resolve(root, 'RadiusTabGroupPreview.swift'), 'utf8')
  assert.ok(projection.includes('agentOwnership: ghostRow.map { $0.agentOwnership } ?? presentation.ghostItem.agentOwnership'))
  assert.ok(controller.includes('splitFaviconPresentation(for: projection.ghostItem, state: projection.state)'))
  assert.ok(controller.includes('ghost.applyPresentation(item: item, tab: stack.frontTab ?? tab'))
})
