import CoreGraphics
import Foundation

public enum RadiusTabPresentationKind: String, Codable, Equatable, Sendable {
  case groupEmpty
  case groupHeader
  case groupSpacer
  case pinnedTab
  case tab
}

public struct RadiusTabSegmentPresentation: Equatable, Identifiable, Sendable {
  public let id: String
  public let tabId: Int
  public let title: String
  public let active: Bool
  public let loading: Bool
  public let audible: Bool
  public let muted: Bool
  public let favicons: [String]
  public let faviconStatus: RadiusNativeTabFaviconStatus?
  public let agentOwnership: RadiusNativeAgentTabOwnership?

  var accessibilityTitle: String {
    agentOwnership.map { "\(title), \($0.label)" } ?? title
  }

  public init(
    id: String,
    tabId: Int,
    title: String,
    active: Bool,
    loading: Bool,
    audible: Bool,
    muted: Bool,
    favicons: [String],
    faviconStatus: RadiusNativeTabFaviconStatus? = nil,
    agentOwnership: RadiusNativeAgentTabOwnership? = nil
  ) {
    self.id = id
    self.tabId = tabId
    self.title = title
    self.active = active
    self.loading = loading
    self.audible = audible
    self.muted = muted
    self.favicons = favicons
    self.faviconStatus = faviconStatus
    self.agentOwnership = agentOwnership
  }
}

public struct RadiusTabPresentationItem: Equatable, Identifiable, Sendable {
  public let id: String
  public let kind: RadiusTabPresentationKind
  public let tabIds: [Int]
  public let groupId: String?
  public let title: String
  public let active: Bool
  public let pinned: Bool
  public let collapsed: Bool
  public let segments: [RadiusTabSegmentPresentation]
  public let agentOwnership: RadiusNativeAgentTabOwnership?
  public let groupFaviconPreview: RadiusNativeGroupFaviconPreview
  public let frame: CGRect

  var isPinnedSplit: Bool { kind == .pinnedTab && tabIds.count > 1 }
  var accessibilityTitle: String {
    let base = isPinnedSplit ? "Split View, \(tabIds.count) panes, \(title)" : title
    return agentOwnership.map { "\(base), \($0.label)" } ?? base
  }

  func withID(_ id: String) -> Self {
    .init(id: id, kind: kind, tabIds: tabIds, groupId: groupId, title: title,
      active: active, pinned: pinned, collapsed: collapsed, segments: segments,
      agentOwnership: agentOwnership,
      groupFaviconPreview: groupFaviconPreview, frame: frame)
  }

  /// Only the sidebar replica changes while a pane is being extracted.
  /// Keep the canonical row identity/geometry so hit testing stays stable.
  func previewExcludingPane(_ tabID: Int) -> Self? {
    guard tabIds.count > 1, tabIds.contains(tabID) else { return nil }
    let remaining = tabIds.filter { $0 != tabID }
    let remainingSegments = segments.filter { $0.tabId != tabID }
    return .init(id: id, kind: kind, tabIds: remaining, groupId: groupId,
      title: remainingSegments.map(\.title).joined(separator: " · "),
      active: remainingSegments.contains(where: \.active), pinned: pinned,
      collapsed: collapsed, segments: remaining.count > 1 ? remainingSegments : [],
      agentOwnership: .combined(remainingSegments.map(\.agentOwnership)),
      groupFaviconPreview: groupFaviconPreview, frame: frame)
  }

  /// Layout changes are consumed by the motion/layout system, not by text,
  /// image, hover or accessibility-content reconstruction. Keep model identity
  /// and every non-geometric presentation field in this comparison.
  func hasSameContent(as other: Self) -> Bool {
    id == other.id && kind == other.kind && tabIds == other.tabIds
      && groupId == other.groupId && title == other.title && active == other.active
      && pinned == other.pinned && collapsed == other.collapsed
      && segments == other.segments && groupFaviconPreview == other.groupFaviconPreview
      && agentOwnership == other.agentOwnership
  }

