import AppKit

/// Native counterpart of macos-tooltip: usable by any AppKit control without
/// a renderer round trip. One nonactivating panel sits above browser content.
@MainActor
final class RadiusNativeTooltip: NSResponder {
  struct Content: Equatable {
    var title: String
    var shortcut: String? = nil
    var above = false
  }
  private static let entries = NSMapTable<NSView, RadiusNativeTooltip>.weakToStrongObjects()
  private static let presenter = Presenter()
  private weak var view: NSView?
  private var area: NSTrackingArea!
  private(set) var content: Content
  private var suspended = false

  static func content(for view: NSView) -> Content? { entries.object(forKey: view)?.content }

  static func install(on view: NSView, title: String, shortcut: String? = nil, above: Bool = false) {
    // Clearing an already absent AppKit tooltip still invokes its setter.
    // Always consume externally supplied tooltips, but leave nil untouched.
    if view.toolTip != nil { view.toolTip = nil }
    let content = Content(title: title, shortcut: shortcut, above: above)
    if let entry = entries.object(forKey: view) {
      if entry.content != content {
        entry.content = content
        if presenter.current === entry { presenter.hide() }
      }
    } else {
      entries.setObject(RadiusNativeTooltip(view: view, content: content), forKey: view)
    }
  }

  static func remove(from view: NSView) {
    if view.toolTip != nil { view.toolTip = nil }
    guard let entry = entries.object(forKey: view) else { return }
    if presenter.current === entry { presenter.hide() }
    view.removeTrackingArea(entry.area)
    entries.removeObject(forKey: view)
  }

  static func suspend(on view: NSView, _ suspended: Bool) {
    entries.object(forKey: view)?.suspended = suspended
    if suspended { presenter.hide() }
  }

  private init(view: NSView, content: Content) {
    self.view = view; self.content = content
    super.init()
    area = NSTrackingArea(rect: .zero,
      options: [.inVisibleRect, .activeInKeyWindow, .mouseEnteredAndExited, .mouseMoved],
      owner: self, userInfo: nil)
    view.addTrackingArea(area)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override func mouseEntered(with event: NSEvent) { pointerMoved(event) }
  override func mouseMoved(with event: NSEvent) { pointerMoved(event) }
  private func pointerMoved(_ event: NSEvent) {
    // The tracking area follows `visibleRect`, which can reach past the view.
    guard !suspended, let view,
      Self.visibleBounds(of: view).contains(view.convert(event.locationInWindow, from: nil)) else { return }
    Self.presenter.schedule(self)
  }
  override func mouseExited(with event: NSEvent) {
    if Self.presenter.current === self { Self.presenter.hide() }
  }

  /// The part of `view` that is on screen, in its own coordinates. A view does
  /// not clip its subviews by default (macOS 14 and later), and `visibleRect`
  /// then reaches out to the nearest clipping ancestor: for a 22 pt button in a
  /// sidebar row it is the whole row. Anchoring to that centred the tooltip
  /// under the row and showed it for the row's other controls too.
  static func visibleBounds(of view: NSView) -> NSRect { view.bounds.intersection(view.visibleRect) }

  // Treat modifier glyphs as individual caps, but preserve named keys and
  // composed characters. The native Space contract also accepts ASCII ^.
  static func keycaps(_ shortcut: String?) -> [String] {
    guard let shortcut else { return [] }
    var result: [String] = [], word = ""
    func flush() { if !word.isEmpty { result.append(word); word = "" } }
    for character in shortcut {
      if "⌘⌃⌥⇧↩⇥⌫⎋←→↑↓^".contains(character) {
        flush(); result.append(character == "^" ? "⌃" : String(character))
      } else if character.isWhitespace || character == "+" {
        flush()
      } else { word.append(character) }
    }
    flush(); return result
  }

  static func frame(size: NSSize, anchor: NSRect, screen: NSRect, above: Bool) -> NSRect {
    let safe = screen.insetBy(dx: 6, dy: 6)
    let width = min(size.width, safe.width), height = min(size.height, safe.height)
    var y = above ? anchor.maxY + 6 : anchor.minY - height - 6
    if y < safe.minY { y = anchor.maxY + 6 }
    if y + height > safe.maxY { y = anchor.minY - height - 6 }
    return NSRect(x: min(max(safe.minX, anchor.midX-width/2), safe.maxX-width),
      y: min(max(safe.minY, y), safe.maxY-height), width: width, height: height)
  }

  private final class Panel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
  }

  @MainActor private final class Presenter {
    weak var current: RadiusNativeTooltip?
    private var timer: Timer?
    private var deadline: TimeInterval = 0
    private var anchor: NSRect = .zero
    private var panel: NSPanel?
    private var monitors: [Any] = []
    private var observers: [NSObjectProtocol] = []

