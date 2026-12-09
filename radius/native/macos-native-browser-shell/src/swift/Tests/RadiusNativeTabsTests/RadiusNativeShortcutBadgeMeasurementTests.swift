import AppKit
import XCTest
@testable import RadiusNativeTabs

/// No ordered windows, global preference changes, or timing assertions. The
/// uncached expression is the oracle, including its existing point rounding.
/// Retained after the cache candidate was rejected; these prove parity, not speed.
@MainActor
final class RadiusNativeShortcutBadgeMeasurementTests: XCTestCase {
  private func measuredSize(_ font: NSFont) -> NSSize {
    let sizes = (1...9).map { ("⌘\($0)" as NSString).size(withAttributes: [.font: font]) }
    return NSSize(width: ceil(sizes.map(\.width).max() ?? 0) + 8,
      height: ceil(sizes.map(\.height).max() ?? 0) + 4)
  }

  private func withBitmap(scale: CGFloat, _ body: () -> Void) throws {
    let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil,
      pixelsWide: Int(160 * scale), pixelsHigh: Int(80 * scale), bitsPerSample: 8,
      samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
      colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
    bitmap.size = NSSize(width: 160, height: 80)
    let graphics = try XCTUnwrap(NSGraphicsContext(bitmapImageRep: bitmap))
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    NSGraphicsContext.current = graphics
    graphics.cgContext.scaleBy(x: scale, y: scale)
    body()
  }

  func testExplicitSystemFontsCoverEveryMeasuredCharacterAndMatchOracle() {
    let hint = RadiusNativeTabShortcutHintView(frame: .zero)
    let characters = CharacterSet(charactersIn: "⌘123456789")
    for size: CGFloat in [10, 13, 16, 20] {
      for weight: NSFont.Weight in [.regular, .medium, .bold] {
        let font = NSFont.systemFont(ofSize: size, weight: weight)
        XCTAssertTrue(font.coveredCharacterSet.isSuperset(of: characters),
          "A fallback font would add a font-environment dependency")
        hint.font = font
        XCTAssertEqual(hint.badgeSize, measuredSize(font))
        XCTAssertEqual(hint.badgeSize, measuredSize(font))
      }
    }
  }

  func testPointMeasurementsAcrossBitmapScaleAndAppearance() throws {
    let hint = RadiusNativeTabShortcutHintView(frame: .zero)
    hint.font = .systemFont(ofSize: 13, weight: .regular)
    let expected = measuredSize(hint.font)
    _ = hint.badgeSize // Read outside a drawing context before comparing contexts.
    for scale: CGFloat in [1, 1.25, 2, 3] {
      try withBitmap(scale: scale) {
        for name: NSAppearance.Name in [.aqua, .darkAqua,
          .accessibilityHighContrastAqua, .accessibilityHighContrastDarkAqua] {
          let appearance = NSAppearance(named: name)!
          appearance.performAsCurrentDrawingAppearance {
            XCTAssertEqual(measuredSize(hint.font), expected, "Point metrics changed at scale \(scale)")
            XCTAssertEqual(hint.badgeSize, expected)
            hint.appearance = appearance
            hint.viewDidChangeEffectiveAppearance()
            hint.viewDidChangeBackingProperties()
            XCTAssertEqual(hint.badgeSize, measuredSize(hint.font))
          }
        }
      }
    }
  }

  func testFontReplacementAndReturnToPreviousFontPreserveMetrics() {
    let hint = RadiusNativeTabShortcutHintView(frame: .init(x: 0, y: 0, width: 40, height: 24))
    hint.number = 1
    let fonts: [NSFont] = [.systemFont(ofSize: 13), .systemFont(ofSize: 20),
      .systemFont(ofSize: 13, weight: .bold), .monospacedSystemFont(ofSize: 16, weight: .regular),
      .systemFont(ofSize: 13)]
    for font in fonts {
      hint.font = font
      XCTAssertEqual(hint.badgeSize, measuredSize(font))
      hint.font = font
      XCTAssertEqual(hint.badgeSize, measuredSize(font))
    }
  }

  func testHiddenEmptyAndEveryNumberStillLayoutAtCurrentAnchor() {
    let hint = RadiusNativeTabShortcutHintView(frame: .init(x: 0, y: 0, width: 40, height: 24))
    XCTAssertNil(hint.number)
    XCTAssertTrue(hint.isHidden)
    XCTAssertEqual(hint.badgeSize, measuredSize(hint.font))
    let title = NSRect(x: 0, y: 2, width: 250, height: 20)
    for number: Int? in [nil, 1, 9, 3, nil, 7] {
      hint.number = number
      XCTAssertEqual(hint.isHidden, number == nil)
      for anchor in [NSRect(x: 100, y: 6, width: 22, height: 22),
        NSRect(x: 205, y: 18, width: 18, height: 30)] {
        for centered in [false, true] {
          hint.layoutBadge(anchor: anchor, centered: centered)
          XCTAssertEqual(hint.frame.size, measuredSize(hint.font))
          XCTAssertEqual(hint.frame.midY, anchor.midY)
          if centered { XCTAssertEqual(hint.frame.midX, anchor.midX) }
          else { XCTAssertEqual(hint.frame.maxX, anchor.maxX - 4) }
          let avoiding = hint.titleFrameAvoidingBadge(title)
          XCTAssertEqual(avoiding.origin, title.origin)
          XCTAssertEqual(avoiding.height, title.height)
          XCTAssertEqual(avoiding.width, number == nil ? title.width
            : max(0, min(title.width, hint.frame.minX - 4 - title.minX)))
        }
      }
    }
  }

  func testThemeAndSeparateViewFontLifetimes() {
    let first = RadiusNativeTabShortcutHintView(frame: .init(x: 0, y: 0, width: 40, height: 24))
    let second = RadiusNativeTabShortcutHintView(frame: .init(x: 0, y: 0, width: 40, height: 24))
    first.number = 1
    second.number = 2
    first.font = .systemFont(ofSize: 10)
    second.font = .systemFont(ofSize: 20)
    let firstSize = first.badgeSize, secondSize = second.badgeSize
    XCTAssertNotEqual(firstSize, secondSize)
    for dark in [true, false] {
      first.dark = dark
      first.textColor = dark ? .white : .black
      XCTAssertEqual(first.badgeSize, firstSize)
      XCTAssertEqual(second.badgeSize, secondSize)
    }
    first.font = .systemFont(ofSize: 16)
    XCTAssertEqual(first.badgeSize, measuredSize(first.font))
    XCTAssertEqual(second.badgeSize, secondSize)
  }

  func testReparentDetachAndBackingCallbacksKeepPointSizeAndPlacement() {
    let hint = RadiusNativeTabShortcutHintView(frame: .zero)
    let first = NSView(frame: .init(x: 0, y: 0, width: 400, height: 100))
    let second = NSView(frame: .init(x: 0, y: 0, width: 280, height: 90))
    hint.number = 4
    for parent in [first, second, first] {
      parent.addSubview(hint)
      hint.viewDidMoveToWindow() // No actual window or GUI launch is needed.
      hint.viewDidChangeBackingProperties()
      hint.layoutBadge(anchor: parent.bounds)
      XCTAssertEqual(hint.badgeSize, measuredSize(hint.font))
      XCTAssertEqual(hint.frame.maxX, parent.bounds.maxX - 4)
      hint.removeFromSuperview()
      hint.viewDidMoveToWindow()
      XCTAssertEqual(hint.badgeSize, measuredSize(hint.font))
    }
  }
}
