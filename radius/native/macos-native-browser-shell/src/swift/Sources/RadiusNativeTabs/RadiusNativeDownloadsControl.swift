import AppKit
import QuartzCore

/// A critically damped level keeps its velocity when download events retarget it.
/// Time-based integration gives the same motion at 60Hz and 120Hz.
struct RadiusNativeDownloadWaterMotion {
  private(set) var level: Double = 0
  private(set) var velocity: Double = 0
  var target: Double = 0

  mutating func reset(to value: Double) {
    level = value; target = value; velocity = 0
  }

  mutating func advance(by delta: Double) {
    let dt = max(0, delta)
    let frequency = 14.0
    let displacement = level - target
    let impulse = (velocity + frequency * displacement) * dt
    let decay = exp(-frequency * dt)
    level = target + (displacement + impulse) * decay
    velocity = (velocity - frequency * impulse) * decay
  }
}

/// The first two standing-wave modes of water in a rectangular container.
/// cos(nπx / width) has zero slope at the walls and zero mean, so the surface
/// rocks between the walls without changing the amount of water in the cup.
struct RadiusNativeDownloadSloshMotion {
  static let maximumSurfaceDisplacement = 10.1
  private(set) var splashWall: Double?
  private struct Mode {
    var displacement: Double = 0
    var velocity: Double = 0

    mutating func advance(by dt: Double, frequency: Double, damping: Double, force: Double) {
      let decay = damping * frequency
      let dampedFrequency = frequency * sqrt(1 - damping * damping)
      let equilibrium = force / (frequency * frequency)
      let offset = displacement - equilibrium
      let sine = sin(dampedFrequency * dt)
      let cosine = cos(dampedFrequency * dt)
      let attenuation = exp(-decay * dt)
      displacement = equilibrium + attenuation * (offset * cosine
        + (velocity + decay * offset) / dampedFrequency * sine)
      velocity = attenuation * (velocity * cosine
        - (decay * velocity + frequency * frequency * offset) / dampedFrequency * sine)
    }
  }

  private var primary = Mode()
  private var ripple = Mode()

  mutating func begin() {
    primary = Mode(displacement: 12)
    ripple = Mode(displacement: -1.2)
    splashWall = nil
  }

  mutating func advance(by delta: Double, depth: Double, inflow: Double) {
    let dt = max(0, delta)
    let h = max(0.08, min(1, depth))
    let incomingMomentum = max(0, min(2, inflow))
    // Shallow-water dispersion: ω² = g k tanh(k h), with width normalized to
    // one. UI-scaled gravity gives a readable side-to-side swing as depth rises.
    let previousVelocity = primary.velocity
    primary.advance(by: dt, frequency: sqrt(5 * .pi * tanh(.pi * h)),
      damping: 0.09, force: incomingMomentum * 14)
    ripple.advance(by: dt, frequency: sqrt(10 * .pi * tanh(2 * .pi * h)),
      damping: 0.16, force: -incomingMomentum * 4)
    // Emit at a crest's turnaround, where the rising water meets a wall.
    splashWall = abs(previousVelocity) > 0.001 && previousVelocity * primary.velocity <= 0
      && abs(primary.displacement) > 0.8 ? (primary.displacement > 0 ? 1 : 0) : nil
  }

  func offset(at fraction: Double, trailing: Bool = false) -> Double {
    let primaryLevel = primary.displacement - (trailing ? primary.velocity * 0.055 : 0)
    let a = 9 * tanh(primaryLevel / 9)
    let b = 1.1 * tanh(ripple.displacement / 1.1)
    return a * cos(.pi * fraction) + b * cos(2 * .pi * fraction)
  }

  func particleDrift(at fraction: Double) -> Double {
    // Horizontal flow vanishes at either wall and is strongest in the middle.
    2 * tanh(primary.velocity / 18) * sin(.pi * fraction)
  }

  func wallCurlStrength(at wall: Double) -> Double {
    let crest = max(0, -offset(at: wall)) / 9
    let upwardSpeed = max(0, -primary.velocity * cos(.pi * wall)) / 30
    return min(1, crest * 0.9 + upwardSpeed * 0.35)
  }
}