    init() {
      if let monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown,
        .otherMouseDown, .leftMouseDragged, .rightMouseDragged, .scrollWheel, .keyDown], handler: { event in
        Self.hideShared(); return event
      }) { monitors.append(monitor) }
      if let monitor = NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved, .leftMouseDown, .rightMouseDown], handler: { _ in
        Self.hideShared()
      }) { monitors.append(monitor) }
      for name in [NSWindow.didResignKeyNotification, NSWindow.willCloseNotification,
        NSWindow.didMiniaturizeNotification, NSWindow.willMoveNotification,
        NSApplication.didResignActiveNotification] {
        observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] notification in
          MainActor.assumeIsolated {
            guard let self else { return }
            if notification.name == NSApplication.didResignActiveNotification
              || (notification.object as? NSWindow) === self.current?.view?.window { self.hide() }
          }
        })
      }
    }
    private static func hideShared() { RadiusNativeTooltip.presenter.hide() }

    func schedule(_ entry: RadiusNativeTooltip) {
      guard current !== entry else { return }
      hide()
      guard let view = entry.view, let window = view.window else { return }
      current = entry
      anchor = window.convertToScreen(view.convert(RadiusNativeTooltip.visibleBounds(of: view), to: nil))
      deadline = ProcessInfo.processInfo.systemUptime + 0.5
      let timer = Timer(timeInterval: 0.05, repeats: true) { [weak self] _ in
        MainActor.assumeIsolated { self?.tick() }
      }
      self.timer = timer
      RunLoop.main.add(timer, forMode: .common)
    }

    private func tick() {
      guard let entry = current, !entry.suspended, let view = entry.view,
        let window = view.window, window.isVisible, window.isKeyWindow,
        !view.isHiddenOrHasHiddenAncestor, NSEvent.pressedMouseButtons == 0 else { hide(); return }
      let visible = RadiusNativeTooltip.visibleBounds(of: view)
      guard !visible.isEmpty,
        visible.contains(view.convert(window.mouseLocationOutsideOfEventStream, from: nil)),
        window.convertToScreen(view.convert(visible, to: nil)) == anchor else { hide(); return }
      if panel == nil, ProcessInfo.processInfo.systemUptime >= deadline { show(entry, window: window) }
    }

    private func show(_ entry: RadiusNativeTooltip, window: NSWindow) {
      let screen = window.screen?.visibleFrame ?? anchor.insetBy(dx: -400, dy: -400)
      let body = Self.makeBody(entry.content, maxWidth: min(420, screen.width-12))
      let panel = Panel(contentRect: body.bounds, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
      panel.isReleasedWhenClosed = false
      panel.backgroundColor = .clear; panel.isOpaque = false
      panel.hasShadow = true; panel.ignoresMouseEvents = true
      panel.level = .popUpMenu; panel.hidesOnDeactivate = true
      panel.animationBehavior = .none
      panel.setAccessibilityLabel("Radius tooltip")
      panel.contentView = body
      panel.setFrame(RadiusNativeTooltip.frame(size: body.frame.size, anchor: anchor, screen: screen, above: entry.content.above), display: true)
      window.addChildWindow(panel, ordered: .above)
      panel.orderFront(nil)
      self.panel = panel
    }

    // Shared sidebar style: dark rounded surface, semibold label and
    // individually inset shortcut caps, independent of window appearance.
    static func makeBody(_ content: Content, maxWidth: CGFloat) -> NSView {
      func label(_ text: String, color: CGFloat) -> NSTextField {
        let field = NSTextField(labelWithString: text)
        field.font = .systemFont(ofSize: 12, weight: .semibold)
        field.textColor = NSColor(white: color/255, alpha: 1)
        field.lineBreakMode = .byTruncatingTail
        field.sizeToFit(); return field
      }
      let body = NSView(); body.wantsLayer = true
      body.layer?.backgroundColor = NSColor(white: 68/255, alpha: 1).cgColor
      body.layer?.cornerRadius = 7; body.layer?.cornerCurve = .continuous
      let title = label(content.title, color: 245)
      let caps = keycaps(content.shortcut).map { label($0, color: 180) }
      let capWidths = caps.map { max(20, ceil($0.frame.width)+6) }
      let keysWidth = capWidths.reduce(0, +) + CGFloat(max(0, caps.count-1))*3
      let titleWidth = min(ceil(title.frame.width)+2, max(20, maxWidth-12-(caps.isEmpty ? 0 : keysWidth+6)))
      let height: CGFloat = max(28, ceil(title.frame.height)+8)
      body.frame = NSRect(x: 0, y: 0, width: titleWidth+12+(caps.isEmpty ? 0 : keysWidth+6), height: height)
      title.frame = NSRect(x: 6, y: floor((height-title.frame.height)/2), width: titleWidth, height: title.frame.height)
      body.addSubview(title)
      var x = titleWidth+12
      for (index, cap) in caps.enumerated() {
        let plate = NSView(frame: NSRect(x: x, y: 4, width: capWidths[index], height: height-8))
        plate.wantsLayer = true; plate.layer?.cornerRadius = 5
        plate.layer?.backgroundColor = NSColor(white: 86/255, alpha: 1).cgColor
        cap.frame.origin = NSPoint(x: floor((plate.frame.width-cap.frame.width)/2), y: floor((plate.frame.height-cap.frame.height)/2))
        plate.addSubview(cap); body.addSubview(plate); x += capWidths[index]+3
      }
      return body
    }

    func hide() {
      timer?.invalidate(); timer = nil; current = nil
      if let panel { panel.parent?.removeChildWindow(panel); panel.orderOut(nil) }
      panel = nil
    }
  }
}
