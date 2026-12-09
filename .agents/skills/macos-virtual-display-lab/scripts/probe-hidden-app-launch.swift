import AppKit
import ApplicationServices
import CoreGraphics
import CoreMedia
import Darwin
import Foundation
import ScreenCaptureKit

enum ProbeError: Error, CustomStringConvertible {
  case message(String)

  var description: String {
    switch self {
    case .message(let message): return message
    }
  }
}

func axValue<T>(_ element: AXUIElement, attribute: CFString, as type: T.Type) -> T? {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, attribute, &value) == .success else {
    return nil
  }
  return value as? T
}

func standardWindows(processID: pid_t) -> [AXUIElement] {
  let application = AXUIElementCreateApplication(processID)
  let windows = axValue(
    application,
    attribute: kAXWindowsAttribute as CFString,
    as: [AXUIElement].self
  ) ?? []
  return windows.filter {
    axValue($0, attribute: kAXRoleAttribute as CFString, as: String.self) ==
      (kAXWindowRole as String)
  }
}

func setWindowPosition(_ window: AXUIElement, position: CGPoint) -> Bool {
  var position = position
  guard let value = AXValueCreate(.cgPoint, &position) else { return false }
  return AXUIElementSetAttributeValue(
    window,
    kAXPositionAttribute as CFString,
    value
  ) == .success
}

func windowSize(_ window: AXUIElement) -> CGSize? {
  guard
    let value = axValue(
      window,
      attribute: kAXSizeAttribute as CFString,
      as: AXValue.self
    ),
    AXValueGetType(value) == .cgSize
  else {
    return nil
  }
  var size = CGSize.zero
  return AXValueGetValue(value, .cgSize, &size) ? size : nil
}

func largestMeaningfulWindow(processID: pid_t) -> AXUIElement? {
  standardWindows(processID: processID)
    .compactMap { window -> (AXUIElement, CGFloat)? in
      guard let size = windowSize(window), size.width >= 100, size.height >= 100 else {
        return nil
      }
      return (window, size.width * size.height)
    }
    .max(by: { $0.1 < $1.1 })?.0
}

struct WindowObservation {
  let windowID: CGWindowID
  let bounds: CGRect
  let isOnscreen: Bool
  let alpha: Double
  let layer: Int
}

