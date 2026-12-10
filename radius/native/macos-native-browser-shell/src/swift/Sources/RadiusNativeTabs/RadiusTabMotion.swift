import AppKit
import Motion
import QuartzCore

@MainActor
final class RadiusFrameSpring {
  private weak var view: NSView?
  private let animation: SpringAnimation<CGRect>

  func owns(_ view: NSView) -> Bool { self.view === view }

  init(view: NSView, configuration: RadiusNativeMotionConfiguration) {
    self.view = view
    animation = SpringAnimation(initialValue: view.frame, environment: view)
    animation.configure(
      response: configuration.springResponse,
      dampingRatio: configuration.springDampingRatio
    )
    animation.resolvingEpsilon = 0.1
    animation.onValueChanged(disableActions: true) { [weak view] frame in
      view?.frame = frame
    }
  }

  func retarget(
    to frame: CGRect,
    velocity: CGRect = .zero,
    configuration: RadiusNativeMotionConfiguration
  ) {
    guard let view else { return }
    animation.configure(
      response: configuration.springResponse,
      dampingRatio: configuration.springDampingRatio
    )
    if configuration.reducedMotion || view.window == nil {
      if animation.enabled { animation.stop() }
      animation.updateValue(to: frame)
      view.frame = frame
      return
    }
    if !animation.enabled {
      animation.updateValue(to: view.frame)
      animation.velocity = velocity
    }
    animation.toValue = frame
    animation.start()
  }

  func stop(at frame: CGRect? = nil) {
    if animation.enabled { animation.stop() }
    if let frame {
      animation.updateValue(to: frame)
      view?.frame = frame
    }
  }
}

extension RadiusRowEasing {
  var bezier: Bezier<Double> {
    switch self {
    case .standard: Bezier<Double>(x1: 0.22, y1: 1, x2: 0.36, y2: 1)
    // Eases in and out: the first frames must not carry most of the travel,
    // or a one-chat folder reads as a pop rather than a drawer.
    case .disclosure: Bezier<Double>(x1: 0.4, y1: 0, x2: 0.2, y2: 1)
    }
  }
}

@MainActor
final class RadiusFrameEase {
  private weak var view: NSView?
  private let animation: BasicAnimation<Double>
  private var fromFrame: CGRect
  private var toFrame: CGRect
  private var completion: (() -> Void)?
  private var onProgress: ((Double) -> Void)?
  private let clock: RadiusRowAnimationClock
  private let tracksVerticalPointer: Bool
  private let tracksPointerCenter: Bool

  func owns(_ view: NSView) -> Bool { self.view === view }

  func isAnimating(to frame: CGRect) -> Bool {
    clock.contains(self) && toFrame.equalTo(motionFrame(frame))
  }

  func usesPointerTracking(vertical: Bool, center: Bool) -> Bool {
    tracksVerticalPointer == vertical && tracksPointerCenter == center
  }

  init(view: NSView, clock: RadiusRowAnimationClock? = nil, tracksVerticalPointer: Bool = false,
       tracksPointerCenter: Bool = false) {
    self.view = view
    self.clock = clock ?? RadiusRowAnimationClock()
    self.tracksVerticalPointer = tracksVerticalPointer
    self.tracksPointerCenter = tracksPointerCenter
    fromFrame = view.frame
    toFrame = view.frame
    animation = BasicAnimation(
      easingFunction: EasingFunction(
        bezier: RadiusRowEasing.standard.bezier
      ),
      environment: view
    )
    animation.resolvingEpsilon = 0.000000001
    animation.onValueChanged(disableActions: true) { [weak self] progress in
      guard let self, let view = self.view else { return }
      let fraction = CGFloat(progress)
      let width = self.fromFrame.width + (self.toFrame.width - self.fromFrame.width) * fraction
      let height = self.fromFrame.height + (self.toFrame.height - self.fromFrame.height) * fraction
      view.frame = CGRect(
        x: self.tracksPointerCenter ? view.frame.midX - width / 2
          : self.fromFrame.origin.x + (self.toFrame.origin.x - self.fromFrame.origin.x) * fraction,
        y: self.tracksPointerCenter ? view.frame.midY - height / 2
          : self.tracksVerticalPointer ? view.frame.minY
          : self.fromFrame.origin.y + (self.toFrame.origin.y - self.fromFrame.origin.y) * fraction,
        width: width,
        height: height
      )
      self.onProgress?(progress)
    }
    animation.completion = { [weak self] in self?.finish() }
  }

