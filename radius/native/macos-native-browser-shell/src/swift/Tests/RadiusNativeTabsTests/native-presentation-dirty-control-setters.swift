import AppKit
import XCTest
@testable import RadiusNativeTabs

@MainActor
final class NativePresentationDirtyControlSetterTests: XCTestCase {
  private final class CountingSpinner: NSProgressIndicator {
    var starts = 0
    var stops = 0
    override func startAnimation(_ sender: Any?) {
      starts += 1
      super.startAnimation(sender)
    }
    override func stopAnimation(_ sender: Any?) {
      stops += 1
      super.stopAnimation(sender)
    }
  }

  func testUpdateGlyphReusedAcrossEqualUpdatesLayoutThemeAndFreshLabels() throws {
    let spinner = CountingSpinner()
    let control = RadiusNativeUpdateControlView(frame: .init(x: 0, y: 0, width: 32, height: 32),
      reducedMotion: { false }, spinner: spinner)
    control.update(presentation: .init(visible: true), dark: false)
    let image = try XCTUnwrap(control.button.image)
    XCTAssertEqual(control.debugGlyphBuildCount, 1)
    XCTAssertEqual(control.debugGlyphAssignmentCount, 1)
    let stops = spinner.stops
    for dark in [true, false, true] {
      control.update(presentation: .init(visible: true, label: "Restart", tooltip: "Fresh action"), dark: dark)
      control.layoutSubtreeIfNeeded()
      XCTAssertTrue(control.button.image === image)
      XCTAssertEqual(control.button.appearance?.name, dark ? .darkAqua : .aqua)
      XCTAssertEqual(control.button.accessibilityLabel(), "Fresh action")
      XCTAssertEqual(control.button.toolTip, "Fresh action")
      XCTAssertEqual(control.button.contentTintColor, .systemBlue)
      XCTAssertTrue(control.button.isEnabled)
      XCTAssertEqual((control.button.cell as? RadiusNativeCenteredSidebarImageCell)?.imageVerticalOffset, 1)
    }
    XCTAssertEqual(control.debugGlyphBuildCount, 1)
    XCTAssertEqual(control.debugGlyphAssignmentCount, 1)
    XCTAssertGreaterThan(spinner.stops, stops, "Artwork reuse must not bypass spinner reconciliation")
  }

  func testUpdateRepairsMissingReplacedResizedAndCellReplacedImages() throws {
    let control = RadiusNativeUpdateControlView(frame: .zero, reducedMotion: { false })
    func update() { control.update(presentation: .init(visible: true), dark: false) }
    update()
    let initial = try XCTUnwrap(control.button.image)
    let size = initial.size
    control.button.image = nil
    update()
    XCTAssertNotNil(control.button.image)
    XCTAssertEqual(control.debugGlyphBuildCount, 2)

    let foreign = NSImage(size: .init(width: 40, height: 40))
    control.button.image = foreign
    update()
    XCTAssertFalse(control.button.image === foreign)
    XCTAssertEqual(control.debugGlyphBuildCount, 3)

    control.button.image?.size = .init(width: 99, height: 99)
    update()
    XCTAssertEqual(control.button.image?.size, size)
    XCTAssertEqual(control.debugGlyphBuildCount, 4)

    let previous = try XCTUnwrap(control.button.image)
    control.button.cell = NSButtonCell()
    control.button.image = previous
    update()
    XCTAssertNotNil(control.button.image)
    XCTAssertEqual(control.debugGlyphBuildCount, 5, "Equal artwork cannot conceal a replaced cell")
    update()
    XCTAssertEqual(control.debugGlyphBuildCount, 5)
  }