func windowObservations(processID: pid_t) -> [WindowObservation] {
  let entries = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID)
    as? [[String: Any]] ?? []
  return entries.compactMap { entry in
    guard
      (entry[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == processID,
      let boundsDictionary = entry[kCGWindowBounds as String] as? NSDictionary,
      let bounds = CGRect(dictionaryRepresentation: boundsDictionary)
    else {
      return nil
    }
    return WindowObservation(
      windowID: CGWindowID(
        (entry[kCGWindowNumber as String] as? NSNumber)?.uint32Value ?? 0
      ),
      bounds: bounds,
      isOnscreen: (entry[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false,
      alpha: (entry[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1,
      layer: (entry[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0
    )
  }
}

final class SkyLightWindowController {
  typealias MainConnectionFunction = @convention(c) () -> Int32
  typealias MoveWindowFunction = @convention(c) (
    Int32,
    CGWindowID,
    UnsafePointer<CGPoint>
  ) -> Int32
  typealias SetWindowAlphaFunction = @convention(c) (
    Int32,
    CGWindowID,
    Float
  ) -> Int32
  typealias GetWindowAlphaFunction = @convention(c) (
    Int32,
    CGWindowID,
    UnsafeMutablePointer<Float>
  ) -> Int32

  private let handle: UnsafeMutableRawPointer
  private let connectionID: Int32
  private let moveWindow: MoveWindowFunction
  private let setWindowAlpha: SetWindowAlphaFunction
  private let getWindowAlpha: GetWindowAlphaFunction

  init() throws {
    guard let handle = dlopen(
      "/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight",
      RTLD_LAZY
    ) else {
      throw ProbeError.message("failed to load SkyLight")
    }
    guard
      let mainConnectionSymbol = dlsym(handle, "SLSMainConnectionID"),
      let moveWindowSymbol = dlsym(handle, "SLSMoveWindow"),
      let setWindowAlphaSymbol = dlsym(handle, "SLSSetWindowAlpha"),
      let getWindowAlphaSymbol = dlsym(handle, "SLSGetWindowAlpha")
    else {
      dlclose(handle)
      throw ProbeError.message("required SkyLight symbols are unavailable")
    }
    self.handle = handle
    let mainConnection = unsafeBitCast(
      mainConnectionSymbol,
      to: MainConnectionFunction.self
    )
    moveWindow = unsafeBitCast(moveWindowSymbol, to: MoveWindowFunction.self)
    setWindowAlpha = unsafeBitCast(
      setWindowAlphaSymbol,
      to: SetWindowAlphaFunction.self
    )
    getWindowAlpha = unsafeBitCast(
      getWindowAlphaSymbol,
      to: GetWindowAlphaFunction.self
    )
    connectionID = mainConnection()
  }

  deinit {
    dlclose(handle)
  }

  func setAlpha(windowID: CGWindowID, alpha: Float) -> Int32 {
    setWindowAlpha(connectionID, windowID, alpha)
  }

  func move(windowID: CGWindowID, position: CGPoint) -> Int32 {
    var position = position
    return moveWindow(connectionID, windowID, &position)
  }

  func alpha(windowID: CGWindowID) -> (result: Int32, alpha: Float) {
    var alpha: Float = 1
    let result = getWindowAlpha(connectionID, windowID, &alpha)
    return (result, alpha)
  }
}

final class AsyncResultBox<Value>: @unchecked Sendable {
  private let lock = NSLock()
  private var result: Result<Value, Error>?

  func store(_ result: Result<Value, Error>) {
    lock.lock()
    self.result = result
    lock.unlock()
  }

  func load() -> Result<Value, Error>? {
    lock.lock()
    defer { lock.unlock() }
    return result
  }
}

func waitForAsync<Value>(
  timeoutSeconds: Double = 15,
  operation: @escaping @Sendable () async throws -> Value
) throws -> Value {
  let box = AsyncResultBox<Value>()
  Task {
    do {
      box.store(.success(try await operation()))
    } catch {
      box.store(.failure(error))
    }
  }
  let deadline = ProcessInfo.processInfo.systemUptime + timeoutSeconds
  while ProcessInfo.processInfo.systemUptime < deadline {
    if let result = box.load() {
      return try result.get()
    }
    RunLoop.current.run(until: Date().addingTimeInterval(0.002))
  }
  throw ProbeError.message("asynchronous ScreenCaptureKit operation timed out")
}

struct PhysicalFrameViolation {
  let monotonicSeconds: Double
  let windowID: CGWindowID
  let bounds: CGRect
  let alpha: Double
}

final class PhysicalDisplayFrameObserver: NSObject, SCStreamOutput, @unchecked Sendable {
  private let lock = NSLock()
  private let displayID: CGDirectDisplayID
  private let displayBounds: CGRect
  private let skyLight: SkyLightWindowController?
  private var targetProcessID: pid_t?
  private var frameCount = 0
  private var framesBeforeTargetKnown = 0
  private var violations: [PhysicalFrameViolation] = []

  init(
    displayID: CGDirectDisplayID,
    displayBounds: CGRect,
    skyLight: SkyLightWindowController?
  ) {
    self.displayID = displayID
    self.displayBounds = displayBounds
    self.skyLight = skyLight
  }

  func setTargetProcessID(_ processID: pid_t) {
    lock.lock()
    targetProcessID = processID
    lock.unlock()
  }

  func stream(
    _ stream: SCStream,
    didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
    of type: SCStreamOutputType
  ) {
    guard type == .screen, sampleBuffer.isValid else { return }
    lock.lock()
    frameCount += 1
    let processID = targetProcessID
    // Frames that arrive before the app's pid is known cannot be checked.
    // They are reported so zero violations is not read as proof for them.
    if processID == nil { framesBeforeTargetKnown += 1 }
    lock.unlock()
    guard let processID else { return }

    for observation in windowObservations(processID: processID) {
      guard
        observation.bounds.width >= 100,
        observation.bounds.height >= 100,
        observation.isOnscreen,
        displayBounds.intersects(observation.bounds)
      else {
        continue
      }
      let alphaResult = skyLight?.alpha(windowID: observation.windowID)
      let effectiveAlpha = alphaResult?.result == 0
        ? Double(alphaResult?.alpha ?? 1)
        : observation.alpha
      guard effectiveAlpha > 0.01 else { continue }
      let violation = PhysicalFrameViolation(
        monotonicSeconds: ProcessInfo.processInfo.systemUptime,
        windowID: observation.windowID,
        bounds: observation.bounds,
        alpha: effectiveAlpha
      )
      lock.lock()
      violations.append(violation)
      lock.unlock()
    }
  }

  func resultValue(startedAt: Double) -> [String: Any] {
    lock.lock()
    defer { lock.unlock() }
    return [
      "displayID": displayID,
      "displayBounds": rectValue(displayBounds),
      "frameCount": frameCount,
      "framesBeforeTargetKnown": framesBeforeTargetKnown,
      "violationCount": violations.count,
      "violations": violations.prefix(20).map {
        [
          "milliseconds": ($0.monotonicSeconds - startedAt) * 1000,
          "windowID": $0.windowID,
          "bounds": rectValue($0.bounds),
          "alpha": $0.alpha,
        ]
      },
    ]
  }
}

struct PhysicalDisplayCapture {
  let stream: SCStream
  let observer: PhysicalDisplayFrameObserver
}

func startPhysicalDisplayCaptures(
  physicalDisplayIDs: [CGDirectDisplayID],
  skyLight: SkyLightWindowController?
) throws -> [PhysicalDisplayCapture] {
  let content = try waitForAsync {
    try await SCShareableContent.excludingDesktopWindows(
      false,
      onScreenWindowsOnly: false
    )
  }
  var captures: [PhysicalDisplayCapture] = []
  for displayID in physicalDisplayIDs {
    guard let display = content.displays.first(where: { $0.displayID == displayID }) else {
      throw ProbeError.message("ScreenCaptureKit did not expose display \(displayID)")
    }
    let observer = PhysicalDisplayFrameObserver(
      displayID: displayID,
      displayBounds: CGDisplayBounds(displayID),
      skyLight: skyLight
    )
    let filter = SCContentFilter(
      display: display,
      excludingApplications: [],
      exceptingWindows: []
    )
    let configuration = SCStreamConfiguration()
    configuration.width = max(64, Int(display.width) / 16)
    configuration.height = max(64, Int(display.height) / 16)
    configuration.minimumFrameInterval = CMTime(value: 1, timescale: 120)
    configuration.queueDepth = 3
    configuration.pixelFormat = kCVPixelFormatType_32BGRA
    configuration.showsCursor = false
    configuration.capturesAudio = false
    let stream = SCStream(filter: filter, configuration: configuration, delegate: nil)
    let queue = DispatchQueue(
      label: "macos-virtual-display-lab.physical-display-\(displayID)",
      qos: .userInteractive
    )
    try stream.addStreamOutput(observer, type: .screen, sampleHandlerQueue: queue)
    try waitForAsync {
      try await stream.startCapture()
    }
    captures.append(PhysicalDisplayCapture(stream: stream, observer: observer))
  }
  return captures
}

func stopPhysicalDisplayCaptures(_ captures: [PhysicalDisplayCapture]) throws {
  for capture in captures {
    try waitForAsync {
      try await capture.stream.stopCapture()
    }
  }
}

func rectValue(_ rect: CGRect?) -> [String: Double] {
  guard let rect else { return [:] }
  return [
    "x": Double(rect.minX),
    "y": Double(rect.minY),
    "width": Double(rect.width),
    "height": Double(rect.height),
  ]
}

func observationValue(
  _ observation: WindowObservation,
  virtualBounds: CGRect,
  physicalDisplayBounds: [CGRect]
) -> [String: Any] {
  [
    "windowID": observation.windowID,
    "bounds": rectValue(observation.bounds),
    "onscreen": observation.isOnscreen,
    "alpha": observation.alpha,
    "layer": observation.layer,
    "insideVirtual": virtualBounds.contains(observation.bounds),
    "intersectsPhysical": physicalDisplayBounds.contains(where: {
      $0.intersects(observation.bounds)
    }),
  ]
}

func json(_ value: Any) throws -> String {
  let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
  guard let string = String(data: data, encoding: .utf8) else {
    throw ProbeError.message("failed to encode result")
  }
  return string
}

func run() throws {
  guard CommandLine.arguments.count >= 2 else {
    throw ProbeError.message(
      "usage: swift probe-hidden-app-launch.swift /path/to/App.app " +
      "[--enforce-hidden] [--skylight-shield] [--capture-physical-frames] " +
      "[--unhide-before-move] [--activate-before-move] [--move-delay-ms=N]"
    )
  }
  guard AXIsProcessTrusted() else {
    throw ProbeError.message("Accessibility permission is required")
  }

  let environment = ProcessInfo.processInfo.environment
  guard
    let virtualDisplayIDValue = environment["CODEX_VIRTUAL_DISPLAY_ID"],
    let virtualDisplayID = UInt32(virtualDisplayIDValue),
    let virtualX = Double(environment["CODEX_VIRTUAL_DISPLAY_BOUNDS_X"] ?? ""),
    let virtualY = Double(environment["CODEX_VIRTUAL_DISPLAY_BOUNDS_Y"] ?? ""),
    let virtualWidth = Double(environment["CODEX_VIRTUAL_DISPLAY_BOUNDS_WIDTH"] ?? ""),
    let virtualHeight = Double(environment["CODEX_VIRTUAL_DISPLAY_BOUNDS_HEIGHT"] ?? "")
  else {
    throw ProbeError.message("virtual display environment is missing")
  }
  let virtualBounds = CGRect(
    x: virtualX,
    y: virtualY,
    width: virtualWidth,
    height: virtualHeight
  )

  var displayCount: UInt32 = 0
  guard CGGetOnlineDisplayList(0, nil, &displayCount) == .success else {
    throw ProbeError.message("failed to enumerate displays")
  }
  var displayIDs = [CGDirectDisplayID](repeating: 0, count: Int(displayCount))
  guard CGGetOnlineDisplayList(displayCount, &displayIDs, &displayCount) == .success else {
    throw ProbeError.message("failed to read displays")
  }
  let physicalDisplayIDs = displayIDs.filter { $0 != virtualDisplayID }
  let physicalDisplayBounds = physicalDisplayIDs.map(CGDisplayBounds)

  let applicationURL = URL(fileURLWithPath: CommandLine.arguments[1])
    .resolvingSymlinksInPath()
  let launchOptions = Set(CommandLine.arguments.dropFirst(2))
  let enforceHidden = launchOptions.contains("--enforce-hidden")
  let useSkyLightShield = launchOptions.contains("--skylight-shield")
  let capturePhysicalFrames = launchOptions.contains("--capture-physical-frames")
  let unhideBeforeMove = launchOptions.contains("--unhide-before-move")
  let activateBeforeMove = launchOptions.contains("--activate-before-move")
  let moveDelayMilliseconds = launchOptions
    .first(where: { $0.hasPrefix("--move-delay-ms=") })
    .flatMap { Double($0.dropFirst("--move-delay-ms=".count)) } ?? 0
  let skyLight = useSkyLightShield ? try SkyLightWindowController() : nil
  let physicalDisplayCaptures = capturePhysicalFrames
    ? try startPhysicalDisplayCaptures(
        physicalDisplayIDs: physicalDisplayIDs,
        skyLight: skyLight
      )
    : []
  let configuration = NSWorkspace.OpenConfiguration()
  configuration.activates = false
  configuration.hides = true
  configuration.createsNewApplicationInstance = true
  configuration.allowsRunningApplicationSubstitution = false
  configuration.promptsUserIfNeeded = false
  configuration.addsToRecentItems = false
  configuration.environment = environment

  var launchedApplication: NSRunningApplication?
  var observedApplication: NSRunningApplication?
  var launchError: Error?
  var launchCompleted = false
  var launchNotificationMilliseconds: Double?
  var physicalIntersectionBeforeCallback = false
  let startedAt = ProcessInfo.processInfo.systemUptime
  let launchObserver = NSWorkspace.shared.notificationCenter.addObserver(
    forName: NSWorkspace.didLaunchApplicationNotification,
    object: nil,
    queue: .main
  ) { notification in
    guard
      let candidate = notification.userInfo?[NSWorkspace.applicationUserInfoKey]
        as? NSRunningApplication,
      candidate.bundleURL?.resolvingSymlinksInPath() == applicationURL
    else {
      return
    }
    observedApplication = candidate
    // Start checking frames as soon as the app is observed, not only once the
    // launch callback returns.
    for capture in physicalDisplayCaptures {
      capture.observer.setTargetProcessID(candidate.processIdentifier)
    }
    launchNotificationMilliseconds =
      (ProcessInfo.processInfo.systemUptime - startedAt) * 1000
    if enforceHidden {
      candidate.hide()
    }
  }
  defer {
    NSWorkspace.shared.notificationCenter.removeObserver(launchObserver)
  }
  NSWorkspace.shared.openApplication(
    at: applicationURL,
    configuration: configuration
  ) { application, error in
    launchedApplication = application
    launchError = error
    launchCompleted = true
  }
  while !launchCompleted && ProcessInfo.processInfo.systemUptime - startedAt < 15 {
    if let observedApplication {
      let observations = windowObservations(
        processID: observedApplication.processIdentifier
      )
      if observations.contains(where: { observation in
        observation.isOnscreen && observation.alpha > 0.01 &&
          physicalDisplayBounds.contains(where: {
          $0.intersects(observation.bounds)
        })
      }) {
        physicalIntersectionBeforeCallback = true
      }
      if enforceHidden && !observedApplication.isHidden {
        observedApplication.hide()
      }
    }
    RunLoop.current.run(until: Date().addingTimeInterval(0.002))
  }
  guard let application = launchedApplication else {
    throw ProbeError.message("launch failed: \(String(describing: launchError))")
  }

  // Runs on every exit from here on, including a failure while stopping the
  // captures, so a failed probe never leaves the launched app running.
  defer {
    application.terminate()
    let terminationDeadline = Date().addingTimeInterval(3)
    while !application.isTerminated && Date() < terminationDeadline {
      Thread.sleep(forTimeInterval: 0.02)
    }
    if !application.isTerminated {
      application.forceTerminate()
    }
  }

  let processID = application.processIdentifier
  for capture in physicalDisplayCaptures {
    capture.observer.setTargetProcessID(processID)
  }
  let callbackMilliseconds = (ProcessInfo.processInfo.systemUptime - startedAt) * 1000
  let targetPosition = CGPoint(x: virtualBounds.minX + 40, y: virtualBounds.minY + 40)
  var shieldedWindowIDs = Set<CGWindowID>()
  var skyLightMoveResults: [Int32] = []
  var skyLightAlphaResults: [Int32] = []
  var firstWindowMilliseconds: Double?
  var firstWindowBounds: CGRect?
  var firstWindowWasOnscreen = false
  var firstWindowAlpha = -1.0
  var physicalIntersectionBeforeMove = false
  var targetWindow: AXUIElement?
  let windowDeadline = ProcessInfo.processInfo.systemUptime + 8
  while ProcessInfo.processInfo.systemUptime < windowDeadline {
    if enforceHidden && !application.isHidden {
      application.hide()
    }
    let observations = windowObservations(processID: processID)
    if let skyLight {
      for observation in observations where observation.windowID != 0 {
        let inserted = shieldedWindowIDs.insert(observation.windowID).inserted
        let alphaResult = skyLight.setAlpha(windowID: observation.windowID, alpha: 0)
        if inserted || alphaResult != 0 {
          skyLightAlphaResults.append(alphaResult)
        }
        skyLightMoveResults.append(
          skyLight.move(windowID: observation.windowID, position: targetPosition)
        )
      }
    }
    if firstWindowMilliseconds == nil, let first = observations.first {
      firstWindowMilliseconds = (ProcessInfo.processInfo.systemUptime - startedAt) * 1000
      firstWindowBounds = first.bounds
      firstWindowWasOnscreen = first.isOnscreen
      firstWindowAlpha = first.alpha
    }
    let visibleObservations = skyLight == nil
      ? observations
      : windowObservations(processID: processID)
    if visibleObservations.contains(where: { observation in
      observation.isOnscreen && observation.alpha > 0.01 &&
        physicalDisplayBounds.contains(where: {
        $0.intersects(observation.bounds)
      })
    }) {
      physicalIntersectionBeforeMove = true
    }
    if let window = largestMeaningfulWindow(processID: processID) {
      targetWindow = window
      break
    }
    Thread.sleep(forTimeInterval: 0.001)
  }

  let preMoveUnhideResult = unhideBeforeMove && application.isHidden
    ? application.unhide()
    : false
  let preMoveActivateResult = activateBeforeMove
    ? application.activate(options: [.activateAllWindows])
    : false
  if moveDelayMilliseconds > 0 {
    let delayDeadline = ProcessInfo.processInfo.systemUptime + moveDelayMilliseconds / 1000
    while ProcessInfo.processInfo.systemUptime < delayDeadline {
      if let skyLight {
        for observation in windowObservations(processID: processID)
          where observation.windowID != 0
        {
          let inserted = shieldedWindowIDs.insert(observation.windowID).inserted
          let alphaResult = skyLight.setAlpha(windowID: observation.windowID, alpha: 0)
          if inserted || alphaResult != 0 {
            skyLightAlphaResults.append(alphaResult)
          }
          skyLightMoveResults.append(
            skyLight.move(windowID: observation.windowID, position: targetPosition)
          )
        }
      }
      RunLoop.current.run(until: Date().addingTimeInterval(0.002))
    }
  }
  let moveMilliseconds = (ProcessInfo.processInfo.systemUptime - startedAt) * 1000
  let moveSucceeded = targetWindow.map {
    setWindowPosition(
      $0,
      position: targetPosition
    )
  } ?? false

  var movedBounds: CGRect?
  let finishDeadline = ProcessInfo.processInfo.systemUptime + 2
  while ProcessInfo.processInfo.systemUptime < finishDeadline {
    if enforceHidden && !application.isHidden {
      application.hide()
    }
    if let skyLight {
      for observation in windowObservations(processID: processID)
        where observation.windowID != 0
      {
        let inserted = shieldedWindowIDs.insert(observation.windowID).inserted
        let alphaResult = skyLight.setAlpha(windowID: observation.windowID, alpha: 0)
        if inserted || alphaResult != 0 {
          skyLightAlphaResults.append(alphaResult)
        }
        skyLightMoveResults.append(
          skyLight.move(windowID: observation.windowID, position: targetPosition)
        )
      }
    }
    if let window = largestMeaningfulWindow(processID: processID) {
      _ = setWindowPosition(window, position: targetPosition)
    }
    movedBounds = windowObservations(processID: processID).first?.bounds
    if application.isFinishedLaunching { break }
    RunLoop.current.run(until: Date().addingTimeInterval(0.002))
  }

  if let skyLight {
    for observation in windowObservations(processID: processID)
      where observation.windowID != 0
    {
      _ = skyLight.move(windowID: observation.windowID, position: targetPosition)
      _ = skyLight.setAlpha(windowID: observation.windowID, alpha: 1)
    }
  }

  let hiddenBeforeUnhide = application.isHidden
  let activeBeforeUnhide = application.isActive
  let unhideResult = hiddenBeforeUnhide ? application.unhide() : true
  var physicalIntersectionAfterMove = false
  var virtualWindowBecameOnscreen = false
  var applicationBecameActive = false
  let visibilityDeadline = ProcessInfo.processInfo.systemUptime + 2
  while ProcessInfo.processInfo.systemUptime < visibilityDeadline {
    for observation in windowObservations(processID: processID)
      where observation.isOnscreen && observation.alpha > 0.01
    {
      if physicalDisplayBounds.contains(where: { $0.intersects(observation.bounds) }) {
        physicalIntersectionAfterMove = true
      }
      if virtualBounds.contains(observation.bounds) {
        virtualWindowBecameOnscreen = true
      }
    }
    applicationBecameActive = applicationBecameActive || application.isActive
    if virtualWindowBecameOnscreen { break }
    RunLoop.current.run(until: Date().addingTimeInterval(0.002))
  }
  if !physicalDisplayCaptures.isEmpty {
    RunLoop.current.run(until: Date().addingTimeInterval(0.25))
    try stopPhysicalDisplayCaptures(physicalDisplayCaptures)
  }

  let result: [String: Any] = [
    "processID": processID,
    "enforceHidden": enforceHidden,
    "useSkyLightShield": useSkyLightShield,
    "capturePhysicalFrames": capturePhysicalFrames,
    "moveDelayMilliseconds": moveDelayMilliseconds,
    "unhideBeforeMove": unhideBeforeMove,
    "preMoveUnhideResult": preMoveUnhideResult,
    "activateBeforeMove": activateBeforeMove,
    "preMoveActivateResult": preMoveActivateResult,
    "physicalFrameCaptures": physicalDisplayCaptures.map {
      $0.observer.resultValue(startedAt: startedAt)
    },
    "shieldedWindowCount": shieldedWindowIDs.count,
    "skyLightMoveResults": skyLightMoveResults,
    "skyLightAlphaResults": skyLightAlphaResults,
    "launchNotificationMilliseconds": launchNotificationMilliseconds ?? -1,
    "callbackMilliseconds": callbackMilliseconds,
    "firstWindowMilliseconds": firstWindowMilliseconds ?? -1,
    "firstWindowBounds": rectValue(firstWindowBounds),
    "firstWindowWasOnscreen": firstWindowWasOnscreen,
    "firstWindowAlpha": firstWindowAlpha,
    "physicalIntersectionBeforeMove": physicalIntersectionBeforeMove,
    "physicalIntersectionBeforeCallback": physicalIntersectionBeforeCallback,
    "moveMilliseconds": moveMilliseconds,
    "moveSucceeded": moveSucceeded,
    "movedBounds": rectValue(movedBounds),
    "finishedLaunching": application.isFinishedLaunching,
    "hiddenBeforeUnhide": hiddenBeforeUnhide,
    "activeBeforeUnhide": activeBeforeUnhide,
    "unhideResult": unhideResult,
    "virtualWindowBecameOnscreen": virtualWindowBecameOnscreen,
    "physicalIntersectionAfterMove": physicalIntersectionAfterMove,
    "applicationBecameActive": applicationBecameActive,
    "finalBounds": rectValue(windowObservations(processID: processID).first?.bounds),
    "finalWindows": windowObservations(processID: processID).map {
      observationValue(
        $0,
        virtualBounds: virtualBounds,
        physicalDisplayBounds: physicalDisplayBounds
      )
    },
  ]
  print(try json(result))
}

do {
  try run()
} catch {
  FileHandle.standardError.write(Data("error: \(error)\n".utf8))
  exit(1)
}