  public init(
    id: String,
    kind: RadiusTabPresentationKind,
    tabIds: [Int],
    groupId: String?,
    title: String,
    active: Bool,
    pinned: Bool,
    collapsed: Bool,
    segments: [RadiusTabSegmentPresentation] = [],
    agentOwnership: RadiusNativeAgentTabOwnership? = nil,
    groupFaviconPreview: RadiusNativeGroupFaviconPreview = .init(),
    frame: CGRect
  ) {
    self.id = id
    self.kind = kind
    self.tabIds = tabIds
    self.groupId = groupId
    self.title = title
    self.active = active
    self.pinned = pinned
    self.collapsed = collapsed
    self.segments = segments
    self.agentOwnership = agentOwnership
    self.groupFaviconPreview = groupFaviconPreview
    self.frame = frame
  }
}

private struct RadiusTabSlotLeafDescriptor {
  let id: String
  let tabId: Int
}

private struct RadiusTabSlotDescriptor {
  let id: String
  let leaves: [RadiusTabSlotLeafDescriptor]
  let tabIds: [Int]

  init(id: String, leaves: [RadiusTabSlotLeafDescriptor]) {
    self.id = id
    self.leaves = leaves
    tabIds = leaves.map(\.tabId)
  }
}

private extension RadiusNativeTabSlotNode {
  var leafDescriptors: [RadiusTabSlotLeafDescriptor] {
    switch self {
    case .leaf(let id, let tabId):
      return [RadiusTabSlotLeafDescriptor(id: id, tabId: tabId)]
    case .split(_, _, let children, _):
      return children.flatMap(\.leafDescriptors)
    }
  }
}

public enum RadiusTabMotionInstruction: Equatable, Sendable {
  case insert(id: String, from: CGRect, to: CGRect)
  case move(id: String, from: CGRect, to: CGRect)
  case remove(id: String, from: CGRect, to: CGRect)
  case hold(id: String, frame: CGRect)
}

