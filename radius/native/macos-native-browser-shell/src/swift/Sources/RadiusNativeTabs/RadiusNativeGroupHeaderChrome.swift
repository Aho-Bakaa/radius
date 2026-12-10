import AppKit
import Foundation

/// Presentation-only projection of the same visible slots as the tab list.
/// It never changes native membership, selection, order or collapse state.
public struct RadiusNativeGroupFaviconPreview: Equatable, Sendable {
  public let sources: [String]
  public let totalCount: Int

  public init(sources: [String] = [], totalCount: Int = 0) {
    self.sources = Array(sources.prefix(4))
    self.totalCount = max(0, totalCount)
  }

  var overflowCount: Int { totalCount > 4 ? totalCount - 3 : 0 }
  var cellCount: Int { max(1, min(totalCount, 4)) }

  /// Production's two/four-chip ordering is deliberately not row-major.
  var cells: [CGRect] {
    switch cellCount {
    case 1: return [.init(x: 3, y: 3, width: 16, height: 16)]
    case 2: return [.init(x: 0, y: 0, width: 12, height: 12),
                    .init(x: 11, y: 11, width: 12, height: 12)]
    case 3: return [.init(x: 0, y: 0, width: 10, height: 10),
                    .init(x: 12, y: 0, width: 10, height: 10),
                    .init(x: 6, y: 12, width: 10, height: 10)]
    default:
      let a = CGRect(x: 0, y: 0, width: 10, height: 10)
      let b = CGRect(x: 12, y: 0, width: 10, height: 10)
      let c = CGRect(x: 0, y: 12, width: 10, height: 10)
      let d = CGRect(x: 12, y: 12, width: 10, height: 10)
      return overflowCount > 0 ? [a, b, c, d] : [a, d, c, b]
    }
  }
}

/// Columns for the project row's `…` menu and New Chat actions (the columns the
/// removed per-project section header used for its menu and plus).
enum RadiusNativeProjectSectionControls {
  static let actionSize: CGFloat = 20
  static let actionRightInset: CGFloat = 8
  static let actionCenterSpacing: CGFloat = 24
  static var actionCenterRightInset: CGFloat { actionRightInset + actionSize / 2 }
}

struct RadiusNativeGroupHeaderChrome: Equatable, Sendable {
  let groupID: String
  let title: String
  let displayTitle: String
  let identityEmoji: String?
  let nameLoading: Bool
  let nameGeneration: Int?
  let collapsed: Bool
  let project: Bool
  let worktree: Bool
  let preview: RadiusNativeGroupFaviconPreview
  /// Set on the one folder row per project that carries the project's `…`
  /// menu (New Worktree, Settings, Close Project), alongside the disclosure.
  let projectMenuSectionID: String?

  init(group: RadiusNativeTabGroup, collapsed: Bool, preview: RadiusNativeGroupFaviconPreview,
       projectMenuSectionID: String? = nil) {
    groupID = group.id; title = group.name; self.collapsed = collapsed
    nameLoading = group.nameLoading
    nameGeneration = group.nameGeneration
    // Match production exactly. Managed/kind flags do not establish a project.
    project = group.projectId?.isEmpty == false
    // Wrecking ball: every group is a plain folder. The thin header shows the
    // whole name behind one tiny folder glyph; there is no emoji identity,
    // favicon preview, worktree mark or project menu.
    identityEmoji = nil; displayTitle = group.name
    worktree = false
    self.preview = preview
    self.projectMenuSectionID = nil
  }

  /// Ink size of the folder glyph in front of the folder's name.
  static let folderGlyphSize: CGFloat = 11
  /// Gap between the folder glyph's ink and the name.
  static let folderGlyphTitleGap: CGFloat = 5
  static let titleFontSize: CGFloat = 11
  static let titleLineHeight: CGFloat = 15
  static let controlSize: CGFloat = 20
  static let controlSpacing: CGFloat = 20

  var showsProjectMenu: Bool { projectMenuSectionID != nil }

