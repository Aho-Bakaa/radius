import AppKit

/// Presentation only: order, membership and selection still come from the native model.
/// The driver boundary also lets interruption tests advance completions without a window.
@MainActor
protocol RadiusTabRowMotionDriving: AnyObject {
  func canAnimateRow(_ view: NSView) -> Bool
  func positionRow(_ view: NSView, id: String, frame: CGRect, initialFrame: CGRect?,
                   animated: Bool, durationMilliseconds: Double,
                   configuration: RadiusNativeMotionConfiguration,
                   preserveActiveAnimation: Bool, completion: (() -> Void)?)
  func fadeRow(_ view: NSView, id: String, opacity: CGFloat, animated: Bool,
               configuration: RadiusNativeMotionConfiguration, durationMilliseconds: Double?, completion: (() -> Void)?)
}

@MainActor
final class RadiusTabRowTransitions {
  private let driver: RadiusTabRowMotionDriving
  private struct Removal {
    weak var row: NSView?
    let token: UInt64
    let destination: CGRect
    var positionFinished = false
    var opacityFinished = false
  }
  private var removals: [String: Removal] = [:]
  private var nextToken: UInt64 = 0

  var pendingRemovalCount: Int { removals.count }

  /// A replacement can reuse an ID without inheriting the old view's exit.
  func isRemoving(_ row: NSView, id: String) -> Bool { removals[id]?.row === row }

  init(driver: RadiusTabRowMotionDriving) { self.driver = driver }

  func cancelAll() { removals.removeAll() }