private struct RadiusNativeDownloadDroplet {
  var position: CGPoint
  var velocity: CGVector
  var age: Double = 0
  var radius: Double

  mutating func advance(by dt: Double) {
    position.x += velocity.dx * dt
    position.y += velocity.dy * dt + 80 * dt * dt
    velocity.dy += 160 * dt
    age += dt
  }
}

/// Paint-only overlay: the button owns input and accessibility above the water.
private final class RadiusNativeDownloadFrostView: NSView {
  override var isFlipped: Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

private final class RadiusNativeDownloadsButton: RadiusNativeSidebarActionButton {
  override class var cellClass: AnyClass? {
    get { RadiusNativeDownloadsImageCell.self }
    set { }
  }
}

struct RadiusNativeDownloadIconTrace {
  enum Glyph { case download, checkmark }
  var glyph: Glyph = .download
  var fraction: Double = 1
  // Deliberately five times slower than tap feedback so the requested outline
  // tracing reads as a drawn transformation rather than a quick icon swap.
  static var step: Double { RadiusNativeMotionConfiguration.interactionDurationMilliseconds / 1_000 * 5 }
  static var duration: Double { step * 7 }

  static func completion(at elapsed: Double) -> Self {
    let t = max(0, elapsed / step)
    switch t {
    case ..<1: return .init(glyph: .download, fraction: 1 - t)
    case ..<2: return .init(glyph: .checkmark, fraction: t - 1)
    // A short hold lets the completed check read before tracing back.
    case ..<5: return .init(glyph: .checkmark)
    case ..<6: return .init(glyph: .checkmark, fraction: 6 - t)
    case ..<7: return .init(glyph: .download, fraction: t - 6)
    default: return .init()
    }
  }
}

/// Draw the visible circle and arrow directly, without resampling an SF Symbol
/// canvas or inheriting its typographic baseline. Both share the glass center.
private final class RadiusNativeDownloadsImageCell: NSButtonCell {
  var trace = RadiusNativeDownloadIconTrace()
  override func imageRect(forBounds bounds: NSRect) -> NSRect {
    CGRect(x: bounds.midX - 8, y: bounds.midY - 8, width: 16, height: 16)
  }

  override func drawImage(_ image: NSImage, withFrame frame: NSRect, in controlView: NSView) {
    let rect = imageRect(forBounds: controlView.bounds)
    let tint = (controlView as? NSButton)?.contentTintColor ?? .controlTextColor
    tint.setStroke()
    // Express the arrow in top-down coordinates in either view orientation.
    func point(_ x: CGFloat, _ y: CGFloat) -> NSPoint {
      NSPoint(x: rect.minX + x, y: controlView.isFlipped ? rect.minY + y : rect.maxY - y)
    }
    let strokes: [[NSPoint]]
    if trace.glyph == .checkmark {
      strokes = [[point(3.5, 8), point(7, 11.5), point(12.5, 4.5)]]
    } else {
      let ring = (0...64).map { index -> NSPoint in
        let angle = Double(index) / 64 * 2 * .pi - .pi / 2
        return point(8 + 7.25 * cos(angle), 8 + 7.25 * sin(angle))
      }
      strokes = [ring, [point(8, 4.5), point(8, 11.5)],
        [point(5, 8.5), point(8, 11.5), point(11, 8.5)]]
    }
    func length(_ a: NSPoint, _ b: NSPoint) -> Double { hypot(b.x - a.x, b.y - a.y) }
    let total = strokes.reduce(0.0) { sum, stroke in
      sum + zip(stroke, stroke.dropFirst()).reduce(0.0) { $0 + length($1.0, $1.1) }
    }
    var remaining = total * trace.fraction
    let ink = NSBezierPath()
    ink.lineWidth = 1.5
    ink.lineCapStyle = .round
    ink.lineJoinStyle = .round
    for stroke in strokes {
      guard let first = stroke.first, remaining > 0 else { break }
      ink.move(to: first)
      for (a, b) in zip(stroke, stroke.dropFirst()) {
        let segment = length(a, b)
        let portion = min(1, remaining / max(0.001, segment))
        ink.line(to: NSPoint(x: a.x + (b.x - a.x) * portion, y: a.y + (b.y - a.y) * portion))
        remaining -= segment
        if remaining <= 0 { break }
      }
    }
    ink.stroke()
  }
}

@MainActor
final class RadiusNativeDownloadsControlView: NSView {
  var onOpen: (() -> Void)?
  private let button = RadiusNativeDownloadsButton(frame: .zero)
  private let glass = RadiusNativeGlassEffectView(placement: .overlay)
  private let frostView = RadiusNativeDownloadFrostView(frame: .zero)
  private let progressFillLayer = CAGradientLayer()
  private let waveMask = CAShapeLayer()
  private let backWave = CAShapeLayer()
  private let particlesLayer = CALayer()
  private let particlesMask = CAShapeLayer()
  private let particles = (0..<7).map { _ in CAShapeLayer() }
  private let splashLayer = CALayer()
  private let splashParticles = (0..<12).map { _ in CAShapeLayer() }
  private var droplets: [RadiusNativeDownloadDroplet] = []
  private var particleTime: Double = 0
  private var presentation = RadiusNativeDownloadsPresentation()
  private var dark = false
  private var reducedMotion = false
  private var water = RadiusNativeDownloadWaterMotion()
  private var slosh = RadiusNativeDownloadSloshMotion()
  private var drainElapsed: Double = 0
  private var drainStart: Double = 0
  private var displayDriver: RadiusNativeDisplayDriver?
  private var lastFrameTime: CFTimeInterval = 0
  private var iconTraceElapsed: Double?
  // Matches the renderer's completion phase. Continuous water motion is
  // intentionally longer than the shared 80ms tap-feedback duration.
  private static let drainDuration: Double = 0.48
  private var isDraining = false
  private var showsWater: Bool {
    presentation.visible && (presentation.showProgress
      || (isDraining && drainElapsed < Self.drainDuration && !reducedMotion))
  }

