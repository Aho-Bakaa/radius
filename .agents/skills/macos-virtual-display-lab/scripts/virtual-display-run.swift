import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

@_silgen_name("CodexVirtualDisplayCreate")
func codexVirtualDisplayCreate(
  _ name: UnsafePointer<CChar>,
  _ logicalWidth: UInt32,
  _ logicalHeight: UInt32,
  _ refreshRate: Double,
  _ pixelsPerInch: UInt32,
  _ serialNumber: UInt32
) -> UnsafeMutableRawPointer?

@_silgen_name("CodexVirtualDisplayGetDisplayID")
func codexVirtualDisplayGetDisplayID(_ handle: UnsafeMutableRawPointer) -> UInt32

@_silgen_name("CodexVirtualDisplayDestroy")
func codexVirtualDisplayDestroy(_ handle: UnsafeMutableRawPointer, _ teardownHelperSerial: UInt32)

enum RunnerError: Error, CustomStringConvertible {
  case message(String)

  var description: String {
    switch self {
    case .message(let message): return message
    }
  }
}

struct Options {
  var name = "Codex Virtual Display 100Hz"
  var serial: UInt32 = 0  // 0 = lowest free serial from the flock pool
  var width = 1920
  var height = 1080
  var refresh = 100.0
  var minimumRefresh = 100.0
  var pixelsPerInch = 220
  var metadataPath = ""
  var bundleID: String?
  var allowExistingWindow = false
  var windowWidth = 1280.0
  var windowHeight = 840.0
  var windowMargin = 40.0
  var windowTimeout = 30.0
  var command: [String] = []
}

struct RectValue: Codable, Equatable {
  let x: Double
  let y: Double
  let width: Double
  let height: Double

  init(_ rect: CGRect) {
    x = Double(rect.origin.x)
    y = Double(rect.origin.y)
    width = Double(rect.width)
    height = Double(rect.height)
  }
}

struct DisplayMetadata: Codable {
  let displayID: UInt32
  let name: String
  let refreshHz: Double
  let requestedRefreshHz: Double
  let scaleFactor: Double
  let bounds: RectValue
  let pointBounds: RectValue
  let createdAt: String
  let serial: UInt32
}

/// Read in a fresh process after positioning. NSScreen values previously read
/// by this command-line lease owner can retain the pre-positioning origin.
/// Do not derive AppKit coordinates by dividing global Quartz coordinates by
/// backing scale, or weaken the consumer's independent isolation check.
struct DisplayObservation: Codable {
  let displayID: UInt32
  let name: String
  let refreshHz: Double
  let scaleFactor: Double
  let bounds: RectValue
  let pointBounds: RectValue
}

func inspectDisplay(_ displayID: UInt32) throws -> DisplayObservation {
  guard displayID > 0, let current = screen(displayID: displayID),
    let mode = CGDisplayCopyDisplayMode(displayID) else {
    throw RunnerError.message("display \(displayID) is not available for observation")
  }
  return DisplayObservation(displayID: displayID, name: current.localizedName,
    refreshHz: mode.refreshRate, scaleFactor: Double(current.backingScaleFactor),
    bounds: RectValue(CGDisplayBounds(displayID)), pointBounds: RectValue(current.frame))
}

