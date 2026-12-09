import CoreGraphics
import Foundation

public struct RadiusTabDragPresentation: Equatable, Sendable {
  public let sourceItemID: String
  public let hiddenSegmentID: String?
  public let draggedTabIds: [Int]
  public let ghostItem: RadiusTabPresentationItem
  public let sourceFrame: CGRect
  public let primaryTabID: Int?

  public init(
    sourceItemID: String,
    hiddenSegmentID: String?,
    draggedTabIds: [Int],
    ghostItem: RadiusTabPresentationItem,
    sourceFrame: CGRect,
    primaryTabID: Int? = nil
  ) {
    self.sourceItemID = sourceItemID
    self.hiddenSegmentID = hiddenSegmentID
    self.draggedTabIds = draggedTabIds
    self.ghostItem = ghostItem
    self.sourceFrame = sourceFrame
    self.primaryTabID = primaryTabID
  }
}

public struct RadiusTabDragProjection: Equatable, Sendable {
  public let ghostFrame: CGRect
  public let rowFrames: [String: CGRect]

  public init(ghostFrame: CGRect, rowFrames: [String: CGRect]) {
    self.ghostFrame = ghostFrame
    self.rowFrames = rowFrames
  }
}

public enum RadiusTabDragPresentationBuilder {
  public static func make(
    source: RadiusTabPresentationItem,
    segment: RadiusTabSegmentPresentation? = nil
  ) -> RadiusTabDragPresentation {
    // Native moves and window transfers operate on the complete split slot.
    // Pressing a segment chooses the primary tab, not a partial preview of a
    // whole-collection command. Keep the original row's geometry and contents.
    let ghostItem = RadiusTabPresentationItem(
      id: "drag-ghost:\(source.id)",
      kind: source.kind,
      tabIds: source.tabIds,
      groupId: source.groupId,
      title: source.title,
      active: source.active,
      pinned: source.pinned,
      collapsed: source.collapsed,
      segments: source.segments,
      agentOwnership: source.agentOwnership,
      groupFaviconPreview: source.groupFaviconPreview,
      frame: source.frame
    )
    return RadiusTabDragPresentation(
      sourceItemID: source.id,
      hiddenSegmentID: nil,
      draggedTabIds: source.tabIds,
      ghostItem: ghostItem,
      sourceFrame: source.frame,
      primaryTabID: segment.flatMap { source.tabIds.contains($0.tabId) ? $0.tabId : nil }
    )
  }

  public static func commandSource(
    presentation: RadiusTabDragPresentation,
    source: RadiusTabPresentationItem
  ) -> RadiusTabPresentationItem {
    RadiusTabPresentationItem(
      id: source.id,
      kind: source.kind,
      tabIds: presentation.draggedTabIds,
      groupId: source.groupId,
      title: presentation.ghostItem.title,
      active: presentation.ghostItem.active,
      pinned: source.pinned,
      collapsed: source.collapsed,
      segments: presentation.hiddenSegmentID == nil ? source.segments : [],
      agentOwnership: source.agentOwnership,
      groupFaviconPreview: source.groupFaviconPreview,
      frame: source.frame
    )
  }

  /// Pulling one leaf out of a split does not vacate the source row: the
  /// residual leaf remains there while a new full-height slot opens at the
  /// accepted insertion boundary. This projection is intentionally separate
  /// from atomic row reordering, where the source slot itself moves.
  public static func partialSplitProjection(
    presentation: RadiusTabDragPresentation,
    source: RadiusTabPresentationItem,
    drop: RadiusResolvedTabDrop,
    items: [RadiusTabPresentationItem],
    rowSpacing: CGFloat
  ) -> RadiusTabDragProjection? {
    guard presentation.hiddenSegmentID != nil,
          drop.targetItem.kind == .tab,
          drop.targetItem.groupId == source.groupId,
          drop.targetItem.pinned == source.pinned else { return nil }
    let rows = items.filter {
      $0.kind == .tab && $0.groupId == source.groupId && $0.pinned == source.pinned
    }
    guard let sourceIndex = rows.firstIndex(where: { $0.id == source.id }),
          let targetIndex = rows.firstIndex(where: { $0.id == drop.targetItem.id }) else {
      return nil
    }

    // Releasing inside the source row is the explicit no-op target.
    if targetIndex == sourceIndex { return RadiusTabDragProjection(
      ghostFrame: source.frame,
      rowFrames: [:]
    ) }

    let insertionIndex = min(
      rows.count,
      targetIndex + (drop.targetPosition == .after ? 1 : 0)
    )
    let pitch = source.frame.height + max(0, rowSpacing)
    var frames: [String: CGRect] = [:]
    for (index, row) in rows.enumerated() where index >= insertionIndex {
      frames[row.id] = row.frame.offsetBy(dx: 0, dy: pitch)
    }
    let ghostFrame: CGRect
    if rows.indices.contains(insertionIndex) {
      ghostFrame = rows[insertionIndex].frame
    } else if let last = rows.last {
      ghostFrame = CGRect(
        x: last.frame.minX,
        y: last.frame.maxY + max(0, rowSpacing),
        width: source.frame.width,
        height: source.frame.height
      )
    } else {
      ghostFrame = source.frame
    }
    return RadiusTabDragProjection(ghostFrame: ghostFrame, rowFrames: frames)
  }
}