  func testResolvedReducedMotionModeChangesAndProgressRepairsForeignImage() throws {
    var reduced = true
    let spinner = CountingSpinner()
    let control = RadiusNativeUpdateControlView(frame: .zero, reducedMotion: { reduced }, spinner: spinner)
    let busy = RadiusNativeUpdatePresentation(visible: true, busy: true)
    control.update(presentation: busy, dark: false)
    let hourglass = try XCTUnwrap(control.button.image)
    XCTAssertTrue(spinner.isHidden)
    XCTAssertFalse(control.button.isEnabled)
    XCTAssertEqual(control.button.accessibilityValue() as? String, "In progress")
    XCTAssertEqual((control.button.cell as? RadiusNativeCenteredSidebarImageCell)?.imageVerticalOffset, 0)
    control.update(presentation: busy, dark: true)
    XCTAssertTrue(control.button.image === hourglass)
    XCTAssertEqual(control.debugGlyphBuildCount, 1)

    reduced = false
    control.update(presentation: busy, dark: true)
    XCTAssertNil(control.button.image)
    XCTAssertFalse(spinner.isHidden)
    let assignments = control.debugGlyphAssignmentCount
    control.update(presentation: busy, dark: true)
    XCTAssertEqual(control.debugGlyphAssignmentCount, assignments, "Already nil progress artwork is not reset")
    control.button.image = NSImage(size: .init(width: 30, height: 30))
    control.update(presentation: busy, dark: true)
    XCTAssertNil(control.button.image)
    XCTAssertEqual(control.debugGlyphAssignmentCount, assignments + 1)
    XCTAssertEqual(control.debugGlyphBuildCount, 1)

    reduced = true
    control.update(presentation: busy, dark: false)
    XCTAssertNotNil(control.button.image)
    XCTAssertEqual(control.debugGlyphBuildCount, 2, "Only the current mode is retained")
    control.update(presentation: .init(visible: true), dark: false)
    XCTAssertEqual(control.debugGlyphBuildCount, 3)
    XCTAssertTrue(spinner.isHidden)
    XCTAssertTrue(control.button.isEnabled)
    XCTAssertNil(control.button.accessibilityValue())
  }