  /// Display-only extraction of one complete extended grapheme. Never mutate
  /// the native name or split a flag, modifier, variation selector or ZWJ chain.
  static func splitIdentity(_ name: String) -> (emoji: String?, text: String) {
    guard let first = name.first, isEmojiIdentity(first) else { return (nil, name) }
    return (String(first), String(name.dropFirst()).trimmingCharacters(in: .whitespaces))
  }

  private static func isEmojiIdentity(_ character: Character) -> Bool {
    let scalars = Array(character.unicodeScalars)
    let values = scalars.map(\.value)
    if values.count == 2 && values.allSatisfy({ (0x1F1E6...0x1F1FF).contains($0) }) { return true }
    if let first = values.first, first == 0x23 || first == 0x2A || (0x30...0x39).contains(first) {
      return values == [first, 0x20E3] || values == [first, 0xFE0F, 0x20E3]
    }
    if values.first == 0x1F3F4 && values.last == 0xE007F && values.count > 2 {
      return values.dropFirst().dropLast().allSatisfy { (0xE0061...0xE007A).contains($0) }
    }
    var needsBase = true
    var modifierAllowed = false
    for scalar in scalars {
      if needsBase {
        guard scalar.properties.isEmoji, !scalar.properties.isEmojiModifier,
          scalar.value > 0x7F, !(0x1F1E6...0x1F1FF).contains(scalar.value) else { return false }
        needsBase = false; modifierAllowed = scalar.properties.isEmojiModifierBase
      } else if scalar.value == 0x200D { needsBase = true }
      else if scalar.value == 0xFE0F { continue }
      else if scalar.properties.isEmojiModifier && modifierAllowed { modifierAllowed = false }
      else { return false }
    }
    return !needsBase
  }
  var projectMenuLabel: String { "Project settings for \(title)" }

  var leadingGlyph: RadiusNativeTabChromeGlyph? {
    // Wrecking ball: a folder is a bare name, flush with the tab icons' left
    // edge. The right-hand chevron owns disclosure.
    nil
  }
  var leadingSize: CGFloat { Self.folderGlyphSize }
  var leadingStroke: CGFloat { 2.2 }
  /// The generated glyph set has no plus: the close cross turned 45° is one.
  var trailingGlyph: RadiusNativeTabChromeGlyph { .groupClose }
  var trailingRotation: Double { .pi / 4 }
  var trailingSize: CGFloat { 13 }
  var trailingStroke: CGFloat { 2.2 }
  var trailingCommand: RadiusNativeGroupCommand { .newTabInGroup }
  var toggleLabel: String { collapsed ? "Expand folder" : "Collapse folder" }
  var trailingLabel: String { "New chat in folder" }
  var disclosureRotation: Double { collapsed ? -.pi / 2 : 0 }

  func activationIdentity(for command: RadiusNativeGroupCommand) -> String {
    // A project-metadata update must not turn an in-flight New Tab press into
    // Close Group. Length-prefix the group ID so delimiters cannot alias it.
    "\(groupID.utf8.count):\(groupID):\(command.rawValue)"
  }

  static func controlsVisible(rowFocused: Bool, controlFocused: Bool, hovered: Bool, dragging: Bool,
                              sourceGroupHover: Bool = false) -> Bool {
    rowFocused || controlFocused || (hovered && (!dragging || sourceGroupHover))
  }

  func geometry(in bounds: CGRect, metrics: RadiusNativeTabMetrics = .radiusDefaults,
                appearance: RadiusNativeTabAppearance = .radiusDefaults,
                naturalTitleWidth: CGFloat? = nil) -> RadiusNativeGroupHeaderGeometry {
    let y = bounds.midY, right = bounds.maxX
    let normal = RadiusTabChromeLayoutEngine.layout(bounds: CGRect(origin: .zero, size: bounds.size),
      variant: .normal, appearance: appearance)
    // No folder glyph: the name starts on the tab icons' left edge.
    let control = Self.controlSize
    let leading = CGRect.zero
    let titleX = bounds.minX + normal.iconFrame.minX
    // New Chat shares the tab rows' close column; the chevron sits beside it.
    // Both stay at the trailing edge, as in a session list, not after the name.
    let actionCenterInset = CGFloat(metrics.normalRightInset - metrics.groupHeaderRightInset)
      + RadiusNativeProjectSectionControls.actionCenterRightInset
    // The chevron owns the tab rows' close column; New Chat sits to its left.
    let disclosure = CGRect(x: right - actionCenterInset - control / 2, y: y - control / 2,
      width: control, height: control)
    let trailing = disclosure.offsetBy(dx: -Self.controlSpacing, dy: 0)
    let maximumTitleWidth = max(0, trailing.minX - 2 - titleX)
    let titleWidth = naturalTitleWidth.map { min(maximumTitleWidth, max(0, $0)) } ?? maximumTitleWidth
    return .init(leading: leading, title: CGRect(x: titleX, y: bounds.minY,
      width: titleWidth, height: bounds.height),
      disclosure: disclosure, projectMenu: .zero, trailing: trailing, worktree: .zero)
  }
}