public enum RadiusTabLayoutEngine {
  public static func presentationItems(
    state: RadiusNativeBrowserShellState,
    contentWidth: CGFloat,
    metrics: RadiusNativeTabMetrics = RadiusNativeTabStyle.radius.metrics(sidebarWidth: 220),
    previewEmptyGroupIds: Set<String> = []
  ) -> [RadiusTabPresentationItem] {
    let tabsById = state.tabs.reduce(into: [Int: RadiusNativeTab]()) { result, tab in
      if result[tab.tabId] == nil { result[tab.tabId] = tab }
    }
    let tabOrder = state.tabs.enumerated().reduce(into: [Int: Int]()) { result, pair in
      if result[pair.element.tabId] == nil { result[pair.element.tabId] = pair.offset }
    }
    let groupsByTabId = state.tabGroups.reduce(into: [Int: RadiusNativeTabGroup]()) { result, group in
      for tabId in group.tabIds { result[tabId] = group }
    }

    let slotDescriptors: [RadiusTabSlotDescriptor]
    if state.splitLayout.slots.isEmpty {
      slotDescriptors = state.tabs.map {
        RadiusTabSlotDescriptor(
          id: "tab:\($0.tabId)",
          leaves: [RadiusTabSlotLeafDescriptor(id: "tab:\($0.tabId)", tabId: $0.tabId)]
        )
      }
    } else {
      let represented = Set(state.splitLayout.slots.flatMap { $0.root.tabIds })
      slotDescriptors = state.splitLayout.slots.map {
        RadiusTabSlotDescriptor(id: $0.id, leaves: $0.root.leafDescriptors)
      } +
        state.tabs
          .filter { !represented.contains($0.tabId) }
          .map {
            RadiusTabSlotDescriptor(
              id: "tab:\($0.tabId)",
              leaves: [RadiusTabSlotLeafDescriptor(id: "tab:\($0.tabId)", tabId: $0.tabId)]
            )
          }
    }

    let sortedSlots = slotDescriptors.map { slot in
      (slot: slot, rank: slot.tabIds.compactMap { tabOrder[$0] }.min() ?? Int.max)
    }.sorted { $0.rank < $1.rank }.map(\.slot)
    // Preserve native order and the first descriptor for a given ID, without
    // searching the entire slot list again for every row and group header.
    let slotsByID = slotDescriptors.reduce(into: [String: RadiusTabSlotDescriptor]()) {
      if $0[$1.id] == nil { $0[$1.id] = $1 }
    }
    var groupIDsByTabID: [Int: Set<String>] = [:]
    for group in state.tabGroups {
      for tabID in group.tabIds { groupIDsByTabID[tabID, default: []].insert(group.id) }
    }
    var slotsByGroupID: [String: [RadiusTabSlotDescriptor]] = [:]
    for slot in sortedSlots {
      var groupIDs = Set<String>()
      for tabID in slot.tabIds { groupIDs.formUnion(groupIDsByTabID[tabID] ?? []) }
      for groupID in groupIDs { slotsByGroupID[groupID, default: []].append(slot) }
    }

    var orderedDescriptors: [(
      kind: RadiusTabPresentationKind,
      slotID: String,
      tabIds: [Int],
      group: RadiusNativeTabGroup?
    )] = []
    var emittedGroups = Set<String>()

    func appendGroup(_ group: RadiusNativeTabGroup, at insertionIndex: Int? = nil) {
      guard emittedGroups.insert(group.id).inserted else { return }
      var groupDescriptors: [(
        kind: RadiusTabPresentationKind,
        slotID: String,
        tabIds: [Int],
        group: RadiusNativeTabGroup?
      )] = [(.groupHeader, "group:\(group.id)", group.tabIds, group)]
      let groupIDs = Set(group.tabIds)
      let groupSlots: [(
        kind: RadiusTabPresentationKind,
        slotID: String,
        tabIds: [Int],
        group: RadiusNativeTabGroup?
      )] = (slotsByGroupID[group.id] ?? []).compactMap { candidate in
        // Collapse hides siblings, not the user's current page. Keep a selected
        // split as one intact row; browser selection and split membership remain
        // authoritative and the row keeps its identity through the transition.
        if group.collapsed {
          guard let activeID = state.activeTabId, groupIDs.contains(activeID),
                tabsById[activeID] != nil, candidate.tabIds.contains(activeID) else { return nil }
        }
        return (
          kind: .tab,
          slotID: candidate.id,
          tabIds: candidate.tabIds,
          group: group
        )
      }
      groupDescriptors.append(contentsOf: groupSlots)
      if !group.collapsed, groupSlots.isEmpty,
         group.kind == "project-chat" || previewEmptyGroupIds.contains(group.id) {
        groupDescriptors.append((.groupEmpty, "group-empty:\(group.id)", [], group))
      }
      if !groupSlots.isEmpty || (!group.collapsed && (group.kind == "project-chat" || previewEmptyGroupIds.contains(group.id))) {
        groupDescriptors.append((.groupSpacer, "group-spacer:\(group.id)", [], group))
      }
      if let insertionIndex {
        orderedDescriptors.insert(contentsOf: groupDescriptors, at: insertionIndex)
      } else {
        orderedDescriptors.append(contentsOf: groupDescriptors)
      }
    }

    let pinnedSlots = sortedSlots.filter { descriptor in
      guard let tab = descriptor.tabIds.compactMap({ tabsById[$0] }).first else { return false }
      return tab.pinned && groupsByTabId[tab.tabId] == nil
    }
    for group in state.tabGroups where group.pinned {
      appendGroup(group)
    }
    let pinnedGroupDescriptorCount = orderedDescriptors.count
    for descriptor in sortedSlots {
      let ids = descriptor.tabIds
      guard let representative = ids.compactMap({ tabsById[$0] }).first else { continue }
      if representative.pinned && groupsByTabId[representative.tabId] == nil { continue }
      let group = ids.compactMap { groupsByTabId[$0] }.first
      if let group {
        if !group.pinned { appendGroup(group) }
      } else {
        orderedDescriptors.append((.tab, descriptor.id, ids, nil))
      }
    }
    for group in state.tabGroups where !group.pinned && !emittedGroups.contains(group.id) {
      if let nativeIndex = group.nativeOrderIndex {
        // Native positions count leaf tabs, not sidebar rows. A split is one
        // row; collapsed groups and pinned sections do not change its index.
        let insertion = (pinnedGroupDescriptorCount..<orderedDescriptors.count).first { index in
          let descriptor = orderedDescriptors[index]
          if descriptor.group != nil && descriptor.kind != .groupHeader { return false }
          if let first = descriptor.tabIds.compactMap({ tabOrder[$0] }).min() { return first >= nativeIndex }
          // Equal-position empty groups keep their native publication order.
          return descriptor.group?.nativeOrderIndex.map { $0 > nativeIndex } ?? false
        } ?? orderedDescriptors.count
        appendGroup(group, at: insertion)
        continue
      }
      guard let targetOrderIndex = group.emptyGroupOrderIndex else {
        appendGroup(group)
        continue
      }
      var insertionIndex = orderedDescriptors.count
      var orderIndex = 0
      for descriptorIndex in pinnedGroupDescriptorCount..<orderedDescriptors.count {
        let descriptor = orderedDescriptors[descriptorIndex]
        // A collapsed header accounts for the whole native group. Its retained
        // active row and spacer are still inside that block, not new insertion
        // boundaries for empty folders that follow it.
        if descriptor.group?.collapsed == true && descriptor.kind != .groupHeader { continue }
        if targetOrderIndex <= orderIndex {
          insertionIndex = descriptorIndex
          break
        }
        if descriptor.kind == .tab || descriptor.kind == .groupEmpty {
          orderIndex += 1
        } else if descriptor.kind == .groupHeader, descriptor.group?.collapsed == true {
          orderIndex += descriptor.group?.tabIds.count ?? 0
        }
      }
      appendGroup(group, at: insertionIndex)
    }

    var items: [RadiusTabPresentationItem] = []
    var y = CGFloat(metrics.listTopInset)

    if !pinnedSlots.isEmpty {
      let leftInset = CGFloat(metrics.normalLeftInset)
      let rightInset = CGFloat(metrics.normalRightInset)
      let spacing = CGFloat(metrics.pinnedTileSpacing)
      let availableWidth = max(0, contentWidth - leftInset - rightInset)
      let minimumWidth = max(1, CGFloat(metrics.pinnedTileMinimumWidth))
      let maximumColumnCount = max(
        1,
        Int(floor((availableWidth + spacing) / (minimumWidth + spacing)))
      )
      let columnCount = min(pinnedSlots.count, maximumColumnCount)
      // Use the minimum number of rows, then balance their occupancy. Filling
      // each row to capacity first would strand tile seven in a full-width row.
      let rowCount = (pinnedSlots.count - 1) / columnCount + 1
      let shortRowColumnCount = pinnedSlots.count / rowCount
      let longRowCount = pinnedSlots.count % rowCount
      let tileHeight = CGFloat(metrics.pinnedTileHeight)
      let rowWidth = max(minimumWidth, availableWidth)
      var slotIndex = 0
      for row in 0..<rowCount {
        let rowColumnCount = shortRowColumnCount + (row < longRowCount ? 1 : 0)
        let stride = (rowWidth + spacing) / CGFloat(rowColumnCount)
        for column in 0..<rowColumnCount {
          let descriptor = pinnedSlots[slotIndex]
          slotIndex += 1
          let ids = descriptor.tabIds
          guard let tab = ids.compactMap({ tabsById[$0] }).first else { continue }
          // Shared rounded edges keep painting, hit testing and drag geometry
          // aligned without accumulating rounding past the trailing edge.
          let start = (CGFloat(column) * stride).rounded()
          let end = column == rowColumnCount - 1
            ? rowWidth : (CGFloat(column + 1) * stride).rounded() - spacing
          let frame = CGRect(
            x: leftInset + start,
            y: y + CGFloat(row) * (tileHeight + spacing),
            width: end - start,
            height: tileHeight
          )
          items.append(RadiusTabPresentationItem(
            id: "slot:\(descriptor.id)",
            kind: .pinnedTab,
            tabIds: ids,
            groupId: nil,
            title: tab.title.isEmpty ? "New Tab" : tab.title,
            active: ids.contains(state.activeTabId ?? -1),
            pinned: true,
            collapsed: false,
            agentOwnership: .combined(ids.map { tabsById[$0]?.agentOwnership }),
            frame: frame
          ))
        }
      }
      y += CGFloat(rowCount) * tileHeight
        + CGFloat(max(0, rowCount - 1)) * spacing
        + CGFloat(metrics.pinnedSectionBottomInset)
    }

    items.append(contentsOf: orderedDescriptors.compactMap { descriptor in
      let isGroupHeader = descriptor.kind == .groupHeader
      let isGroupSpacer = descriptor.kind == .groupSpacer
      // Follow the surface's shorter bottom edge so collapse preserves the
      // visible gap between the group and the next row.
      let groupSpacerHeight = max(0, metrics.groupSpacerHeight
        - metrics.groupBackgroundBottomPadding
        + metrics.groupSurfaceBottomPadding(collapsed: descriptor.group?.collapsed == true))
      let height = CGFloat(
        isGroupSpacer
          ? groupSpacerHeight
          : isGroupHeader ? metrics.groupHeaderHeight : metrics.rowHeight
      )
      let leftInset = CGFloat(
        isGroupHeader || isGroupSpacer || descriptor.group == nil
          ? metrics.normalLeftInset
          : metrics.groupedLeftInset
      )
      let rightInset = CGFloat(
        isGroupHeader
          ? metrics.groupHeaderRightInset
          : isGroupSpacer
            ? metrics.groupHeaderRightInset
            : descriptor.group == nil ? metrics.normalRightInset : metrics.groupedRightInset
      )
      let frame = CGRect(
        x: leftInset,
        y: y,
        width: max(0, contentWidth - leftInset - rightInset),
        height: height
      )
      y += height + CGFloat(metrics.rowSpacing)

      if isGroupHeader, let group = descriptor.group {
        var previewSources: [String] = []
        var previewCount = 0
        for slot in slotsByGroupID[group.id] ?? [] {
          guard let tab = slot.tabIds.lazy.compactMap({ tabsById[$0] }).first else { continue }
          previewCount += 1
          if previewSources.count < 4 { previewSources.append(tab.favicons.first ?? "") }
        }
        return RadiusTabPresentationItem(
          id: "group:\(group.id)",
          kind: .groupHeader,
          tabIds: group.tabIds,
          groupId: group.id,
          title: group.name,
          active: group.tabIds.contains(state.activeTabId ?? -1),
          pinned: group.pinned,
          collapsed: group.collapsed,
          groupFaviconPreview: .init(sources: previewSources, totalCount: previewCount),
          frame: frame
        )
      }

      if descriptor.kind == .groupEmpty, let group = descriptor.group {
        return RadiusTabPresentationItem(
          id: descriptor.slotID,
          kind: .groupEmpty,
          tabIds: [],
          groupId: group.id,
          title: "No tabs",
          active: false,
          pinned: group.pinned,
          collapsed: false,
          frame: frame
        )
      }

      if isGroupSpacer, let group = descriptor.group {
        return RadiusTabPresentationItem(
          id: descriptor.slotID,
          kind: .groupSpacer,
          tabIds: [],
          groupId: group.id,
          title: "",
          active: false,
          pinned: group.pinned,
          collapsed: false,
          frame: frame
        )
      }

      guard let tab = descriptor.tabIds.compactMap({ tabsById[$0] }).first else { return nil }
      let splitTitle: String
      if descriptor.tabIds.count > 1 {
        let titles = descriptor.tabIds.compactMap { tabsById[$0]?.title }.filter { !$0.isEmpty }
        splitTitle = titles.isEmpty ? "Split Tab" : titles.joined(separator: "  ·  ")
      } else {
        splitTitle = tab.title.isEmpty ? "New Tab" : tab.title
      }
      return RadiusTabPresentationItem(
          id: "slot:\(descriptor.slotID)",
        kind: .tab,
        tabIds: descriptor.tabIds,
        groupId: descriptor.group?.id,
        title: splitTitle,
        active: descriptor.tabIds.contains(state.activeTabId ?? -1),
        pinned: tab.pinned || descriptor.group?.pinned == true,
        collapsed: false,
        segments: slotsByID[descriptor.slotID]?
          .leaves
          .compactMap { leaf in
            guard let segmentTab = tabsById[leaf.tabId] else { return nil }
            let isActive = state.activeTabId != nil
              ? state.activeTabId == leaf.tabId
              : state.splitLayout.focusedCellId == leaf.id
            return RadiusTabSegmentPresentation(
              id: leaf.id,
              tabId: leaf.tabId,
              title: segmentTab.title.isEmpty ? "New Tab" : segmentTab.title,
              active: isActive,
              loading: segmentTab.loading,
              audible: segmentTab.audible,
              muted: segmentTab.muted,
              favicons: segmentTab.favicons,
              faviconStatus: segmentTab.faviconStatus,
              agentOwnership: segmentTab.agentOwnership
            )
          } ?? [],
        agentOwnership: .combined(descriptor.tabIds.map { tabsById[$0]?.agentOwnership }),
        frame: frame
      )
    })
    return items
  }