  private func motionFrame(_ frame: CGRect) -> CGRect {
    var frame = frame
    if tracksPointerCenter { frame.origin = .zero }
    else if tracksVerticalPointer { frame.origin.y = 0 }
    return frame
  }

  private func applyFrame(_ frame: CGRect) {
    guard let view else { return }
    var frame = frame
    if tracksPointerCenter {
      frame.origin = CGPoint(x: view.frame.midX - frame.width / 2, y: view.frame.midY - frame.height / 2)
    } else if tracksVerticalPointer { frame.origin.y = view.frame.minY }
    view.frame = frame
  }

  func retarget(
    to frame: CGRect,
    durationMilliseconds: Double,
    reducedMotion: Bool,
    easing: RadiusRowEasing = .standard,
    onProgress: ((Double) -> Void)? = nil,
    completion: (() -> Void)? = nil
  ) {
    guard let view else { return }
    let frame = motionFrame(frame)
    self.completion = completion
    self.onProgress = onProgress
    if reducedMotion || view.window == nil {
      clock.stop(self)
      fromFrame = frame
      toFrame = frame
      animation.updateValue(to: 1)
      applyFrame(frame)
      finish()
      return
    }
    if toFrame.equalTo(frame), clock.contains(self) {
      return
    }
    // A replica can already be aligned while its lift/shadow still needs to
    // settle. Appearance progress must receive the same bounded clock run.
    if onProgress == nil, toFrame.equalTo(frame), motionFrame(view.frame).equalTo(frame) {
      finish()
      return
    }
    let currentFrame = motionFrame(view.frame)
    clock.stop(self)
    fromFrame = currentFrame
    toFrame = frame
    animation.fromValue = 0
    animation.updateValue(to: 0)
    animation.toValue = 1
    animation.easingFunction = EasingFunction(bezier: easing.bezier)
    animation.duration = max(0, durationMilliseconds / 1_000)
    animation.reset()
    guard clock.start(self, view: view, tick: { [weak self] elapsed in
      self?.animation.tick(frame: AnimationFrame(elapsed))
    }) else { finish(); return }
  }

  private func finish() {
    clock.stop(self)
    // BasicAnimation can resolve inside its epsilon. End on the exact geometry
    // before publishing completion, with no implicit Core Animation tail.
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    applyFrame(toFrame)
    onProgress?(1)
    onProgress = nil
    CATransaction.commit()
    let callback = completion
    completion = nil
    callback?()
  }

  func stop(at frame: CGRect? = nil) {
    completion = nil
    onProgress = nil
    clock.stop(self)
    if let frame {
      fromFrame = motionFrame(frame)
      toFrame = motionFrame(frame)
      applyFrame(frame)
    }
  }
}

/// Bounded tab-row fade on the same clock/curve as its frame transition. Unlike
/// a spring this cannot overshoot negative opacity or outlive the 75 ms move.
@MainActor
final class RadiusRowOpacityEase {
  private weak var view: NSView?
  private let clock: RadiusRowAnimationClock
  private let animation: BasicAnimation<Double>
  private var start: CGFloat = 1
  private var target: CGFloat = 1
  private var completion: (() -> Void)?
  func owns(_ view: NSView) -> Bool { self.view === view }

  init(view: NSView, clock: RadiusRowAnimationClock) {
    self.view = view; self.clock = clock
    animation = BasicAnimation(easingFunction: EasingFunction(
      bezier: RadiusRowEasing.standard.bezier), environment: view)
    animation.resolvingEpsilon = 0.000000001
    animation.onValueChanged(disableActions: true) { [weak self] progress in
      guard let self else { return }
      self.view?.alphaValue = min(1, max(0, self.start + (self.target - self.start) * CGFloat(progress)))
    }
    animation.completion = { [weak self] in self?.finish() }
  }
  func isAnimating(to opacity: CGFloat) -> Bool {
    target == opacity && clock.contains(self)
  }

