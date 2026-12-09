import CoreGraphics
import Foundation

/// Radius-owned reconstruction of the hash-pinned Dia 1.46.0 list autoscroll
/// state machine. See native-dia-autoscroll-reconstruction.md. Binary evidence
/// is not paired UI acceptance. Coordinates here are viewport-local, y-down.
struct RadiusDragAutoscrollState: Equatable {
  enum Region: Equatable {
    case top, bottom
    var direction: CGFloat { self == .top ? -1 : 1 }
  }

  enum Phase: Equatable {
    case idle
    case awaiting(region: Region, point: CGPoint, token: UUID)
    case scrolling(region: Region, initialPoint: CGPoint, speed: CGFloat)
  }

  static let delay: Duration = .milliseconds(250)
  private(set) var phase: Phase = .idle
  private(set) var isLiveScrolling = false

  var pendingToken: UUID? {
    if case .awaiting(_, _, let token) = phase { return token }
    return nil
  }

  var pointsPerDeliveredTick: CGFloat? {
    if case .scrolling(_, _, let speed) = phase { return speed }
    return nil
  }

  mutating func update(point: CGPoint, viewportSize: CGSize) {
    guard !isLiveScrolling, point.x.isFinite, point.y.isFinite,
      viewportSize.width.isFinite, viewportSize.height.isFinite,
      viewportSize.height > 240,
      CGRect(origin: .zero, size: viewportSize).contains(point)
    else { cancel(); return }

    let region: Region
    if point.y <= 60 { region = .top }
    else if point.y >= viewportSize.height - 60 { region = .bottom }
    else { cancel(); return }

    switch phase {
    case .idle:
      phase = .awaiting(region: region, point: point, token: UUID())
    case .awaiting(let previousRegion, _, let token):
      guard previousRegion == region else { cancel(); return }
      // Keep the original deadline, but use the most recent point at resume.
      phase = .awaiting(region: region, point: point, token: token)
    case .scrolling(let previousRegion, let initialPoint, _):
      guard previousRegion == region else { cancel(); return }
      let outward = (point.y - initialPoint.y) * region.direction
      guard outward >= -20 else { cancel(); return }
      let speed = region.direction * (1 + 7 * min(1, max(0, outward / 4)))
      phase = .scrolling(region: region, initialPoint: initialPoint, speed: speed)
    }
  }

  @discardableResult
  mutating func delayElapsed(token: UUID) -> Bool {
    guard !isLiveScrolling, case .awaiting(let region, let point, let pending) = phase,
      token == pending else { return false }
    phase = .scrolling(region: region, initialPoint: point, speed: region.direction)
    return true
  }

  mutating func liveScrollBegan() { isLiveScrolling = true; cancel() }
  mutating func liveScrollEnded() { isLiveScrolling = false }
  mutating func cancel() { phase = .idle }
}

/// Translates *canonical* content geometry, never spring-animated view frames.
/// Fixed pinned tiles and pointer-attached ghosts are not scroll content.
enum RadiusDragScrollGeometry {
  static func translated(
    _ items: [RadiusTabPresentationItem], by delta: CGPoint, documentIDs: Set<String>
  ) -> [RadiusTabPresentationItem] {
    items.map { item in
      guard documentIDs.contains(item.id) else { return item }
      return RadiusTabPresentationItem(
        id: item.id, kind: item.kind, tabIds: item.tabIds, groupId: item.groupId,
        title: item.title, active: item.active, pinned: item.pinned,
        collapsed: item.collapsed, segments: item.segments,
        agentOwnership: item.agentOwnership,
        frame: item.frame.offsetBy(dx: delta.x, dy: delta.y)
      )
    }
  }
}