  public static func contentHeight(
    for items: [RadiusTabPresentationItem],
    metrics: RadiusNativeTabMetrics
  ) -> CGFloat {
    guard let last = items.last else { return 1 }
    return last.frame.maxY + CGFloat(metrics.listBottomInset)
  }

  /// Native layout node IDs may be replaced when a restored slot first splits
  /// or a split collapses. Retain the AppKit row for an unambiguous surviving
  /// collection; this maps view keys only, never tab order or split membership.
  static func continuingRowIDs(previous: [RadiusTabPresentationItem], next: [RadiusTabPresentationItem]) -> [String: String] {
    let previousIDs = Set(previous.map(\.id))
    let nextIDs = Set(next.map(\.id))
    let retired = previous.filter { !nextIDs.contains($0.id) && ($0.kind == .tab || $0.kind == .pinnedTab) }
    guard !retired.isEmpty else { return [:] }
    var previousByTab: [Int: RadiusTabPresentationItem] = [:]
    for item in retired { for tabID in item.tabIds { previousByTab[tabID] = item } }
    var candidates: [String: [String]] = [:]
    for item in next where !previousIDs.contains(item.id) && (item.kind == .tab || item.kind == .pinnedTab) {
      let matches = Set(item.tabIds.compactMap { tabID -> String? in
        guard let old = previousByTab[tabID], old.kind == item.kind, old.groupId == item.groupId else { return nil }
        return old.id
      })
      guard matches.count == 1, let oldID = matches.first else { continue }
      candidates[oldID, default: []].append(item.id)
    }
    // A real merge/separation creates or removes collection tiles. Do not
    // alias multiple rows onto one view in either direction.
    return candidates.reduce(into: [:]) { result, pair in
      if pair.value.count == 1 { result[pair.key] = pair.value[0] }
    }
  }

  public static func motionPlan(
    previous: [RadiusTabPresentationItem],
    next: [RadiusTabPresentationItem]
  ) -> [RadiusTabMotionInstruction] {
    let previousByID = Dictionary(uniqueKeysWithValues: previous.map { ($0.id, $0) })
    let nextByID = Dictionary(uniqueKeysWithValues: next.map { ($0.id, $0) })
    var instructions: [RadiusTabMotionInstruction] = []

    for item in next {
      guard let old = previousByID[item.id] else {
        instructions.append(.insert(
          id: item.id,
          from: item.frame.offsetBy(dx: 0, dy: min(12, item.frame.height)),
          to: item.frame
        ))
        continue
      }
      if old.frame.equalTo(item.frame) {
        instructions.append(.hold(id: item.id, frame: item.frame))
      } else {
        instructions.append(.move(id: item.id, from: old.frame, to: item.frame))
      }
    }

    for item in previous where nextByID[item.id] == nil {
      instructions.append(.remove(
        id: item.id,
        from: item.frame,
        to: item.frame.offsetBy(dx: 0, dy: -min(12, item.frame.height))
      ))
    }
    return instructions
  }
}
