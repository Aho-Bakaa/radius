import AppKit
import QuartzCore

/// Continuous activity uses a readable 900 ms revolution, independently of the
/// shared 80 ms duration for short interaction transitions.
enum RadiusNativeChatActivityMotion {
  static let duration: CFTimeInterval = 0.9
  static let animationKey = "radius.chat-activity"

  static func animation(epoch: CFTimeInterval) -> CABasicAnimation {
    let rotation = CABasicAnimation(keyPath: "transform.rotation.z")
    rotation.fromValue = 0
    rotation.toValue = Double.pi * 2
    rotation.duration = duration
    rotation.beginTime = epoch
    rotation.repeatCount = .infinity
    rotation.timingFunction = CAMediaTimingFunction(name: .linear)
    return rotation
  }
}

/// Shared by single favicons and stacked splits; the row owns accessibility
/// and input, while this glyph preserves the site's icon and loading ring.
private final class RadiusNativeAgentTabBadgeView: NSImageView {
  var ownership: RadiusNativeAgentTabOwnership? {
    didSet {
      isHidden = ownership == nil
      toolTip = ownership?.label
    }
  }

  override init(frame: NSRect) {
    super.init(frame: frame)
    image = NSImage(systemSymbolName: "sparkles", accessibilityDescription: nil)
    imageScaling = .scaleProportionallyDown
    contentTintColor = .labelColor
    wantsLayer = true
    layer?.cornerRadius = 3
    isHidden = true
    setAccessibilityElement(false)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  func updateAppearance(dark: Bool) {
    contentTintColor = dark ? .white : NSColor(srgbRed: 34/255, green: 32/255, blue: 26/255, alpha: 1)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    layer?.backgroundColor = (dark ? NSColor.black : NSColor.white).cgColor
    CATransaction.commit()
  }
}

/// Browser navigation is contained in the favicon slot. Chat activity remains
/// a separate trailing affordance in RadiusNativeChatActivityView.
final class RadiusNativeTabFaviconView: NSView {
  private let imageView = NSImageView()
  private let agentBadge = RadiusNativeAgentTabBadgeView(frame: .zero)
  var agentOwnership: RadiusNativeAgentTabOwnership? {
    didSet { agentBadge.ownership = agentOwnership }
  }
  var hasAgentBadge: Bool { !agentBadge.isHidden }
  private let imageMask = CAShapeLayer()
  private let ringContainer = CALayer()
  private let ring = CAShapeLayer()
  private(set) var isLoading = false
  private var reducedMotion = false
  private var epoch: CFTimeInterval = 0
  private var laidOutSize: CGSize?
  var isAnimating: Bool { ring.animation(forKey: RadiusNativeFaviconLoadingMotion.sweepKey) != nil }