  override var isFlipped: Bool { true }

  override init(frame frameRect: NSRect) {
    super.init(frame: frameRect)
    wantsLayer = true
    glass.identifier = .init("radius.native-shell.downloads-glass")
    addSubview(glass)
    frostView.wantsLayer = true
    frostView.layer?.masksToBounds = true
    frostView.setAccessibilityHidden(true)
    addSubview(frostView)
    button.isBordered = false
    button.imagePosition = .imageOnly
    button.imageScaling = .scaleProportionallyDown
    button.focusRingType = .exterior
    button.image = NSImage(systemSymbolName: "arrow.down.circle", accessibilityDescription: "Downloads")?
      .withSymbolConfiguration(.init(pointSize: 16, weight: .regular))
    button.image?.isTemplate = true
    button.target = self
    button.action = #selector(openDownloads)
    button.toolTip = "Downloads"
    button.setAccessibilityLabel("Downloads")
    button.setAccessibilityIdentifier("radius.native-shell.downloads")
    addSubview(button)
    progressFillLayer.startPoint = CGPoint(x: 0.5, y: 0)
    progressFillLayer.endPoint = CGPoint(x: 0.5, y: 1)
    progressFillLayer.locations = [0, 0.18, 0.48, 1]
    progressFillLayer.shadowRadius = 4
    progressFillLayer.shadowOffset = .zero
    progressFillLayer.mask = waveMask
    frostView.layer?.addSublayer(backWave)
    frostView.layer?.addSublayer(progressFillLayer)
    particlesLayer.mask = particlesMask
    for particle in particles { particlesLayer.addSublayer(particle) }
    frostView.layer?.addSublayer(particlesLayer)
    // Splashes can clear the water surface, but the rounded glass still clips
    // them. Keep them below the icon and outside the submerged-particle mask.
    for particle in splashParticles { splashLayer.addSublayer(particle) }
    frostView.layer?.addSublayer(splashLayer)
    updateAppearance()
    NSWorkspace.shared.notificationCenter.addObserver(self,
      selector: #selector(accessibilityChanged),
      name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
  }

  @objc private func accessibilityChanged() { update(presentation: presentation, dark: dark) }

  required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

  override func layout() {
    super.layout()
    CATransaction.begin(); CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    button.frame = bounds
    let radius = RadiusNativeNavigationChromeGeometry.controlCornerRadius
    button.layer?.cornerRadius = radius
    glass.setControlFrame(bounds); glass.setCornerRadius(radius)
    frostView.frame = bounds; frostView.layer?.cornerRadius = radius
    progressFillLayer.frame = bounds
    waveMask.frame = bounds; backWave.frame = bounds
    particlesLayer.frame = bounds; particlesMask.frame = bounds
    splashLayer.frame = bounds
    renderWater()
  }

  func update(presentation: RadiusNativeDownloadsPresentation, dark: Bool, reducedMotion: Bool? = nil) {
    let previous = self.presentation
    let wasDraining = isDraining
    self.presentation = presentation
    self.dark = dark
    self.reducedMotion = reducedMotion ?? NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    if presentation.showProgress || !presentation.visible || self.reducedMotion {
      isDraining = false
    } else if presentation.shimmering {
      isDraining = true
      if !wasDraining { drainStart = 1; drainElapsed = 0 }
    }
    if self.reducedMotion || !presentation.visible || presentation.showProgress {
      iconTraceElapsed = nil
    } else if isDraining && !wasDraining {
      iconTraceElapsed = 0
    }
    updateIconTrace()
    let target = presentation.progressCompletionMs > 0 ? 1 : presentation.progress
    if self.reducedMotion || !presentation.visible || !showsWater {
      droplets.removeAll()
      water.reset(to: presentation.showProgress ? target : 0)
    } else if !isDraining {
      if wasDraining || !previous.showProgress
        || (previous.progressCompletionMs > 0 && presentation.progressCompletionMs <= 0) {
        // A newly visible fill starts at the bottom, even when the first
        // progress report already contains bytes. Let the normal spring rise.
        let startsEmpty = !previous.showProgress && (!wasDraining || drainElapsed >= Self.drainDuration)
        water.reset(to: startsEmpty ? 0 : presentation.progress)
        slosh.begin()
        droplets.removeAll()
      }
      // Do not restart a curve or zero velocity for each progress report.
      water.target = target
    }
    if !isDraining { progressFillLayer.removeAnimation(forKey: "drain") }
    isHidden = !presentation.visible
    frostView.isHidden = !showsWater
    button.setAccessibilityValue(presentation.showProgress
      ? "\(Int((presentation.progress * 100).rounded())) percent" : nil)
    updateAppearance()
    needsLayout = true; layoutSubtreeIfNeeded()
    reconcileDisplayDriver()
  }

  override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); reconcileDisplayDriver() }
  override func viewDidHide() { super.viewDidHide(); stopDisplayDriver() }
  override func viewDidUnhide() { super.viewDidUnhide(); reconcileDisplayDriver() }