  func testSpinnerReconcilesAttachmentVisibilityAndReducedMotionWithoutShowingAWindow() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 200, height: 100),
      styleMask: [.borderless], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    var reduced = false
    let spinner = CountingSpinner()
    let control = RadiusNativeUpdateControlView(frame: .init(x: 0, y: 0, width: 32, height: 32),
      reducedMotion: { reduced }, spinner: spinner)
    let busy = RadiusNativeUpdatePresentation(visible: true, busy: true)
    control.update(presentation: busy, dark: false)
    XCTAssertEqual(spinner.starts, 0, "Detached progress must not start")
    window.contentView?.addSubview(control)
    XCTAssertGreaterThan(spinner.starts, 0)
    let starts = spinner.starts
    control.update(presentation: busy, dark: false)
    XCTAssertGreaterThan(spinner.starts, starts)

    var stops = spinner.stops
    control.removeFromSuperview()
    XCTAssertGreaterThan(spinner.stops, stops)
    let beforeReattach = spinner.starts
    window.contentView?.addSubview(control)
    XCTAssertGreaterThan(spinner.starts, beforeReattach)
    stops = spinner.stops
    control.update(presentation: .init(visible: false, busy: true), dark: false)
    XCTAssertGreaterThan(spinner.stops, stops)
    XCTAssertTrue(spinner.isHidden)
    stops = spinner.stops
    reduced = true
    control.update(presentation: busy, dark: true)
    XCTAssertGreaterThan(spinner.stops, stops)
    XCTAssertTrue(spinner.isHidden)
    XCTAssertNotNil(control.button.image)
    XCTAssertFalse(window.isVisible)
  }

  func testGlyphCacheIsPerControlAndIdleArtworkSurvivesReattachment() throws {
    _ = NSApplication.shared
    let window = NSWindow(contentRect: .init(x: 0, y: 0, width: 200, height: 100),
      styleMask: [.borderless], backing: .buffered, defer: true)
    window.isReleasedWhenClosed = false
    defer { window.close() }
    let first = RadiusNativeUpdateControlView(frame: .zero, reducedMotion: { true })
    let second = RadiusNativeUpdateControlView(frame: .zero, reducedMotion: { true })
    first.update(presentation: .init(visible: true), dark: false)
    second.update(presentation: .init(visible: true), dark: true)
    let firstImage = try XCTUnwrap(first.button.image)
    second.update(presentation: .init(visible: true, busy: true), dark: true)
    XCTAssertEqual(second.debugGlyphBuildCount, 2)
    window.contentView?.addSubview(first)
    first.removeFromSuperview()
    window.contentView?.addSubview(first)
    XCTAssertTrue(first.button.image === firstImage)
    XCTAssertEqual(first.debugGlyphBuildCount, 1)
    XCTAssertFalse(window.isVisible)
  }

  func testDownloadsSkipsEqualAppearanceAssignmentsButRepairsNilAndWrongTheme() throws {
    let control = RadiusNativeDownloadsControlView(frame: .init(x: 0, y: 0, width: 28, height: 28))
    let button = try XCTUnwrap(control.subviews.compactMap { $0 as? NSButton }.first)
    var writes = 0
    let observation = button.observe(\.appearance) { _, _ in writes += 1 }
    defer { observation.invalidate() }
    for progress in [0.2, 0.4, 0.8] {
      control.update(presentation: .init(visible: true, showProgress: true, progress: progress),
        dark: false, reducedMotion: true)
      XCTAssertEqual(control.debugProgressFrame.height, 28 * progress, accuracy: 0.001)
    }
    XCTAssertEqual(button.appearance?.name, .aqua)
    XCTAssertEqual(writes, 0)

    button.appearance = nil
    writes = 0
    control.update(presentation: .init(visible: true), dark: false, reducedMotion: true)
    XCTAssertEqual(button.appearance?.name, .aqua)
    XCTAssertEqual(writes, 1)
    control.update(presentation: .init(visible: true), dark: true, reducedMotion: true)
    XCTAssertEqual(button.appearance?.name, .darkAqua)
    XCTAssertEqual(writes, 2)
    control.update(presentation: .init(visible: true), dark: true, reducedMotion: true)
    XCTAssertEqual(writes, 2)
    button.appearance = NSAppearance(named: .aqua)
    writes = 0
    control.update(presentation: .init(visible: true), dark: true, reducedMotion: true)
    XCTAssertEqual(button.appearance?.name, .darkAqua)
    XCTAssertEqual(writes, 1)
  }

  func testDownloadsAppearanceGuardDoesNotSkipWaterCompletionOrResize() throws {
    let control = RadiusNativeDownloadsControlView(frame: .init(x: 0, y: 0, width: 28, height: 28))
    let button = try XCTUnwrap(control.subviews.compactMap { $0 as? NSButton }.first)
    let appearance = try XCTUnwrap(button.appearance)
    control.update(presentation: .init(visible: true, showProgress: true, progress: 0.2),
      dark: false, reducedMotion: false)
    control.debugAdvanceWater(by: 0.1)
    XCTAssertGreaterThan(control.debugProgressFrame.height, 0)
    control.update(presentation: .init(visible: true, showProgress: true, progress: 0.8),
      dark: false, reducedMotion: true)
    XCTAssertEqual(control.debugProgressFrame.height, 28 * 0.8, accuracy: 0.001)
    XCTAssertEqual(control.debugAccessibilityValue, "80 percent")
    control.frame.size.height = 42
    control.update(presentation: .init(visible: true, showProgress: true, progress: 1),
      dark: false, reducedMotion: true)
    XCTAssertEqual(control.debugProgressFrame.height, 42, accuracy: 0.001)
    control.update(presentation: .init(visible: false), dark: false, reducedMotion: true)
    XCTAssertTrue(control.isHidden)
    XCTAssertFalse(control.debugDisplayDriverRunning)
    XCTAssertTrue(button.appearance === appearance)
  }
}