  var image: NSImage? {
    get { imageView.image }
    set { imageView.image = newValue }
  }
  var contentTintColor: NSColor? {
    get { imageView.contentTintColor }
    set { imageView.contentTintColor = newValue }
  }
  var imageScaling: NSImageScaling {
    get { imageView.imageScaling }
    set { imageView.imageScaling = newValue }
  }

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    addSubview(imageView)
    imageView.wantsLayer = true
    imageView.layer?.masksToBounds = true
    imageMask.fillColor = NSColor.black.cgColor
    imageView.layer?.mask = imageMask
    ringContainer.isHidden = true
    ring.fillColor = nil
    ring.lineCap = .round
    ring.strokeEnd = 0.75
    ring.name = "radius.favicon.loading-ring"
    ringContainer.addSublayer(ring)
    layer?.addSublayer(ringContainer)
    addSubview(agentBadge)
    imageView.setAccessibilityElement(false)
    setAccessibilityElement(false)
    NSWorkspace.shared.notificationCenter.addObserver(self,
      selector: #selector(refreshAnimation),
      name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  override func layout() {
    super.layout()
    guard laidOutSize != bounds.size else { return }
    laidOutSize = bounds.size
    removeReveal()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    imageView.layer?.transform = CATransform3DIdentity
    imageView.frame = bounds
    agentBadge.frame = CGRect(x: max(0, bounds.maxX - 8), y: max(0, bounds.maxY - 8), width: 12, height: 12)
    // Preserve the native favicon silhouette, including imported icons.
    imageView.layer?.cornerRadius = RadiusNativeFaviconFallbackResolver.resolve(
      active: false, dark: false, containerSize: min(bounds.width, bounds.height)).cornerRadius
    ringContainer.frame = bounds
    ring.frame = ringContainer.bounds
    let side = min(bounds.width, bounds.height)
    let stroke = side * 2/16
    ring.lineWidth = stroke
    let circle = CGRect(x: (bounds.width-side)/2+stroke/2,
      y: (bounds.height-side)/2+stroke/2, width: side-stroke, height: side-stroke)
    let path = CGMutablePath()
    path.addArc(center: CGPoint(x: circle.midX, y: circle.midY), radius: max(0,circle.width/2),
      startAngle: 0, endAngle: .pi*2, clockwise: false)
    ring.path = path
    ring.contentsScale = window?.backingScaleFactor ?? 2
    applyImageGeometry()
    CATransaction.commit()
    refreshAnimation()
  }

  func setLoading(_ loading: Bool, hasFavicon: Bool, dark: Bool, reducedMotion: Bool = false) {
    let changed = loading != isLoading
    if loading && changed { epoch = CACurrentMediaTime() }
    isLoading = loading
    self.reducedMotion = reducedMotion
    updateAppearance(dark: dark)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    ringContainer.isHidden = !loading
    imageView.isHidden = loading && !hasFavicon
    if changed {
      removeReveal()
      applyImageGeometry()
      if !loading && !shouldReduceMotion && isPresented {
        let reveal = RadiusNativeFaviconLoadingMotion.reveal(side: min(bounds.width,bounds.height),
          from: RadiusNativeFaviconLoadingMotion.loadingScale,
          anchor: imageView.layer?.anchorPoint ?? .zero)
        imageView.layer?.add(reveal.transform, forKey: RadiusNativeFaviconLoadingMotion.revealKey)
        imageMask.add(reveal.mask, forKey: RadiusNativeFaviconLoadingMotion.revealKey)
      }
    }
    CATransaction.commit()
    refreshAnimation()
  }

  /// Page-color changes can arrive without a navigation/metadata update. Keep
  /// appearance independent of loading, clipping, Reduced Motion and phase.
  func updateAppearance(dark: Bool) {
    let color = dark ? NSColor.white : NSColor(srgbRed: 34/255, green: 32/255, blue: 26/255, alpha: 1)
    agentBadge.updateAppearance(dark: dark)
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    ring.strokeColor = color.withAlphaComponent(0.5).cgColor
    CATransaction.commit()
  }

  private var shouldReduceMotion: Bool {
    reducedMotion || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
  }
  private var isPresented: Bool {
    window?.isVisible == true && window?.occlusionState.contains(.visible) == true
      && !isHiddenOrHasHiddenAncestor && !visibleRect.isEmpty
  }
  private func applyImageGeometry() {
    let diameter = isLoading ? RadiusNativeFaviconLoadingMotion.loadingScale
      : RadiusNativeFaviconLoadingMotion.revealedDiameter
    imageView.layer?.transform = RadiusNativeFaviconLoadingMotion.imageTransform(
      side: min(bounds.width,bounds.height), scale: min(diameter,1),
      anchor: imageView.layer?.anchorPoint ?? .zero)
    imageMask.path = RadiusNativeFaviconLoadingMotion.maskPath(
      side: min(bounds.width,bounds.height), diameter: diameter)
  }
  private func removeReveal() {
    imageView.layer?.removeAnimation(forKey: RadiusNativeFaviconLoadingMotion.revealKey)
    imageMask.removeAnimation(forKey: RadiusNativeFaviconLoadingMotion.revealKey)
  }
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    NotificationCenter.default.removeObserver(self)
    if let window {
      NotificationCenter.default.addObserver(self, selector: #selector(refreshAnimation),
        name: NSWindow.didChangeOcclusionStateNotification, object: window)
    }
    if let clip = enclosingScrollView?.contentView {
      NotificationCenter.default.addObserver(self, selector: #selector(refreshAnimation),
        name: NSView.boundsDidChangeNotification, object: clip)
    }
    refreshAnimation()
  }
  override func viewDidHide() { super.viewDidHide(); synchronizeAnimation(presented: false) }
  override func viewDidUnhide() { super.viewDidUnhide(); refreshAnimation() }
  @objc private func refreshAnimation() { synchronizeAnimation(presented: isPresented) }

