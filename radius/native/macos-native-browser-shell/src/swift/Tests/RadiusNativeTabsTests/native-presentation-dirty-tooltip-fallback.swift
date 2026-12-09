import AppKit
import XCTest
@testable import RadiusNativeTabs

/// Full discovery remains required until every semantic/hierarchy mutation has
/// an owning invalidation signal. These tests exercise the existing helper;
/// there is intentionally no test-only dirty classifier or revision key.
@MainActor
final class NativePresentationDirtyTooltipFallbackTests: XCTestCase {
  func testUnchangedRootsStillDiscoverUnclassifiedSemanticChanges() {
    let root = NSView()
    let action = NSButton()
    let explanation = NSView()
    action.setAccessibilityLabel("Reload")
    explanation.toolTip = "Initial explanation"
    root.addSubview(action)
    root.addSubview(explanation)
    let roots = [root]

    RadiusNativeSidebarTooltips.update(in: roots)
    XCTAssertEqual(RadiusNativeTooltip.content(for: action)?.title, "Reload")
    XCTAssertEqual(RadiusNativeTooltip.content(for: explanation)?.title, "Initial explanation")

    // Native controls can change these properties without a shell publication,
    // a hierarchy change, new view identities, or a different geometry frame.
    action.setAccessibilityLabel("Stop")
    explanation.toolTip = "Changed explanation"
    RadiusNativeSidebarTooltips.update(in: roots)
    XCTAssertEqual(RadiusNativeTooltip.content(for: action)?.title, "Stop")
    XCTAssertEqual(RadiusNativeTooltip.content(for: explanation)?.title, "Changed explanation")
  }

  func testUnchangedRootsDiscoverLateChildrenAndNewCustomButtonRoles() {
    let root = NSView()
    let container = NSView()
    let custom = NSView()
    custom.setAccessibilityRole(.group)
    custom.setAccessibilityLabel("Custom action")
    root.addSubview(container)
    container.addSubview(custom)
    let roots = [root]
    RadiusNativeSidebarTooltips.update(in: roots)
    XCTAssertNil(RadiusNativeTooltip.content(for: custom))

    let lateButton = NSButton()
    lateButton.setAccessibilityLabel("Late action")
    container.addSubview(lateButton)
    custom.setAccessibilityRole(.button)
    RadiusNativeSidebarTooltips.update(in: roots)
    XCTAssertEqual(RadiusNativeTooltip.content(for: custom)?.title, "Custom action")
    XCTAssertEqual(RadiusNativeTooltip.content(for: lateButton)?.title, "Late action")
  }

  func testTwoSynchronousScansCannotBeDeduplicatedAcrossRelevantMutation() {
    let root = NSButton()
    let child = NSButton()
    root.setAccessibilityLabel("Actions")
    child.setAccessibilityLabel("Child action")
    root.addSubview(child)
    let roots: [NSView] = [root, child]
    RadiusNativeSidebarTooltips.update(in: roots)
    XCTAssertEqual(RadiusNativeTooltip.content(for: child)?.title, "Child action")

    // No run-loop turn intervenes. The second scan is not redundant: a changed
    // ancestor now excludes its complete subtree, including explicit tooltips.
    root.setAccessibilityLabel(" New Tab \n")
    child.toolTip = "Explicit child action"
    RadiusNativeSidebarTooltips.update(in: roots)
    XCTAssertNil(RadiusNativeTooltip.content(for: root))
    XCTAssertNil(RadiusNativeTooltip.content(for: child))
    XCTAssertEqual(child.accessibilityLabel(), "Child action")
  }
}