  func retarget(to target: CGFloat, durationMilliseconds: Double, animated: Bool,
                easing: RadiusRowEasing = .standard, completion: (() -> Void)?) {
    guard let view else { return }
    self.completion = completion
    if animated, self.target == target, clock.contains(self) { return }
    clock.stop(self)
    self.start = min(1, max(0, view.alphaValue)); self.target = target
    guard animated, view.window != nil, self.start != target else { finish(); return }
    animation.fromValue = 0; animation.toValue = 1
    animation.easingFunction = EasingFunction(bezier: easing.bezier)
    animation.duration = max(0, durationMilliseconds / 1_000); animation.reset()
    guard clock.start(self, view: view, tick: { [weak self] elapsed in
      self?.animation.tick(frame: AnimationFrame(elapsed))
    }) else { finish(); return }
  }
  private func finish() {
    clock.stop(self)
    view?.alphaValue = target
    let callback = completion; completion = nil; callback?()
  }
  func stop() { clock.stop(self); completion = nil }
}

@MainActor
final class RadiusScalarSpring {
  private let animation: SpringAnimation<CGFloat>
  private weak var viewEnvironment: NSView?
  private var completion: (() -> Void)?

  func owns(_ view: NSView) -> Bool { viewEnvironment === view }

  init(
    initialValue: CGFloat,
    environment: AnimationEnvironment,
    configuration: RadiusNativeMotionConfiguration,
    onValueChanged: @escaping (CGFloat) -> Void
  ) {
    viewEnvironment = environment as? NSView
    animation = SpringAnimation(initialValue: initialValue, environment: environment)
    animation.configure(
      response: configuration.springResponse,
      dampingRatio: configuration.springDampingRatio
    )
    animation.resolvingEpsilon = 0.001
    animation.onValueChanged(disableActions: true, onValueChanged)
    animation.completion = { [weak self] in self?.finish() }
  }

  func retarget(
    currentValue: CGFloat,
    to value: CGFloat,
    velocity: CGFloat = 0,
    configuration: RadiusNativeMotionConfiguration,
    completion: (() -> Void)? = nil
  ) {
    self.completion = completion
    animation.configure(
      response: configuration.springResponse,
      dampingRatio: configuration.springDampingRatio
    )
    if configuration.reducedMotion || viewEnvironment?.window == nil {
      if animation.enabled { animation.stop() }
      animation.updateValue(to: value, postValueChanged: true)
      finish()
      return
    }
    if animation.enabled && animation.toValue == value { return }
    if !animation.enabled {
      animation.updateValue(to: currentValue)
      animation.velocity = velocity
    }
    animation.toValue = value
    if animation.hasResolved() {
      if animation.enabled { animation.stop() }
      animation.updateValue(to: value, postValueChanged: true)
      finish()
      return
    }
    animation.start()
  }

  private func finish() {
    let callback = completion
    completion = nil
    callback?()
  }

  func stop() {
    completion = nil
    if animation.enabled { animation.stop() }
  }
}

@MainActor
final class RadiusTabMotionCoordinator {
  private let rowClock: RadiusRowAnimationClock
  private var frameSprings: [String: RadiusFrameSpring] = [:]
  private var frameEasings: [String: RadiusFrameEase] = [:]
  private var drawerMotions: [String: RadiusSidebarDrawerMotion] = [:]
  private var opacitySprings: [String: RadiusScalarSpring] = [:]
  private var rowOpacityEasings: [String: RadiusRowOpacityEase] = [:]

  init(rowClock: RadiusRowAnimationClock? = nil) {
    self.rowClock = rowClock ?? RadiusRowAnimationClock()
  }

  /// Runs after each row-clock tick, once every eased row has moved.
  var afterRowClockAdvance: (() -> Void)? {
    get { rowClock.afterAdvance }
    set { rowClock.afterAdvance = newValue }
  }
  var hasActiveRowMotion: Bool { rowClock.activeCount > 0 }