  func synchronizeAnimation(presented: Bool) {
    if isLoading && presented && !shouldReduceMotion {
      if !isAnimating {
        ringContainer.add(RadiusNativeFaviconLoadingMotion.rotation(
          epoch: ringContainer.convertTime(epoch, from: nil)), forKey: RadiusNativeFaviconLoadingMotion.rotationKey)
        ring.add(RadiusNativeFaviconLoadingMotion.sweep(
          epoch: ring.convertTime(epoch, from: nil)), forKey: RadiusNativeFaviconLoadingMotion.sweepKey)
      }
    } else {
      ringContainer.removeAnimation(forKey: RadiusNativeFaviconLoadingMotion.rotationKey)
      ring.removeAnimation(forKey: RadiusNativeFaviconLoadingMotion.sweepKey)
    }
    if !presented || shouldReduceMotion { removeReveal() }
  }
  deinit {
    NotificationCenter.default.removeObserver(self)
    NSWorkspace.shared.notificationCenter.removeObserver(self)
  }
}

/// The two most recently focused panes, with the newer pane drawn last.
final class RadiusNativeSplitFaviconStackView: NSView {
  static let trailingWidth: CGFloat = 6
  static let height: CGFloat = 20
  static let focusFadeKey = kCATransition
  private static let darkFill = NSColor(srgbRed: 0.21, green: 0.21, blue: 0.21, alpha: 1)
  private static let lightenedDarkFill = NSColor(srgbRed: 0.67, green: 0.67, blue: 0.67, alpha: 1)
  private static let darkFillLuminance = RadiusNativeSpaceDotColor.luminance(darkFill)
  private static let lightenedDarkFillLuminance = RadiusNativeSpaceDotColor.luminance(lightenedDarkFill)
  private var images: [NSImage] = []
  private var darkFills: [NSColor] = []
  private var dark = false
  private var frontTabId: Int?
  private let agentBadge = RadiusNativeAgentTabBadgeView(frame: .zero)
  var hasAgentBadge: Bool { !agentBadge.isHidden }

  override init(frame: NSRect) {
    super.init(frame: frame)
    addSubview(agentBadge)
    setAccessibilityElement(false)
  }
  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func layout() {
    super.layout()
    // This view is unflipped. Keep the lower trailing badge inside the stack
    // bounds so both compact pinned tiles and drag copies retain the glyph.
    agentBadge.frame = CGRect(x: max(bounds.minX, bounds.maxX - 12),
      y: bounds.minY, width: 12, height: 12)
  }

  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  func apply(images: [NSImage], dark: Bool, frontTabId: Int?, reducedMotion: Bool,
    agentOwnership: RadiusNativeAgentTabOwnership? = nil) {
    // Ownership can change without replacing either favicon or changing focus.
    // Apply it before the image fast path, including nil on release/reuse.
    agentBadge.ownership = agentOwnership
    agentBadge.updateAppearance(dark: dark)
    let imagesChanged = self.images != images
    let frontChanged = self.frontTabId != nil && self.frontTabId != frontTabId
    self.frontTabId = frontTabId
    let canAnimate = !reducedMotion && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    if !canAnimate { layer?.removeAnimation(forKey: Self.focusFadeKey) }
    guard imagesChanged || self.dark != dark else { return }
    if frontChanged, imagesChanged, self.dark == dark, canAnimate,
      window != nil, !isHiddenOrHasHiddenAncestor {
      let fade = CATransition()
      fade.type = .fade
      fade.duration = RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000
      fade.timingFunction = CAMediaTimingFunction(name: .easeOut)
      layer?.add(fade, forKey: Self.focusFadeKey)
    }
    if dark && (imagesChanged || darkFills.isEmpty) {
      darkFills = images.map { Self.darkCardFill(for: $0) }
    } else if imagesChanged {
      darkFills.removeAll()
    }
    self.images = images
    self.dark = dark
    needsDisplay = true
  }

  override func viewDidHide() {
    super.viewDidHide()
    layer?.removeAnimation(forKey: Self.focusFadeKey)
  }

  static func darkCardFill(for image: NSImage) -> NSColor {
    guard let luminance = RadiusNativePaneFavicon.monochromeLuminance(image) else { return darkFill }
    func contrast(on background: Double) -> Double {
      (max(luminance, background) + 0.05) / (min(luminance, background) + 0.05)
    }
    let current = contrast(on: darkFillLuminance)
    return current < 3 && contrast(on: lightenedDarkFillLuminance) > current ? lightenedDarkFill : darkFill
  }

