import CoreGraphics
import Foundation

public enum RadiusSidebarChromeKind: String, Codable, Equatable, Sendable {
  case projectsEmpty
  case projectsBoundary
  case tabsHeader
  case newTab
}

public struct RadiusSidebarChromeItem: Equatable, Identifiable, Sendable {
  public let id: String
  public let kind: RadiusSidebarChromeKind
  public let frame: CGRect
  public let title: String
  public let sectionId: String?
  public let collapsed: Bool
  public let enabled: Bool

  public init(
    id: String,
    kind: RadiusSidebarChromeKind,
    frame: CGRect,
    title: String = "",
    sectionId: String? = nil,
    collapsed: Bool = false,
    enabled: Bool = true
  ) {
    self.id = id
    self.kind = kind
    self.frame = frame
    self.title = title
    self.sectionId = sectionId
    self.collapsed = collapsed
    self.enabled = enabled
  }
}

public struct RadiusSidebarScene: Equatable, Sendable {
  public let pinnedRows: [RadiusTabPresentationItem]
  public let rows: [RadiusTabPresentationItem]
  public let chromeItems: [RadiusSidebarChromeItem]
  public let groupSurfaces: [RadiusTabGroupSurface]
  public let pinnedSectionHeight: CGFloat
  public let projectsHeaderTop: CGFloat
  public let scrollContentHeight: CGFloat
}

public enum RadiusSidebarSceneBuilder {
  public static func build(
    state: RadiusNativeBrowserShellState,
    style: RadiusNativeTabStyle = .radius,
    previewEmptyGroupIds: Set<String> = [],
    clearTabsPending: Bool = false
  ) -> RadiusSidebarScene {
    let metrics = style.metrics(sidebarWidth: state.sidebarWidth)
    let contentWidth = CGFloat(metrics.sidebarWidth)
    // The sidebar supplies its own section geometry and group surfaces. Avoid
    // constructing the intermediate scene's unused primitives and surfaces.
    let baseRows = RadiusTabLayoutEngine.presentationItems(
      state: state,
      contentWidth: contentWidth,
      metrics: metrics,
      previewEmptyGroupIds: previewEmptyGroupIds
    )
    let pinnedRows = baseRows
      .filter { $0.kind == .pinnedTab }
      .map { item in
        item.withFrame(item.frame.offsetBy(dx: 0, dy: CGFloat(metrics.sidebarHeaderHeight)))
      }
    let pinnedSectionHeight: CGFloat
    if let lastPinned = pinnedRows.max(by: { $0.frame.maxY < $1.frame.maxY }) {
      pinnedSectionHeight =
        lastPinned.frame.maxY
        - CGFloat(metrics.sidebarHeaderHeight)
        + CGFloat(metrics.pinnedSectionBottomInset)
    } else {
      pinnedSectionHeight = 0
    }
    let projectsHeaderTop =
      CGFloat(metrics.sidebarHeaderHeight)
      + (pinnedRows.isEmpty
        ? CGFloat(metrics.emptyPinnedSectionHeight + metrics.projectsHeaderEmptyMargin)
        : max(0, pinnedSectionHeight - 6))

    // Wrecking ball: the sidebar is one "Tabs" root. Every folder (tab group)
    // and loose tab shares a single list in native order; there is no Projects
    // section, boundary, Tabs header or New Tab row.
    let scrollBaseRows = baseRows.filter { $0.kind != .pinnedTab }
    let sectionsByGroupId = state.tabSections.reduce(into: [String: RadiusNativeTabSection]()) {
      result, section in
      for groupId in section.groupIds where result[groupId] == nil {
        result[groupId] = section
      }
    }

    var rows: [RadiusTabPresentationItem] = []
    let chromeItems: [RadiusSidebarChromeItem] = []
    // The root header is the first item in the scrolling document.
    var y = CGFloat(metrics.projectsHeaderHeight)

    func appendRows(_ source: [RadiusTabPresentationItem]) {
      // A newly attached worktree can follow another project's group in the
      // native strip. Keep a project's groups together, preserving group order
      // within each project and leaving native membership untouched. Projects
      // have no header row of their own: the root group's folder row carries
      // the project menu.
      var rowsBySection: [String: [RadiusTabPresentationItem]] = [:]
      for item in source {
        if let groupId = item.groupId, let section = sectionsByGroupId[groupId] {
          rowsBySection[section.id, default: []].append(item)
        }
      }
      var laidOutSections = Set<String>()
      let sectionRows = source.flatMap { item -> [RadiusTabPresentationItem] in
        guard let groupId = item.groupId, let section = sectionsByGroupId[groupId] else {
          return [item]
        }
        guard laidOutSections.insert(section.id).inserted else { return [] }
        return rowsBySection[section.id] ?? []
      }
      for item in sectionRows {
        var frame = item.frame
        frame.origin.y = y
        rows.append(item.withFrame(frame))
        y += item.frame.height + CGFloat(metrics.rowSpacing)
      }
    }

    appendRows(scrollBaseRows)
    y += CGFloat(metrics.listBottomInset)

    // Folders are flat: a thin label over ordinary rows, with no recessed card.
    // Each folder still has a surface, which draws nothing: its bottom edge is
    // the drawer edge that the folder's rows are clipped to while it opens or
    // closes.
    let rowsByGroupID = rows.reduce(into: [String: [RadiusTabPresentationItem]]()) { result, row in
      if let groupID = row.groupId, row.kind != .groupSpacer { result[groupID, default: []].append(row) }
    }
    var surfacedGroupIDs = Set<String>()
    let groupSurfaces = state.tabGroups.compactMap { group -> RadiusTabGroupSurface? in
      guard surfacedGroupIDs.insert(group.id).inserted,
        let groupRows = rowsByGroupID[group.id],
        let first = groupRows.first, let last = groupRows.last else { return nil }
      return RadiusTabGroupSurface(
        id: "group-surface:\(group.id)",
        groupId: group.id,
        frame: CGRect(
          x: CGFloat(metrics.normalLeftInset),
          y: first.frame.minY,
          width: max(0, contentWidth - CGFloat(metrics.normalLeftInset) - CGFloat(metrics.groupHeaderRightInset)),
          height: last.frame.maxY - first.frame.minY
        ),
        active: group.tabIds.contains(state.activeTabId ?? -1)
      )
    }

    return RadiusSidebarScene(
      pinnedRows: pinnedRows,
      rows: rows,
      chromeItems: chromeItems,
      groupSurfaces: groupSurfaces,
      pinnedSectionHeight: pinnedSectionHeight,
      projectsHeaderTop: projectsHeaderTop,
      scrollContentHeight: max(1, y)
    )
  }