  private func reconcileDisplayDriver() {
    guard window != nil, !isHiddenOrHasHiddenAncestor, presentation.visible, !reducedMotion,
      showsWater || iconTraceElapsed != nil else { stopDisplayDriver(); return }
    guard displayDriver == nil else { return }
    lastFrameTime = CACurrentMediaTime()
    displayDriver = RadiusNativeDisplayDriver(view: self) { [weak self] in
      guard let self else { return }
      let now = CACurrentMediaTime()
      self.advanceWater(by: now - self.lastFrameTime)
      self.lastFrameTime = now
    }
  }

  private func stopDisplayDriver() { displayDriver?.stop(); displayDriver = nil }

  private func advanceWater(by delta: Double) {
    guard !reducedMotion, showsWater || iconTraceElapsed != nil else { return }
    let dt = max(0, delta)
    var drainDelta = dt
    if let elapsed = iconTraceElapsed {
      let remainingTrace = max(0, RadiusNativeDownloadIconTrace.duration - elapsed)
      // Finish filling smoothly, then hold a full cup throughout the entire
      // checkmark/return trace. Only leftover time may advance the drain.
      water.target = 1
      water.advance(by: min(dt, remainingTrace))
      if water.level >= 0.999 || dt >= remainingTrace { water.reset(to: 1) }
      drainDelta = max(0, dt - remainingTrace)
      let next = elapsed + dt
      iconTraceElapsed = next < RadiusNativeDownloadIconTrace.duration ? next : nil
      updateIconTrace()
    }
    guard showsWater else {
      if iconTraceElapsed == nil { stopDisplayDriver() }
      return
    }
    particleTime += dt
    if isDraining {
      if iconTraceElapsed == nil {
        drainElapsed = min(Self.drainDuration, drainElapsed + drainDelta)
        let t = drainElapsed / Self.drainDuration
        // Drain at a steady speed after the icon finishes, independently of
        // the renderer's shorter completion flag.
        water.reset(to: drainStart * (1 - t))
        if drainElapsed >= Self.drainDuration {
          frostView.isHidden = true
          stopDisplayDriver()
        }
      }
    } else { water.advance(by: dt) }
    slosh.advance(by: dt, depth: water.level, inflow: isDraining ? 0 : water.velocity)
    advanceSplashes(by: dt)
    renderWater()
  }

