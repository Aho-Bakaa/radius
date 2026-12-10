import AppKit

/// Render only a leaf view's draw routine into fresh transparent pixels. Unlike
/// cacheDisplay this never samples ancestor backgrounds, button hover plates or
/// layer backdrops. Used for naming's alpha-masked text and favicon treatment.
@MainActor
enum RadiusNativeTransparentArtwork {
  static func render(_ view: NSView, scale: CGFloat) -> CGImage? {
    let width = Int(ceil(view.bounds.width * scale)), height = Int(ceil(view.bounds.height * scale))
    guard width > 0, height > 0, scale > 0,
      let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
        bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)
    else { return nil }
    context.clear(CGRect(x: 0, y: 0, width: width, height: height))
    context.scaleBy(x: scale, y: scale)
    if view.isFlipped { context.translateBy(x: 0, y: view.bounds.height); context.scaleBy(x: 1, y: -1) }
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: view.isFlipped)
    view.draw(view.bounds)
    return context.makeImage()
  }
}

/// A cell-free single-line label. NSTextFieldCell carries private horizontal
/// and vertical padding that makes frame math look correct while the glyphs
/// remain visibly off-center. This primitive paints directly into the exact
/// box supplied by RadiusTabChromeLayoutEngine.
@MainActor
class RadiusNativeTabLabel: RadiusNativeTextView {
  var stringValue = "" { didSet { needsDisplay = true } }
  var font = NSFont.systemFont(ofSize: CGFloat(RadiusNativeTabAppearance.radiusDefaults.tabTitleFontSize)) {
    didSet { needsDisplay = true }
  }
  var textColor = NSColor.labelColor { didSet { needsDisplay = true } }
  var lineBreakMode: NSLineBreakMode = .byClipping { didSet { needsDisplay = true } }
  var lineHeight: CGFloat = 18 { didSet { needsDisplay = true } }
  /// Optical correction: raises the text above the geometric centre of its box.
  var verticalLift: CGFloat = 0 { didSet { needsDisplay = true } }

  override var isFlipped: Bool { true }
  override var isOpaque: Bool { false }

  var titleParagraphStyle: NSParagraphStyle {
    let paragraph = NSMutableParagraphStyle()
    paragraph.alignment = .left
    paragraph.lineBreakMode = lineBreakMode
    paragraph.minimumLineHeight = lineHeight
    paragraph.maximumLineHeight = lineHeight
    return paragraph
  }

  override func draw(_ dirtyRect: NSRect) {
    guard !stringValue.isEmpty, !bounds.isEmpty else { return }
    let lineRect = CGRect(
      x: 0,
      y: floor((bounds.height - lineHeight) / 2) - verticalLift,
      width: bounds.width,
      height: lineHeight
    )
    let value = NSAttributedString(
      string: stringValue,
      attributes: [
        .font: font,
        .foregroundColor: textColor,
        .paragraphStyle: titleParagraphStyle,
      ]
    )
    value.draw(
      with: lineRect,
      options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
      context: nil
    )
  }
}