  override func draw(_ dirtyRect: NSRect) {
    guard images.count == 2, let context = NSGraphicsContext.current?.cgContext else { return }
    let side: CGFloat = 16
    let card = CGRect(x: -side / 2, y: -side / 2, width: side, height: side)
    let lightFill = NSColor(white: 0.98, alpha: 1)
    let border = dark ? NSColor(white: 1, alpha: 0.42) : NSColor(white: 0, alpha: 0.24)
    for index in images.indices.reversed() {
      context.saveGState()
      context.translateBy(x: bounds.midX + (index == 0 ? -2.5 : 2.5), y: bounds.midY)
      context.rotate(by: index == 0 ? .pi / 24 : -.pi / 36)
      let outline = CGPath(roundedRect: card, cornerWidth: 4, cornerHeight: 4, transform: nil)
      context.addPath(outline)
      context.setFillColor((dark ? darkFills[index] : lightFill).cgColor)
      context.fillPath()
      let image = images[index]
      let scale = (side - 2) / max(1, image.size.width, image.size.height)
      let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
      image.draw(in: CGRect(x: -size.width / 2, y: -size.height / 2, width: size.width, height: size.height),
        from: .zero, operation: .sourceOver, fraction: 1)
      context.addPath(outline)
      context.setStrokeColor(border.cgColor)
      context.setLineWidth(0.75)
      context.strokePath()
      context.restoreGState()
    }
  }
}

/// Compositor-owned trailing activity; no timers, renderer frames, or repeated
/// favicon/whole-shell publications. The indicator never intercepts tab input.
final class RadiusNativeChatActivityView: NSView {
  private let activityLayer = CAShapeLayer()
  private var streaming = false
  private var reducedMotion = false
  private var epoch: CFTimeInterval = 0
  private weak var observedWindow: NSWindow?
  private weak var observedClipView: NSClipView?

  var isStreaming: Bool { streaming }
  var isAnimating: Bool { activityLayer.animation(forKey: RadiusNativeChatActivityMotion.animationKey) != nil }

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    setAccessibilityElement(false)
    activityLayer.name = RadiusNativeChatActivityMotion.animationKey
    activityLayer.isHidden = true
    activityLayer.fillColor = nil
    activityLayer.lineCap = .round
    activityLayer.lineWidth = 1.5
    activityLayer.strokeEnd = 0.75
    layer?.addSublayer(activityLayer)
    NSWorkspace.shared.notificationCenter.addObserver(self,
      selector: #selector(refreshAnimation),
      name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }

  deinit {
    NotificationCenter.default.removeObserver(self)
    NSWorkspace.shared.notificationCenter.removeObserver(self)
  }

  func setActivity(_ status: RadiusNativeTabFaviconStatus?, dark: Bool, reducedMotion: Bool = false) {
    let next = status == .streaming
    if next && !streaming { epoch = CACurrentMediaTime() }
    streaming = next
    self.reducedMotion = reducedMotion
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    activityLayer.isHidden = !streaming
    let color = dark ? NSColor.white : NSColor(srgbRed: 34 / 255, green: 32 / 255, blue: 26 / 255, alpha: 1)
    activityLayer.strokeColor = color.withAlphaComponent(0.65).cgColor
    CATransaction.commit()
    refreshAnimation()
  }

  override func layout() {
    super.layout()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    let side = max(0, min(14, bounds.width, bounds.height))
    activityLayer.bounds = CGRect(x: 0, y: 0, width: side, height: side)
    activityLayer.position = CGPoint(x: bounds.midX, y: bounds.midY)
    activityLayer.path = CGPath(ellipseIn: activityLayer.bounds.insetBy(dx: 1.5, dy: 1.5), transform: nil)
    activityLayer.contentsScale = window?.backingScaleFactor ?? 2
    CATransaction.commit()
    refreshAnimation()
  }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    NotificationCenter.default.removeObserver(self)
    observedWindow = window
    observedClipView = enclosingScrollView?.contentView
    if let observedWindow {
      NotificationCenter.default.addObserver(self, selector: #selector(refreshAnimation),
        name: NSWindow.didChangeOcclusionStateNotification, object: observedWindow)
    }
    if let observedClipView {
      NotificationCenter.default.addObserver(self, selector: #selector(refreshAnimation),
        name: NSView.boundsDidChangeNotification, object: observedClipView)
    }
    refreshAnimation()
  }
  override func viewDidHide() { super.viewDidHide(); synchronizeAnimation(presented: false) }
  override func viewDidUnhide() { super.viewDidUnhide(); refreshAnimation() }

  @objc private func refreshAnimation() {
    synchronizeAnimation(presented: window?.isVisible == true
      && window?.occlusionState.contains(.visible) == true
      && !isHiddenOrHasHiddenAncestor && !visibleRect.isEmpty)
  }

  func synchronizeAnimation(presented: Bool) {
    let animate = streaming && presented && !reducedMotion
      && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    if animate {
      if !isAnimating {
        activityLayer.add(RadiusNativeChatActivityMotion.animation(
          epoch: activityLayer.convertTime(epoch, from: nil)), forKey: RadiusNativeChatActivityMotion.animationKey)
      }
    } else {
      activityLayer.removeAnimation(forKey: RadiusNativeChatActivityMotion.animationKey)
    }
  }
}