  public static func clearableTabIds(in state: RadiusNativeBrowserShellState) -> [Int] {
    var protectedTabIds = Set(state.tabs.lazy.filter(\.pinned).map(\.tabId))
    for group in state.tabGroups where group.pinned {
      protectedTabIds.formUnion(group.tabIds)
    }
    return state.tabs.compactMap { tab in
      protectedTabIds.contains(tab.tabId) ? nil : tab.tabId
    }
  }

  private static func hasClearableTabs(in state: RadiusNativeBrowserShellState) -> Bool {
    !clearableTabIds(in: state).isEmpty
  }
}

extension RadiusTabPresentationItem {
  fileprivate func withFrame(_ frame: CGRect) -> RadiusTabPresentationItem {
    RadiusTabPresentationItem(
      id: id,
      kind: kind,
      tabIds: tabIds,
      groupId: groupId,
      title: title,
      active: active,
      pinned: pinned,
      collapsed: collapsed,
      segments: segments,
      groupFaviconPreview: groupFaviconPreview,
      frame: frame
    )
  }
}

// Lives here, not beside the chrome type: the NUX preview compiles the
// group header files without RadiusNativeBrowserShellState.
extension RadiusNativeGroupHeaderChrome {
  /// The folder row that carries each project's menu: the project's own
  /// checkout when it is open, otherwise its first open group (a worktree).
  static func projectMenuSectionIDs(state: RadiusNativeBrowserShellState) -> [String: String] {
    let groupsByID = state.tabGroups.reduce(into: [String: RadiusNativeTabGroup]()) {
      if $0[$1.id] == nil { $0[$1.id] = $1 }
    }
    var result: [String: String] = [:]
    for section in state.tabSections {
      let groups = section.groupIds.compactMap { groupsByID[$0] }
        .filter { $0.projectId?.isEmpty == false && result[$0.id] == nil }
      guard let owner = groups.first(where: { $0.workspaceKind != "worktree" }) ?? groups.first
      else { continue }
      result[owner.id] = section.id
    }
    return result
  }
}