struct RadiusNativeGroupHeaderGeometry: Equatable, Sendable {
  let leading: CGRect
  let title: CGRect
  let disclosure: CGRect
  let projectMenu: CGRect
  let trailing: CGRect
  let worktree: CGRect
}

enum RadiusNativeGroupHeaderPalette {
  static func foreground(dark: Bool) -> RadiusNativeRGBA { .rgb255(dark ? 212 : 64, dark ? 212 : 64, dark ? 212 : 64) }
  static func muted(dark: Bool) -> RadiusNativeRGBA { .rgb255(dark ? 163 : 115, dark ? 163 : 115, dark ? 163 : 115) }
  static func primary(dark: Bool) -> RadiusNativeRGBA { .rgb255(dark ? 245 : 23, dark ? 245 : 23, dark ? 245 : 23) }
  static func container(dark: Bool, opaque: Bool = false) -> RadiusNativeRGBA {
    // Groups are recessed, not another white hover/selection surface. A neutral
    // shade retains the live sidebar's profile hue in both appearances.
    // Accessibility's opaque ground must stay distinct from selected tabs too.
    if opaque { return dark ? .rgb255(24, 24, 26) : .rgb255(224, 224, 226) }
    return .black.withAlpha(dark ? 0.22 : 0.08)
  }
  static func border(dark: Bool) -> RadiusNativeRGBA { .white.withAlpha(dark ? 0.10 : 0.28) }
}

/// A shallow grouping surface over the sidebar's live material. Keep the
/// selected tab as the raised glass layer; groups need neither another filter
/// nor a drop shadow. Geometry and visibility remain owned by the tab scene.
@MainActor
final class RadiusNativeGroupSurfaceView: NSView {
  private var dark = false

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    setAccessibilityHidden(true)
    NSWorkspace.shared.notificationCenter.addObserver(self,
      selector: #selector(refreshEnvironment),
      name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  deinit { NSWorkspace.shared.notificationCenter.removeObserver(self) }
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  func configure(dark: Bool, appearance _: RadiusNativeTabAppearance, cornerRadius: CGFloat) {
    self.dark = dark
    layer?.cornerRadius = cornerRadius
    refreshEnvironment()
  }

  @objc private func refreshEnvironment() {
    applyEnvironment(reduceTransparency: NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency,
      increaseContrast: NSWorkspace.shared.accessibilityDisplayShouldIncreaseContrast)
  }

  func applyEnvironment(reduceTransparency: Bool, increaseContrast: Bool) {
    let opaque = reduceTransparency || increaseContrast
    CATransaction.begin(); CATransaction.setDisableActions(true)
    // Wrecking ball: folders are flat. The surface stays as invisible geometry
    // (the drawer edge for open and close); it paints no card and no border.
    _ = opaque
    layer?.backgroundColor = nil
    layer?.borderColor = nil
    layer?.borderWidth = 0
    layer?.shadowOpacity = 0
    CATransaction.commit()
  }
}

/// A transient control press, not a browser-state or native revision model.
struct RadiusNativeControlActivationFence {
  private var heldIdentity: String?
  private var tracking = false
  mutating func begin(identity: String?) { tracking = true; heldIdentity = identity }
  mutating func finish() { tracking = false; heldIdentity = nil }
  func permits(currentIdentity: String?, requestedIdentity: String) -> Bool {
    currentIdentity == requestedIdentity && (!tracking || heldIdentity == requestedIdentity)
  }
}