  func setOpacityEased(_ opacity: CGFloat, for view: NSView, key: String,
                       animated: Bool, durationMilliseconds: Double,
                       configuration: RadiusNativeMotionConfiguration,
                       preserveActiveAnimation: Bool = false,
                       completion: (() -> Void)? = nil) {
    view.wantsLayer = true
    opacitySprings.removeValue(forKey: key)?.stop()
    if rowOpacityEasings[key]?.owns(view) == false {
      rowOpacityEasings.removeValue(forKey: key)?.stop()
    }
    if preserveActiveAnimation && !configuration.reducedMotion && view.window != nil,
      rowOpacityEasings[key]?.isAnimating(to: opacity) == true { return }
    let easing = rowOpacityEasings[key] ?? RadiusRowOpacityEase(view: view, clock: rowClock)
    rowOpacityEasings[key] = easing
    easing.retarget(to: opacity, durationMilliseconds: durationMilliseconds,
      animated: animated && !configuration.reducedMotion, easing: configuration.rowEasing,
      completion: completion)
  }

  func setFrame(
    _ frame: CGRect,
    for view: NSView,
    key: String,
    animated: Bool,
    configuration: RadiusNativeMotionConfiguration,
    initialFrame: CGRect? = nil,
    velocity: CGRect = .zero
  ) {
    frameEasings.removeValue(forKey: key)?.stop()
    if frameSprings[key]?.owns(view) == false {
      frameSprings.removeValue(forKey: key)?.stop()
    }
    if let initialFrame, frameSprings[key] == nil {
      view.frame = initialFrame
    }
    guard animated && !configuration.reducedMotion && view.window != nil else {
      frameSprings[key]?.stop(at: frame)
      view.frame = frame
      return
    }
    let spring = frameSprings[key] ?? RadiusFrameSpring(view: view, configuration: configuration)
    frameSprings[key] = spring
    spring.retarget(to: frame, velocity: velocity, configuration: configuration)
  }

  func setFrameEased(
    _ frame: CGRect,
    for view: NSView,
    key: String,
    animated: Bool,
    durationMilliseconds: Double,
    configuration: RadiusNativeMotionConfiguration,
    initialFrame: CGRect? = nil,
    preserveActiveAnimation: Bool = false,
    tracksVerticalPointer: Bool = false,
    tracksPointerCenter: Bool = false,
    onProgress: ((Double) -> Void)? = nil,
    completion: (() -> Void)? = nil
  ) {
    if frameEasings[key]?.owns(view) == false
      || frameEasings[key]?.usesPointerTracking(vertical: tracksVerticalPointer, center: tracksPointerCenter) == false {
      frameEasings.removeValue(forKey: key)?.stop()
    }
    // A layout "hold" is not a request to finish the animation. Metadata and
    // unanimated chrome updates can arrive between any two display-link ticks.
    if preserveActiveAnimation && !configuration.reducedMotion && view.window != nil,
      frameEasings[key]?.isAnimating(to: frame) == true { return }
    frameSprings.removeValue(forKey: key)?.stop()
    if let initialFrame, frameEasings[key] == nil {
      view.frame = initialFrame
    }
    guard animated && !configuration.reducedMotion && view.window != nil else {
      frameEasings[key]?.stop(at: frame)
      view.frame = frame
      onProgress?(1)
      completion?()
      return
    }
    let easing = frameEasings[key] ?? RadiusFrameEase(view: view, clock: rowClock,
      tracksVerticalPointer: tracksVerticalPointer, tracksPointerCenter: tracksPointerCenter)
    frameEasings[key] = easing
    easing.retarget(
      to: frame,
      durationMilliseconds: durationMilliseconds,
      reducedMotion: configuration.reducedMotion,
      easing: configuration.rowEasing,
      onProgress: onProgress,
      completion: completion
    )
  }

  func setSidebarFrame(_ frame: CGRect, for view: NSView, key: String, animated: Bool,
    configuration: RadiusNativeMotionConfiguration, preserveActiveAnimation: Bool,
    completion: (() -> Void)? = nil) {
    if drawerMotions[key]?.owns(view) == false { drawerMotions.removeValue(forKey: key)?.stop() }
    let drawer = drawerMotions[key] ?? RadiusSidebarDrawerMotion(view: view, clock: rowClock)
    drawerMotions[key] = drawer
    drawer.retarget(to: frame, animated: animated, preserveActiveAnimation: preserveActiveAnimation,
      configuration: configuration, completion: completion)
  }

  func hasFrameAnimation(key: String) -> Bool {
    (drawerMotions[key]?.isAnimating ?? false) || (frameEasings[key].map { rowClock.contains($0) } ?? false)
  }