  private func updateIconTrace() {
    let trace: RadiusNativeDownloadIconTrace
    if reducedMotion {
      trace = .init(glyph: presentation.shimmering && !presentation.showProgress ? .checkmark : .download)
    } else {
      trace = iconTraceElapsed.map(RadiusNativeDownloadIconTrace.completion(at:)) ?? .init()
    }
    (button.cell as? RadiusNativeDownloadsImageCell)?.trace = trace
    button.needsDisplay = true
  }

  private func waterSurface(at fraction: Double) -> Double {
    let level = min(1, max(0, water.level))
    let envelope = min(1, min(level, 1 - level) * bounds.height
      / RadiusNativeDownloadSloshMotion.maximumSurfaceDisplacement)
    return bounds.height * (1 - level) + envelope * slosh.offset(at: fraction)
  }

  private func advanceSplashes(by delta: Double) {
    guard showsWater else { droplets.removeAll(); return }
    for index in droplets.indices { droplets[index].advance(by: delta) }
    droplets.removeAll { droplet in
      droplet.age > 0.65 || droplet.position.x < droplet.radius
        || droplet.position.x > bounds.width - droplet.radius
        || (droplet.velocity.dy > 0 && droplet.position.y >= waterSurface(
          at: droplet.position.x / max(1, bounds.width)))
    }
    guard !isDraining, let wall = slosh.splashWall, water.level > 0.08,
      water.level < 0.92, droplets.count <= splashParticles.count - 3 else { return }
    for index in 0..<3 {
      let x = wall == 0 ? 2.5 + Double(index) * 0.7 : bounds.width - 2.5 - Double(index) * 0.7
      let surface = waterSurface(at: x / max(1, bounds.width))
      let rise = min(5.5, surface - 1.8) * (1 - Double(index) * 0.16)
      guard rise > 0.6 else { continue }
      droplets.append(.init(position: CGPoint(x: x, y: surface - 0.3),
        velocity: CGVector(dx: (wall == 0 ? 1 : -1) * (7 + Double(index) * 4),
          dy: -sqrt(320 * rise)), radius: index == 0 ? 0.85 : 0.6))
    }
  }