  func apply(
    _ plan: [RadiusTabMotionInstruction], rows: [String: NSView],
    nextIDs: Set<String>, freshIDs: Set<String>, draggedID: String?,
    animated: Bool, adoptedFrames: [String: CGRect] = [:],
    durationMilliseconds: Double? = nil, groupTransition: Bool = false,
    configuration: RadiusNativeMotionConfiguration,
    remove: @escaping (String, NSView) -> Void
  ) {
    // Explicit durations belong to drag projection/landing. Structural group
    // changes coordinate their travel/fades; ordinary rows keep snappy timing.
    let usesBoundedFade = durationMilliseconds == nil || groupTransition
    let ordinaryMutation = durationMilliseconds == nil
    let configuration = durationMilliseconds == nil && !groupTransition
      ? configuration.forTabRowTransitions : configuration
    let durationMilliseconds = durationMilliseconds ?? (groupTransition
      ? configuration.groupTransitionDurationMilliseconds : configuration.rowDurationMilliseconds)
    let fadeDuration: Double? = usesBoundedFade
      ? durationMilliseconds * (groupTransition ? configuration.groupFadeFraction : 1) : nil
    // Cancel before retargeting: a completion from an earlier close cannot remove
    // a reinserted row, a replacement view with the same id, or a later close.
    for (id, removal) in removals {
      if nextIDs.contains(id) || rows[id] !== removal.row {
        removals.removeValue(forKey: id)
      } else if configuration.reducedMotion
        || removal.row.map({ !driver.canAnimateRow($0) }) == true {
        // Reduced Motion/detachment must not strand a previously animated exit.
        if let row = removal.row {
          finishRemoval(id: id, row: row, destination: removal.destination,
            animated: false, durationMilliseconds: durationMilliseconds,
            configuration: configuration, fadeDuration: fadeDuration, remove: remove)
        }
      }
    }
    for instruction in plan {
      switch instruction {
      case .insert(let id, let from, let to):
        guard let row = rows[id] else { continue }
        if let presented = adoptedFrames[id] {
          // This row already exists visually as a drag preview. Transfer its
          // position at full opacity instead of replaying a creation fade.
          driver.fadeRow(row, id: id, opacity: 1, animated: false,
            configuration: configuration, durationMilliseconds: nil, completion: nil)
          driver.positionRow(row, id: id, frame: to, initialFrame: presented, animated: animated,
            durationMilliseconds: RadiusNativeMotionConfiguration.interactionDurationMilliseconds,
            configuration: configuration, preserveActiveAnimation: false, completion: nil)
          continue
        }
        let fresh = freshIDs.contains(id)
        if fresh { row.alphaValue = 0 }
        let insertionFrame = ordinaryMutation && !groupTransition ? to : from
        driver.positionRow(row, id: id, frame: to, initialFrame: fresh ? insertionFrame : nil, animated: animated,
          durationMilliseconds: durationMilliseconds, configuration: configuration,
          preserveActiveAnimation: false, completion: nil)
        driver.fadeRow(row, id: id, opacity: 1, animated: animated,
          configuration: configuration, durationMilliseconds: fadeDuration, completion: nil)
      case .move(let id, _, let to):
        guard let row = rows[id], draggedID != id else { continue }
        driver.positionRow(row, id: id, frame: to, initialFrame: nil, animated: animated,
          durationMilliseconds: durationMilliseconds, configuration: configuration,
          preserveActiveAnimation: false, completion: nil)
        if configuration.reducedMotion {
          driver.fadeRow(row, id: id, opacity: 1, animated: false,
            configuration: configuration, durationMilliseconds: fadeDuration, completion: nil)
        }
      case .hold(let id, let frame):
        guard let row = rows[id], draggedID != id else { continue }
        driver.positionRow(row, id: id, frame: frame, initialFrame: nil, animated: false,
          durationMilliseconds: durationMilliseconds, configuration: configuration,
          preserveActiveAnimation: true, completion: nil)
        if configuration.reducedMotion {
          driver.fadeRow(row, id: id, opacity: 1, animated: false,
            configuration: configuration, durationMilliseconds: fadeDuration, completion: nil)
        }
      case .remove(let id, _, let to):
        guard let row = rows[id] else { continue }
        guard removals[id] == nil else { continue }
        nextToken &+= 1
        // Retire at the current presentation, including an interrupted insert.
        // Sliding toward the previous slot's target adds travel in the opposite
        // direction to the survivors' reflow. Explicit drag landing keeps its path.
        // A closing folder's chats also drift up under the folder name.
        let drawer = groupTransition && configuration.rowEasing == .disclosure
        let destination = drawer
          ? row.frame.offsetBy(dx: 0, dy: -CGFloat(RadiusNativeMotionConfiguration.groupDisclosureRowTravel))
          : ordinaryMutation ? row.frame : to
        removals[id] = Removal(row: row, token: nextToken, destination: destination)
        finishRemoval(id: id, row: row, destination: destination, animated: animated,
          durationMilliseconds: durationMilliseconds, configuration: configuration, fadeDuration: fadeDuration, remove: remove)
      }
    }
  }

  private func finishRemoval(
    id: String, row: NSView, destination: CGRect, animated: Bool,
    durationMilliseconds: Double, configuration: RadiusNativeMotionConfiguration, fadeDuration: Double?,
    remove: @escaping (String, NSView) -> Void
  ) {
    guard let token = removals[id]?.token else { return }
    driver.positionRow(row, id: id, frame: destination, initialFrame: nil, animated: animated,
      durationMilliseconds: durationMilliseconds, configuration: configuration,
      preserveActiveAnimation: false) { [weak self, weak row] in
        self?.finished(id: id, row: row, token: token, position: true, remove: remove)
      }
    driver.fadeRow(row, id: id, opacity: 0, animated: animated,
      configuration: configuration, durationMilliseconds: fadeDuration) { [weak self, weak row] in
        self?.finished(id: id, row: row, token: token, position: false, remove: remove)
      }
  }

  private func finished(id: String, row: NSView?, token: UInt64, position: Bool,
                        remove: (String, NSView) -> Void) {
    guard let row, var removal = removals[id], removal.token == token,
      removal.row === row else { return }
    if position { removal.positionFinished = true } else { removal.opacityFinished = true }
    if removal.positionFinished && removal.opacityFinished {
      removals.removeValue(forKey: id)
      remove(id, row)
    } else {
      removals[id] = removal
    }
  }
}