func freshDisplayObservation(_ displayID: UInt32) async throws -> DisplayObservation {
  let child = Process(), output = Pipe(), errors = Pipe()
  child.executableURL = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL
  child.arguments = ["--inspect-display", String(displayID)]
  child.standardInput = FileHandle.nullDevice
  child.standardOutput = output; child.standardError = errors
  try child.run()
  let deadline = ProcessInfo.processInfo.systemUptime + 5
  while child.isRunning {
    if ProcessInfo.processInfo.systemUptime >= deadline {
      // This is a read-only metadata helper, never the app/test child. A failed
      // diagnostic cannot authorize launch or restart an existing test.
      child.terminate()
      throw RunnerError.message("fresh display observation exceeded its diagnostic deadline")
    }
    try await sleepMilliseconds(25)
  }
  guard child.terminationStatus == 0 else {
    let detail = String(data: errors.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    throw RunnerError.message("fresh display observation failed: \(detail)")
  }
  let value = try JSONDecoder().decode(DisplayObservation.self,
    from: output.fileHandleForReading.readDataToEndOfFile())
  guard value.displayID == displayID,
    value.bounds == RectValue(CGDisplayBounds(displayID)) else {
    throw RunnerError.message("display changed during fresh AppKit observation")
  }
  return value
}

func usage() {
  print("""
  usage: virtual-display-run [options] -- command [args...]

  options:
    --name <name>             default: Codex Virtual Display 100Hz
    --serial <n>              pin the display serial (default: lowest free of 1..16; 17 is reserved; fails if held)
    --width <points>          default: 1920
    --height <points>         default: 1080
    --refresh <hz>            default: 100
    --min-refresh <hz>        default: 100
    --ppi <ppi>               default: 220
    --metadata <path>         default: /tmp/codex-virtual-display-<pid>.json
    --bundle-id <id>          optionally place a standard app window
    --allow-existing-window   allow moving a window that predates the child
    --window-width <points>   default: 1280
    --window-height <points>  default: 840
    --window-margin <points>  default: 40
    --window-timeout <sec>    default: 30
  """)
}

func parseOptions() throws -> Options {
  var options = Options()
  let arguments = Array(CommandLine.arguments.dropFirst())
  var index = 0

  func nextValue(for option: String) throws -> String {
    let valueIndex = index + 1
    guard valueIndex < arguments.count else {
      throw RunnerError.message("missing value after \(option)")
    }
    index = valueIndex
    return arguments[valueIndex]
  }

  while index < arguments.count {
    let argument = arguments[index]
    if argument == "--" {
      options.command = Array(arguments.dropFirst(index + 1))
      break
    }
    switch argument {
    case "--name": options.name = try nextValue(for: argument)
    case "--serial": options.serial = UInt32(try nextValue(for: argument)) ?? 0
    case "--width": options.width = Int(try nextValue(for: argument)) ?? 0
    case "--height": options.height = Int(try nextValue(for: argument)) ?? 0
    case "--refresh": options.refresh = Double(try nextValue(for: argument)) ?? 0
    case "--min-refresh": options.minimumRefresh = Double(try nextValue(for: argument)) ?? 0
    case "--ppi": options.pixelsPerInch = Int(try nextValue(for: argument)) ?? 0
    case "--metadata": options.metadataPath = try nextValue(for: argument)
    case "--bundle-id": options.bundleID = try nextValue(for: argument)
    case "--allow-existing-window": options.allowExistingWindow = true
    case "--window-width": options.windowWidth = Double(try nextValue(for: argument)) ?? 0
    case "--window-height": options.windowHeight = Double(try nextValue(for: argument)) ?? 0
    case "--window-margin": options.windowMargin = Double(try nextValue(for: argument)) ?? 0
    case "--window-timeout": options.windowTimeout = Double(try nextValue(for: argument)) ?? 0
    case "--help", "-h":
      usage()
      exit(0)
    default:
      throw RunnerError.message("unknown argument: \(argument); place the child command after --")
    }
    index += 1
  }

  guard options.width > 0, options.height > 0, options.refresh > 0,
        options.minimumRefresh > 0, options.pixelsPerInch > 0 else {
    throw RunnerError.message("display dimensions, refresh, minimum refresh, and PPI must be positive")
  }
  guard options.windowWidth > 0, options.windowHeight > 0,
        options.windowMargin >= 0, options.windowTimeout > 0 else {
    throw RunnerError.message("window dimensions and timeout must be positive")
  }
  guard !options.command.isEmpty else {
    throw RunnerError.message("a child command is required after --")
  }
  if options.metadataPath.isEmpty {
    options.metadataPath = "/tmp/codex-virtual-display-\(ProcessInfo.processInfo.processIdentifier).json"
  }
  return options
}

final class VirtualDisplayLease {
  let handle: UnsafeMutableRawPointer
  let displayID: UInt32
  private var closed = false

  let serial: UInt32
  private var serialLockFD: Int32 = -1

  init(options: Options) throws {
    // The display UUID that macOS (and root's colorsync.displayservices)
    // derives for a CGVirtualDisplay depends on vendor/product/serial, not on
    // the name. The previous millisecond-timestamp serial produced a brand-new
    // UUID per run, and displayservices registers every UUID in the system
    // ColorSync device registry forever: 224 dead agent displays accumulated
    // and turned a profile-refresh loop into a 3-core ColorSync storm on
    // 2026-10-15. Serials now come from a small flock()ed pool so repeated
    // runs reuse the same identities and the registry stays bounded.
    let chosenSerial: UInt32
    let lockFD: Int32
    if options.serial > 0 {
      // A pinned serial is still a shared identity: two runners on the same
      // serial would share one ColorSync UUID, so it takes the same slot lock
      // as the pool and fails fast if another runner holds it.
      guard options.serial != VirtualDisplayLease.teardownHelperSerial else {
        throw RunnerError.message("serial \(options.serial) is reserved for the teardown helper display")
      }
      guard let fd = VirtualDisplayLease.acquireSerialLock(options.serial) else {
        let holder = VirtualDisplayLease.lockHolder(options.serial).map { " (pid \($0))" } ?? ""
        throw RunnerError.message("serial \(options.serial) is already held by another runner\(holder)")
      }
      chosenSerial = options.serial
      lockFD = fd
    } else {
      guard let (pooled, fd) = VirtualDisplayLease.acquirePooledSerial() else {
        throw RunnerError.message("no free virtual display serial in the pool (1...\(VirtualDisplayLease.poolSize)); release a stale runner or pass --serial")
      }
      chosenSerial = pooled
      lockFD = fd
    }
    guard let handle = options.name.withCString({ name in
      codexVirtualDisplayCreate(
        name,
        UInt32(options.width),
        UInt32(options.height),
        options.refresh,
        UInt32(options.pixelsPerInch),
        chosenSerial
      )
    }) else {
      if lockFD >= 0 { Darwin.close(lockFD) }
      throw RunnerError.message("CGVirtualDisplay creation failed; private runtime classes may be unavailable")
    }
    self.handle = handle
    self.serial = chosenSerial
    self.serialLockFD = lockFD
    displayID = codexVirtualDisplayGetDisplayID(handle)
    if displayID == 0 {
      close()  // releases the display (with the reserved-serial helper) and the slot lock
      throw RunnerError.message("CGVirtualDisplay returned display ID 0")
    }
  }

  func close() {
    guard !closed else { return }
    closed = true
    // The first destroy in a process creates a short-lived companion display
    // (first-removal workaround, see backend.md). It uses one reserved serial
    // for every runner so it never adds a registry entry; the blocking lock
    // keeps two runners from exposing that identity at the same time.
    let helperLock = VirtualDisplayLease.acquireSerialLock(VirtualDisplayLease.teardownHelperSerial, blocking: true)
    codexVirtualDisplayDestroy(handle, VirtualDisplayLease.teardownHelperSerial)
    if let helperLock, helperLock >= 0 { Darwin.close(helperLock) }
    if serialLockFD >= 0 { Darwin.close(serialLockFD) }
  }

  static let poolSize: UInt32 = 16
  /// Reserved identity for the teardown companion display; never handed out
  /// by the pool and rejected by --serial.
  static let teardownHelperSerial: UInt32 = poolSize + 1
  static let poolDirectory = NSString(string: "~/.codex/virtual-display-lab/serials").expandingTildeInPath

  /// flock() the lock file for one serial. The lock is held for the process
  /// lifetime (or until the fd is closed) and released by the kernel on any
  /// exit, so a crashed runner frees its serial without any pid bookkeeping.
  /// Returns the fd, or nil when another process holds the slot (non-blocking).
  static func acquireSerialLock(_ serial: UInt32, blocking: Bool = false) -> Int32? {
    try? FileManager.default.createDirectory(atPath: poolDirectory, withIntermediateDirectories: true)
    let fd = open("\(poolDirectory)/\(serial)", O_RDWR | O_CREAT, 0o644)
    if fd < 0 { return nil }
    if flock(fd, LOCK_EX | (blocking ? 0 : LOCK_NB)) == 0 {
      let pid = "\(getpid())\n"
      _ = ftruncate(fd, 0)
      _ = pid.withCString { pwrite(fd, $0, strlen($0), 0) }
      return fd
    }
    Darwin.close(fd)
    return nil
  }

  /// pid recorded in a slot's lock file, for error messages only.
  static func lockHolder(_ serial: UInt32) -> Int32? {
    guard let text = try? String(contentsOfFile: "\(poolDirectory)/\(serial)", encoding: .utf8) else { return nil }
    return Int32(text.trimmingCharacters(in: .whitespacesAndNewlines))
  }

  /// Lowest serial in 1...poolSize whose lock we can take.
  static func acquirePooledSerial() -> (UInt32, Int32)? {
    for n in 1...poolSize {
      if let fd = acquireSerialLock(n) { return (n, fd) }
    }
    return nil
  }

  deinit { close() }
}

/// Lets SIGTERM, SIGINT and SIGHUP stop the owned child and release the
/// display. Without this a caller that times out and terminates the runner
/// leaves the child (for example a whole app) running with no display lease.
final class TerminationCoordinator: @unchecked Sendable {
  static let shared = TerminationCoordinator()
  private let lock = NSLock()
  private var child: Process?
  private var lease: VirtualDisplayLease?
  private var receivedSignal: Int32 = 0
  private var sources: [DispatchSourceSignal] = []

  func install() {
    for number in [SIGTERM, SIGINT, SIGHUP] {
      // A handler (not SIG_IGN) disables the default action without the child
      // inheriting an ignored signal across exec.
      signal(number) { _ in }
      let source = DispatchSource.makeSignalSource(signal: number, queue: .global(qos: .userInitiated))
      source.setEventHandler { [self] in handle(number) }
      source.resume()
      sources.append(source)
    }
  }

  func setLease(_ lease: VirtualDisplayLease) {
    lock.lock(); self.lease = lease; lock.unlock()
  }

  /// Registers the running child. Returns the pending signal, if one arrived
  /// while the child was starting.
  func setChild(_ child: Process) -> Int32 {
    lock.lock(); defer { lock.unlock() }
    self.child = child
    return receivedSignal
  }

  var exitStatusOverride: Int32? {
    lock.lock(); defer { lock.unlock() }
    return receivedSignal == 0 ? nil : 128 + receivedSignal
  }

  private func handle(_ number: Int32) {
    lock.lock()
    receivedSignal = number
    let child = self.child
    let lease = self.lease
    lock.unlock()
    if let child {
      // The main flow is waiting on the child; it closes the lease after it exits.
      if child.isRunning { child.terminate() }
      return
    }
    lease?.close()
    exit(128 + number)
  }
}

func sleepMilliseconds(_ milliseconds: Double) async throws {
  guard milliseconds > 0 else { return }
  try await Task.sleep(nanoseconds: UInt64(milliseconds * 1_000_000))
}

func screen(displayID: UInt32) -> NSScreen? {
  let numberKey = NSDeviceDescriptionKey("NSScreenNumber")
  return NSScreen.screens.first {
    ($0.deviceDescription[numberKey] as? NSNumber)?.uint32Value == displayID
  }
}

func waitForScreen(displayID: UInt32, timeoutSeconds: Double) async throws -> NSScreen {
  let deadline = ProcessInfo.processInfo.systemUptime + timeoutSeconds
  while ProcessInfo.processInfo.systemUptime < deadline {
    if let screen = screen(displayID: displayID) { return screen }
    try await sleepMilliseconds(50)
  }
  throw RunnerError.message("virtual display \(displayID) did not appear within \(timeoutSeconds) seconds")
}

func waitForDisplayMode(displayID: UInt32, timeoutSeconds: Double) async throws -> CGDisplayMode {
  let deadline = ProcessInfo.processInfo.systemUptime + timeoutSeconds
  while ProcessInfo.processInfo.systemUptime < deadline {
    if let mode = CGDisplayCopyDisplayMode(displayID) { return mode }
    try await sleepMilliseconds(50)
  }
  throw RunnerError.message("active mode for virtual display \(displayID) did not appear within \(timeoutSeconds) seconds")
}

func displayIsOnline(_ displayID: UInt32) -> Bool {
  var displayCount: UInt32 = 0
  guard CGGetOnlineDisplayList(0, nil, &displayCount) == .success else { return true }
  var displays = [CGDirectDisplayID](repeating: 0, count: Int(displayCount))
  guard CGGetOnlineDisplayList(displayCount, &displays, &displayCount) == .success else {
    return true
  }
  return displays.prefix(Int(displayCount)).contains(displayID)
}

func managedVirtualDisplayIDs() -> [CGDirectDisplayID] {
  var displayCount: UInt32 = 0
  guard CGGetOnlineDisplayList(0, nil, &displayCount) == .success else { return [] }
  var displays = [CGDirectDisplayID](repeating: 0, count: Int(displayCount))
  guard CGGetOnlineDisplayList(displayCount, &displays, &displayCount) == .success else {
    return []
  }
  return displays.prefix(Int(displayCount)).filter {
    CGDisplayVendorNumber($0) == 0x4344 && CGDisplayModelNumber($0) == 0x101
  }
}

func waitForDisplayRemoval(displayID: UInt32, timeoutSeconds: Double) async {
  let deadline = ProcessInfo.processInfo.systemUptime + timeoutSeconds
  while ProcessInfo.processInfo.systemUptime < deadline {
    if !displayIsOnline(displayID) { return }
    try? await sleepMilliseconds(50)
  }
}

func positionVirtualDisplay(_ displayID: UInt32) throws {
  var displayCount: UInt32 = 0
  guard CGGetOnlineDisplayList(0, nil, &displayCount) == .success else {
    throw RunnerError.message("failed to enumerate displays")
  }
  var displays = [CGDirectDisplayID](repeating: 0, count: Int(displayCount))
  guard CGGetOnlineDisplayList(displayCount, &displays, &displayCount) == .success else {
    throw RunnerError.message("failed to read displays")
  }
  let rightEdge = displays.filter { $0 != displayID }.map(CGDisplayBounds).map(\.maxX).max() ?? 0
  var configuration: CGDisplayConfigRef?
  guard CGBeginDisplayConfiguration(&configuration) == .success, let configuration else {
    throw RunnerError.message("failed to begin virtual display positioning")
  }
  let configured = CGConfigureDisplayOrigin(configuration, displayID, Int32(ceil(rightEdge)), 0)
  guard configured == .success else {
    CGCancelDisplayConfiguration(configuration)
    throw RunnerError.message("failed to position virtual display: \(configured.rawValue)")
  }
  let completed = CGCompleteDisplayConfiguration(configuration, .forSession)
  guard completed == .success else {
    throw RunnerError.message("failed to commit virtual display position: \(completed.rawValue)")
  }
}

func axValue<T>(_ element: AXUIElement, attribute: String, as type: T.Type) -> T? {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else {
    return nil
  }
  return value as? T
}

func axPoint(_ element: AXUIElement, attribute: String) -> CGPoint? {
  guard let value: AXValue = axValue(element, attribute: attribute, as: AXValue.self),
        AXValueGetType(value) == .cgPoint else { return nil }
  var point = CGPoint.zero
  return AXValueGetValue(value, .cgPoint, &point) ? point : nil
}

func axSize(_ element: AXUIElement, attribute: String) -> CGSize? {
  guard let value: AXValue = axValue(element, attribute: attribute, as: AXValue.self),
        AXValueGetType(value) == .cgSize else { return nil }
  var size = CGSize.zero
  return AXValueGetValue(value, .cgSize, &size) ? size : nil
}

func setAXPoint(_ element: AXUIElement, attribute: String, point: CGPoint) throws {
  var point = point
  guard let value = AXValueCreate(.cgPoint, &point),
        AXUIElementSetAttributeValue(element, attribute as CFString, value) == .success else {
    throw RunnerError.message("failed to set target window position")
  }
}

func setAXSize(_ element: AXUIElement, attribute: String, size: CGSize) throws {
  var size = size
  guard let value = AXValueCreate(.cgSize, &size),
        AXUIElementSetAttributeValue(element, attribute as CFString, value) == .success else {
    throw RunnerError.message("failed to set target window size")
  }
}

func standardWindows(processID: pid_t) -> [AXUIElement] {
  let application = AXUIElementCreateApplication(processID)
  let windows = axValue(application, attribute: kAXWindowsAttribute, as: [AXUIElement].self) ?? []
  return windows.filter {
    axValue($0, attribute: kAXRoleAttribute, as: String.self) == (kAXWindowRole as String)
  }
}

func windowBounds(_ window: AXUIElement) -> CGRect? {
  guard let position = axPoint(window, attribute: kAXPositionAttribute),
        let size = axSize(window, attribute: kAXSizeAttribute) else { return nil }
  return CGRect(origin: position, size: size)
}

func placeWindow(
  bundleID: String,
  displayBounds: CGRect,
  options: Options,
  preexistingWindowHashes: Set<CFHashCode>
) async throws {
  guard AXIsProcessTrusted() else {
    throw RunnerError.message("Accessibility permission is required for --bundle-id window placement")
  }
  let deadline = ProcessInfo.processInfo.systemUptime + options.windowTimeout
  var processID: pid_t?
  var targetWindow: AXUIElement?
  while ProcessInfo.processInfo.systemUptime < deadline {
    let applications = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
    for application in applications {
      let windows = standardWindows(processID: application.processIdentifier)
      let candidate = windows.first { !preexistingWindowHashes.contains(CFHash($0)) }
        ?? (options.allowExistingWindow ? windows.first : nil)
      guard let candidate else { continue }
      processID = application.processIdentifier
      targetWindow = candidate
      break
    }
    if targetWindow != nil { break }
    try await sleepMilliseconds(100)
  }
  guard let processID, let targetWindow else {
    throw RunnerError.message("application '\(bundleID)' did not expose a standard window within \(options.windowTimeout) seconds")
  }

  let maximumWidth = max(1, displayBounds.width - options.windowMargin * 2)
  let maximumHeight = max(1, displayBounds.height - options.windowMargin * 2)
  let targetSize = CGSize(
    width: min(options.windowWidth, maximumWidth),
    height: min(options.windowHeight, maximumHeight)
  )
  let targetOrigin = CGPoint(
    x: displayBounds.minX + options.windowMargin,
    y: displayBounds.minY + options.windowMargin
  )
  try setAXSize(targetWindow, attribute: kAXSizeAttribute, size: targetSize)
  try setAXPoint(targetWindow, attribute: kAXPositionAttribute, point: targetOrigin)
  AXUIElementPerformAction(targetWindow, kAXRaiseAction as CFString)
  try await sleepMilliseconds(250)

  guard let placedBounds = windowBounds(targetWindow), displayBounds.contains(placedBounds) else {
    throw RunnerError.message("window for process \(processID) is not fully contained by virtual display \(displayBounds)")
  }
}

func writeMetadata(_ metadata: DisplayMetadata, path: String) throws {
  let url = URL(fileURLWithPath: path)
  try FileManager.default.createDirectory(
    at: url.deletingLastPathComponent(),
    withIntermediateDirectories: true
  )
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
  let data = try encoder.encode(metadata)
  try data.write(to: url, options: .atomic)
}

func childEnvironment(metadata: DisplayMetadata, metadataPath: String) -> [String: String] {
  var environment = ProcessInfo.processInfo.environment
  environment["CODEX_VIRTUAL_DISPLAY_ID"] = String(metadata.displayID)
  environment["CODEX_VIRTUAL_DISPLAY_NAME"] = metadata.name
  environment["CODEX_VIRTUAL_DISPLAY_SERIAL"] = String(metadata.serial)
  environment["CODEX_VIRTUAL_DISPLAY_REFRESH_HZ"] = String(metadata.refreshHz)
  environment["CODEX_VIRTUAL_DISPLAY_SCALE_FACTOR"] = String(metadata.scaleFactor)
  environment["CODEX_VIRTUAL_DISPLAY_BOUNDS_X"] = String(metadata.bounds.x)
  environment["CODEX_VIRTUAL_DISPLAY_BOUNDS_Y"] = String(metadata.bounds.y)
  environment["CODEX_VIRTUAL_DISPLAY_BOUNDS_WIDTH"] = String(metadata.bounds.width)
  environment["CODEX_VIRTUAL_DISPLAY_BOUNDS_HEIGHT"] = String(metadata.bounds.height)
  environment["CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_X"] = String(metadata.pointBounds.x)
  environment["CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_Y"] = String(metadata.pointBounds.y)
  environment["CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_WIDTH"] = String(metadata.pointBounds.width)
  environment["CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_HEIGHT"] = String(metadata.pointBounds.height)
  environment["CODEX_VIRTUAL_DISPLAY_METADATA"] = metadataPath
  return environment
}

@main
struct VirtualDisplayRun {
  static func main() async {
    if CommandLine.arguments.dropFirst().first == "--inspect-display" {
      do {
        guard CommandLine.arguments.count == 3,
          let id = UInt32(CommandLine.arguments[2]), id > 0 else {
          throw RunnerError.message("usage: --inspect-display DISPLAY_ID")
        }
        // No display creation/configuration, NSWindow, capture or input.
        let value = try inspectDisplay(id)
        FileHandle.standardOutput.write(try JSONEncoder().encode(value))
        return
      } catch {
        FileHandle.standardError.write(Data("error: \(error)\n".utf8))
        exit(1)
      }
    }
    var exitStatus: Int32 = 1
    var lease: VirtualDisplayLease?
    TerminationCoordinator.shared.install()
    do {
      let options = try parseOptions()
      let existingManagedDisplays = managedVirtualDisplayIDs()
      guard existingManagedDisplays.count < 8 else {
        throw RunnerError.message(
          "found \(existingManagedDisplays.count) stale Codex virtual displays; "
            + "log out of macOS or reboot before running another virtual-display test"
        )
      }
      let activeLease = try VirtualDisplayLease(options: options)
      lease = activeLease
      TerminationCoordinator.shared.setLease(activeLease)
      _ = try await waitForScreen(displayID: activeLease.displayID, timeoutSeconds: 5)
      try positionVirtualDisplay(activeLease.displayID)
      try await sleepMilliseconds(300)
      _ = try await waitForScreen(displayID: activeLease.displayID, timeoutSeconds: 5)
      let mode = try await waitForDisplayMode(displayID: activeLease.displayID, timeoutSeconds: 5)
      guard mode.refreshRate >= options.minimumRefresh else {
        throw RunnerError.message(
          "virtual display reports \(mode.refreshRate) Hz; requested at least \(options.minimumRefresh) Hz"
        )
      }

      let observed = try await freshDisplayObservation(activeLease.displayID)
      guard observed.refreshHz == mode.refreshRate, observed.refreshHz >= options.minimumRefresh else {
        throw RunnerError.message("display refresh changed during observation")
      }

      let metadata = DisplayMetadata(
        displayID: activeLease.displayID,
        name: observed.name,
        refreshHz: observed.refreshHz,
        requestedRefreshHz: options.refresh,
        scaleFactor: observed.scaleFactor,
        bounds: observed.bounds,
        pointBounds: observed.pointBounds,
        createdAt: ISO8601DateFormatter().string(from: Date()),
        serial: activeLease.serial
      )
      try writeMetadata(metadata, path: options.metadataPath)
      FileHandle.standardError.write(Data("virtual-display-ready \(options.metadataPath)\n".utf8))

      let preexistingWindowHashes: Set<CFHashCode>
      if let bundleID = options.bundleID {
        guard AXIsProcessTrusted() else {
          throw RunnerError.message("Accessibility permission is required for --bundle-id window placement")
        }
        preexistingWindowHashes = Set(
          NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
            .flatMap { standardWindows(processID: $0.processIdentifier) }
            .map(CFHash)
        )
      } else {
        preexistingWindowHashes = []
      }

      let child = Process()
      child.executableURL = URL(fileURLWithPath: "/usr/bin/env")
      child.arguments = options.command
      child.environment = childEnvironment(metadata: metadata, metadataPath: options.metadataPath)
      child.standardInput = FileHandle.standardInput
      child.standardOutput = FileHandle.standardOutput
      child.standardError = FileHandle.standardError
      try child.run()
      if TerminationCoordinator.shared.setChild(child) != 0 { child.terminate() }

      if let bundleID = options.bundleID {
        do {
          try await placeWindow(
            bundleID: bundleID,
            displayBounds: CGDisplayBounds(activeLease.displayID),
            options: options,
            preexistingWindowHashes: preexistingWindowHashes
          )
        } catch {
          if child.isRunning { child.terminate() }
          child.waitUntilExit()
          throw error
        }
      }

      child.waitUntilExit()
      exitStatus = child.terminationStatus
    } catch {
      FileHandle.standardError.write(Data("error: \(error)\n".utf8))
    }
    if let lease {
      let displayID = lease.displayID
      lease.close()
      await waitForDisplayRemoval(displayID: displayID, timeoutSeconds: 5)
    }
    exit(TerminationCoordinator.shared.exitStatusOverride ?? exitStatus)
  }
}