  private func wavePath(trailing: Bool) -> CGPath {
    let path = CGMutablePath()
    let level = CGFloat(min(1, max(0, water.level)))
    let surface = bounds.height * (1 - level)
    // Flatten near empty/full so water cannot slosh beyond its true endpoints.
    let envelope = reducedMotion ? 0 : min(1, min(level, 1 - level) * bounds.height
      / RadiusNativeDownloadSloshMotion.maximumSurfaceDisplacement)
    func surfaceY(_ x: CGFloat) -> CGFloat {
      surface + envelope * CGFloat(slosh.offset(at: Double(x / max(1, bounds.width)), trailing: trailing))
    }
    func curl(at wall: Double) -> (width: CGFloat, lift: CGFloat) {
      let strength = reducedMotion ? 0 : CGFloat(slosh.wallCurlStrength(at: wall)) * envelope * (trailing ? 1.12 : 1)
      let lift = min(4.5 * strength, max(0, (surfaceY(bounds.width * wall) - 0.6) / 1.35))
      return (min(6.4, bounds.width * 0.23) * strength, lift)
    }
    let left = curl(at: 0)
    let right = curl(at: 1)
    let leftY = surfaceY(0)
    let rightY = surfaceY(bounds.width)
    path.move(to: CGPoint(x: 0, y: bounds.height))
    path.addLine(to: CGPoint(x: 0, y: leftY - left.lift * 0.65))
    // Run up the wall, turn inward, then tuck the lip back into the body.
    // The crest's height and incoming momentum continuously shape the curl.
    path.addCurve(to: CGPoint(x: left.width * 0.88, y: leftY - left.lift),
      control1: CGPoint(x: 0, y: leftY - left.lift * 1.3),
      control2: CGPoint(x: left.width * 0.76, y: leftY - left.lift * 1.32))
    path.addCurve(to: CGPoint(x: left.width * 0.45, y: leftY - left.lift * 0.28),
      control1: CGPoint(x: left.width, y: leftY - left.lift * 0.68),
      control2: CGPoint(x: left.width * 0.84, y: leftY - left.lift * 0.28))
    path.addCurve(to: CGPoint(x: left.width, y: surfaceY(left.width)),
      control1: CGPoint(x: left.width * 0.12, y: leftY - left.lift * 0.28),
      control2: CGPoint(x: left.width * 0.65, y: surfaceY(left.width)))
    for i in 0...32 {
      let x = left.width + (bounds.width - left.width - right.width) * CGFloat(i) / 32
      path.addLine(to: CGPoint(x: x, y: surfaceY(x)))
    }
    let w = bounds.width
    path.addCurve(to: CGPoint(x: w - right.width * 0.45, y: rightY - right.lift * 0.28),
      control1: CGPoint(x: w - right.width * 0.65, y: surfaceY(w - right.width)),
      control2: CGPoint(x: w - right.width * 0.12, y: rightY - right.lift * 0.28))
    path.addCurve(to: CGPoint(x: w - right.width * 0.88, y: rightY - right.lift),
      control1: CGPoint(x: w - right.width * 0.84, y: rightY - right.lift * 0.28),
      control2: CGPoint(x: w - right.width, y: rightY - right.lift * 0.68))
    path.addCurve(to: CGPoint(x: w, y: rightY - right.lift * 0.65),
      control1: CGPoint(x: w - right.width * 0.76, y: rightY - right.lift * 1.32),
      control2: CGPoint(x: w, y: rightY - right.lift * 1.3))
    path.addLine(to: CGPoint(x: bounds.width, y: bounds.height))
    path.closeSubpath()
    return path
  }

  private func renderWater() {
    CATransaction.begin(); CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    waveMask.path = wavePath(trailing: false)
    backWave.path = wavePath(trailing: true)
    particlesMask.path = waveMask.path
    particlesLayer.isHidden = reducedMotion || !showsWater
    splashLayer.isHidden = reducedMotion || !showsWater
    for (index, particle) in splashParticles.enumerated() {
      guard index < droplets.count else { particle.isHidden = true; continue }
      let droplet = droplets[index]
      particle.isHidden = false
      particle.path = CGPath(ellipseIn: CGRect(x: droplet.position.x - droplet.radius,
        y: droplet.position.y - droplet.radius, width: 2 * droplet.radius,
        height: 2 * droplet.radius), transform: nil)
      particle.opacity = Float(min(1, droplet.age / 0.025) * min(1, (0.65 - droplet.age) / 0.1))
    }
    let level = min(1, max(0, water.level))
    let envelope = min(1, min(level, 1 - level) * bounds.height
      / RadiusNativeDownloadSloshMotion.maximumSurfaceDisplacement)
    for (index, particle) in particles.enumerated() {
      let seed = Double(index)
      let fraction = 0.12 + (seed * 0.137).truncatingRemainder(dividingBy: 0.76)
      let life = (seed * 0.271 + particleTime * (0.12 + seed * 0.009))
        .truncatingRemainder(dividingBy: 1)
      let x = bounds.width * fraction + slosh.particleDrift(at: fraction)
      let surface = bounds.height * (1 - level) + envelope * slosh.offset(at: fraction)
      let y = bounds.height - max(0, bounds.height - surface) * life
      let radius = index.isMultiple(of: 3) ? 0.65 : 0.4
      particle.path = CGPath(ellipseIn: CGRect(x: x - radius, y: y - radius,
        width: 2 * radius, height: 2 * radius), transform: nil)
      // Fade at birth and near the surface so recycling never pops or spills.
      particle.opacity = Float(min(1, min(life, 1 - life) * 7) * min(1, level * 8))
    }
  }