  func setOpacity(
    _ opacity: CGFloat,
    for view: NSView,
    key: String,
    animated: Bool,
    configuration: RadiusNativeMotionConfiguration,
    completion: (() -> Void)? = nil
  ) {
    view.wantsLayer = true
    rowOpacityEasings.removeValue(forKey: key)?.stop()
    if opacitySprings[key]?.owns(view) == false {
      opacitySprings.removeValue(forKey: key)?.stop()
    }
    guard animated && !configuration.reducedMotion && view.window != nil else {
      opacitySprings[key]?.stop()
      view.alphaValue = opacity
      completion?()
      return
    }
    let spring = opacitySprings[key] ?? RadiusScalarSpring(
      initialValue: view.alphaValue,
      environment: view,
      configuration: configuration
    ) { [weak view] value in
      view?.alphaValue = value
    }
    opacitySprings[key] = spring
    spring.retarget(
      currentValue: view.alphaValue,
      to: opacity,
      configuration: configuration,
      completion: completion
    )
  }

  /// The view survived a native layout-ID change. Move its existing drivers
  /// without stopping their clocks, so an in-flight reflow is not restarted.
  func renameKey(from: String, to: String) {
    guard from != to else { return }
    remove(key: to)
    drawerMotions[to] = drawerMotions.removeValue(forKey: from)
    frameSprings[to] = frameSprings.removeValue(forKey: from)
    frameEasings[to] = frameEasings.removeValue(forKey: from)
    opacitySprings[to] = opacitySprings.removeValue(forKey: from)
    rowOpacityEasings[to] = rowOpacityEasings.removeValue(forKey: from)
  }

  func remove(key: String) {
    drawerMotions.removeValue(forKey: key)?.stop()
    rowOpacityEasings.removeValue(forKey: key)?.stop()
    frameSprings.removeValue(forKey: key)?.stop()
    frameEasings.removeValue(forKey: key)?.stop()
    opacitySprings.removeValue(forKey: key)?.stop()
  }

  func stopFrame(key: String, at frame: CGRect? = nil) {
    drawerMotions[key]?.stop(at: frame)
    frameSprings[key]?.stop(at: frame)
    frameEasings[key]?.stop(at: frame)
  }

  func removeAll() {
    for drawer in drawerMotions.values { drawer.stop() }
    drawerMotions.removeAll()
    for easing in rowOpacityEasings.values { easing.stop() }
    rowOpacityEasings.removeAll()
    for spring in frameSprings.values { spring.stop() }
    for easing in frameEasings.values { easing.stop() }
    for spring in opacitySprings.values { spring.stop() }
    frameSprings.removeAll()
    frameEasings.removeAll()
    opacitySprings.removeAll()
  }
}

extension RadiusTabMotionCoordinator: RadiusTabRowMotionDriving {
  func canAnimateRow(_ view: NSView) -> Bool { view.window != nil }

  func positionRow(_ view: NSView, id: String, frame: CGRect, initialFrame: CGRect?,
                   animated: Bool, durationMilliseconds: Double,
                   configuration: RadiusNativeMotionConfiguration,
                   preserveActiveAnimation: Bool, completion: (() -> Void)?) {
    setFrameEased(frame, for: view, key: id, animated: animated,
      durationMilliseconds: durationMilliseconds, configuration: configuration,
      initialFrame: initialFrame, preserveActiveAnimation: preserveActiveAnimation,
      completion: completion)
  }

  func fadeRow(_ view: NSView, id: String, opacity: CGFloat, animated: Bool,
               configuration: RadiusNativeMotionConfiguration, durationMilliseconds: Double?, completion: (() -> Void)?) {
    if let durationMilliseconds {
      let key = "opacity:\(id)"
      opacitySprings.removeValue(forKey: key)?.stop()
      if rowOpacityEasings[key]?.owns(view) == false { rowOpacityEasings.removeValue(forKey: key)?.stop() }
      let easing = rowOpacityEasings[key] ?? RadiusRowOpacityEase(view: view, clock: rowClock)
      rowOpacityEasings[key] = easing
      easing.retarget(to: opacity, durationMilliseconds: durationMilliseconds,
        animated: animated && !configuration.reducedMotion, easing: configuration.rowEasing,
      completion: completion)
      return
    }
    setOpacity(opacity, for: view, key: "opacity:\(id)", animated: animated,
      configuration: configuration, completion: completion)
  }
}
