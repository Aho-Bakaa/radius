import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class NativePresentationDirtyTooltipSetterTests: XCTestCase {
  private final class CountingView: NSView {
    var tooltipWrites = 0

    override var toolTip: String? {
      get { super.toolTip }
      set {
        tooltipWrites += 1
        super.toolTip = newValue
      }
    }
  }

  func testNilInstallSkipsSystemSetterButUpdatesAllCustomContent() {
    let view = CountingView()
    XCTAssertNil(view.toolTip)
    view.tooltipWrites = 0
    let originalAreas = view.trackingAreas.count
    defer { RadiusNativeTooltip.remove(from: view) }

    RadiusNativeTooltip.install(on: view, title: "Space", shortcut: "⌃2", above: true)
    let installedAreas = view.trackingAreas
    for _ in 0..<4 {
      RadiusNativeTooltip.install(on: view, title: "Space", shortcut: "⌃2", above: true)
    }
    XCTAssertEqual(view.tooltipWrites, 0)
    XCTAssertEqual(installedAreas.count, originalAreas + 1)

    RadiusNativeTooltip.install(on: view, title: "Renamed", shortcut: "⌃3", above: false)
    XCTAssertEqual(RadiusNativeTooltip.content(for: view),
      RadiusNativeTooltip.Content(title: "Renamed", shortcut: "⌃3", above: false))
    XCTAssertEqual(view.tooltipWrites, 0)
    XCTAssertEqual(view.trackingAreas.count, installedAreas.count)
    XCTAssertTrue(zip(view.trackingAreas, installedAreas).allSatisfy { $0.0 === $0.1 })
  }

  func testInstallClearsNewExternalTooltipEvenWhenCustomContentIsEqual() {
    let view = CountingView()
    defer { RadiusNativeTooltip.remove(from: view) }
    for title in ["System tooltip", "Replacement system tooltip"] {
      view.toolTip = title
      XCTAssertNotNil(view.toolTip)
      view.tooltipWrites = 0
      RadiusNativeTooltip.install(on: view, title: "Custom")
      XCTAssertEqual(view.tooltipWrites, 1)
      XCTAssertNil(view.toolTip)
      XCTAssertEqual(RadiusNativeTooltip.content(for: view)?.title, "Custom")
      RadiusNativeTooltip.install(on: view, title: "Custom")
      XCTAssertEqual(view.tooltipWrites, 1)
    }
  }

  func testNilRemoveStillRemovesCustomTrackingAndRepeatedRemoveDoesNotWrite() {
    let view = CountingView()
    let originalAreas = view.trackingAreas.count
    RadiusNativeTooltip.install(on: view, title: "Custom")
    XCTAssertEqual(view.trackingAreas.count, originalAreas + 1)
    view.tooltipWrites = 0

    RadiusNativeTooltip.remove(from: view)
    XCTAssertNil(RadiusNativeTooltip.content(for: view))
    XCTAssertEqual(view.trackingAreas.count, originalAreas)
    XCTAssertEqual(view.tooltipWrites, 0)
    RadiusNativeTooltip.remove(from: view)
    XCTAssertEqual(view.tooltipWrites, 0)
  }

  func testRemoveClearsExternalTooltipWithAndWithoutACustomEntry() {
    for hasEntry in [false, true] {
      let view = CountingView()
      let originalAreas = view.trackingAreas.count
      if hasEntry { RadiusNativeTooltip.install(on: view, title: "Custom") }
      view.toolTip = "External tooltip"
      XCTAssertNotNil(view.toolTip)
      view.tooltipWrites = 0

      RadiusNativeTooltip.remove(from: view)
      XCTAssertNil(view.toolTip)
      XCTAssertNil(RadiusNativeTooltip.content(for: view))
      XCTAssertEqual(view.trackingAreas.count, originalAreas)
      XCTAssertEqual(view.tooltipWrites, 1)
      RadiusNativeTooltip.remove(from: view)
      XCTAssertEqual(view.tooltipWrites, 1)
    }
  }

  func testFullDiscoveryKeepsFreshAutomaticAndExplicitContentWithoutNilWrites() {
    let root = NSView()
    let automatic = CountingView()
    let explicit = CountingView()
    automatic.setAccessibilityRole(.button)
    automatic.setAccessibilityLabel("Reload")
    explicit.toolTip = "Explanation"
    root.addSubview(automatic)
    root.addSubview(explicit)
    automatic.tooltipWrites = 0
    explicit.tooltipWrites = 0
    defer {
      RadiusNativeTooltip.remove(from: automatic)
      RadiusNativeTooltip.remove(from: explicit)
    }

    RadiusNativeSidebarTooltips.update(in: root)
    XCTAssertEqual(automatic.tooltipWrites, 0)
    XCTAssertEqual(explicit.tooltipWrites, 1)
    XCTAssertEqual(RadiusNativeTooltip.content(for: automatic)?.title, "Reload")
    XCTAssertEqual(RadiusNativeTooltip.content(for: explicit)?.title, "Explanation")

    automatic.setAccessibilityLabel("Stop")
    RadiusNativeSidebarTooltips.update(in: root)
    XCTAssertEqual(RadiusNativeTooltip.content(for: automatic)?.title, "Stop")
    XCTAssertEqual(RadiusNativeTooltip.content(for: explicit)?.title, "Explanation")
    XCTAssertEqual(automatic.tooltipWrites, 0)
    XCTAssertEqual(explicit.tooltipWrites, 1)
  }
}