  private func updateAppearance() {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    let foreground = dark ? NSColor.white : NSColor.black
    let appearanceName: NSAppearance.Name = dark ? .darkAqua : .aqua
    if button.appearance?.name != appearanceName {
      button.appearance = NSAppearance(named: appearanceName)
    }
    button.contentTintColor = foreground.withAlphaComponent(0.72)
    button.update(dark: dark, surface: .toolbar)
    glass.updateControlAppearance(dark: dark)
    progressFillLayer.colors = [
      NSColor(srgbRed: 0.68, green: 0.91, blue: 1, alpha: dark ? 0.18 : 0.12).cgColor,
      NSColor(srgbRed: 0.40, green: 0.78, blue: 1, alpha: dark ? 0.48 : 0.38).cgColor,
      NSColor(srgbRed: 0.12, green: 0.57, blue: 1, alpha: dark ? 0.40 : 0.30).cgColor,
      NSColor(srgbRed: 0.06, green: 0.40, blue: 0.94, alpha: dark ? 0.30 : 0.22).cgColor,
    ]
    backWave.fillColor = NSColor(srgbRed: 0.36, green: 0.75, blue: 1, alpha: dark ? 0.14 : 0.10).cgColor
    for (index, particle) in particles.enumerated() {
      particle.fillColor = NSColor.white.withAlphaComponent(index.isMultiple(of: 3) ? 0.14 : 0.50).cgColor
      particle.strokeColor = NSColor.white.withAlphaComponent(0.48).cgColor
      particle.lineWidth = index.isMultiple(of: 3) ? 0.4 : 0
    }
    for particle in splashParticles {
      particle.fillColor = NSColor(srgbRed: 0.25, green: 0.67, blue: 1, alpha: 0.72).cgColor
      particle.strokeColor = NSColor.white.withAlphaComponent(0.6).cgColor
      particle.lineWidth = 0.35
    }
    progressFillLayer.shadowColor = NSColor(srgbRed: 0.12, green: 0.65, blue: 1, alpha: 1).cgColor
    progressFillLayer.shadowOpacity = dark ? 0.45 : 0.32
  }

  var debugProgressFrame: CGRect {
    CGRect(x: 0, y: bounds.height * (1 - water.level), width: bounds.width, height: bounds.height * water.level)
  }
  var debugProgressTrackFrame: CGRect { frostView.frame }
  var debugProgressAnchorPoint: CGPoint { CGPoint(x: 0.5, y: 1) }
  var debugIconFrame: CGRect { button.convert(button.cell?.imageRect(forBounds: button.bounds) ?? .zero, to: self) }
  var debugProgressGradientColors: [CGColor] { progressFillLayer.colors as? [CGColor] ?? [] }
  var debugProgressCornerRadius: CGFloat { frostView.layer?.cornerRadius ?? 0 }
  var debugProgressShadowOpacity: Float { progressFillLayer.shadowOpacity }
  var debugWavePath: CGPath? { waveMask.path }
  var debugWaterVelocity: Double { water.velocity }
  var debugDisplayDriverRunning: Bool { displayDriver != nil }
  var debugSplashPositions: [CGPoint] { droplets.map(\.position) }
  var debugIconTrace: RadiusNativeDownloadIconTrace {
    (button.cell as? RadiusNativeDownloadsImageCell)?.trace ?? .init()
  }
  func debugAdvanceWater(by delta: Double) { advanceWater(by: delta) }
  var debugAccessibilityIdentifier: String? { button.accessibilityIdentifier() }
  var debugAccessibilityValue: String? { button.accessibilityValue() as? String }
  func debugPerformOpen() { if !isHidden { openDownloads() } }
  @objc private func openDownloads() { onOpen?() }
}
