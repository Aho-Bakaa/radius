import AppKit
import XCTest
@testable import RadiusNativeTabs

final class RadiusNativeAgentTabOwnershipTests: XCTestCase {
  @MainActor func testRowAndFaviconClearOwnershipOnReuseWithoutChangingTheTitle() throws {
    _ = NSApplication.shared
    for kind in [RadiusTabPresentationKind.tab, .pinnedTab] {
      func item(_ ownership: RadiusNativeAgentTabOwnership?) -> RadiusTabPresentationItem {
        .init(id: "owned-tab", kind: kind, tabIds: [11], groupId: nil,
          title: "Research", active: false, pinned: kind == .pinnedTab, collapsed: false,
          agentOwnership: ownership, frame: .init(x: 0, y: 0, width: 240, height: 34))
      }
      let row = RadiusNativeTabRowView(item: item(.owned))
      let icon = try XCTUnwrap(row.subviews.compactMap { $0 as? RadiusNativeTabFaviconView }.first)
      XCTAssertEqual(row.accessibilityLabel(), "Research, Agent-owned tab")
      XCTAssertTrue(icon.hasAgentBadge)
      row.item = item(.borrowed)
      XCTAssertEqual(row.accessibilityLabel(), "Research, Agent-controlled tab")
      XCTAssertTrue(icon.hasAgentBadge)
      row.item = item(nil)
      XCTAssertEqual(row.accessibilityLabel(), "Research")
      XCTAssertFalse(icon.hasAgentBadge)
      XCTAssertEqual(row.item.title, "Research")
    }
  }

  @MainActor func testSplitSegmentOwnershipClearsAndDoesNotInterceptInput() throws {
    _ = NSApplication.shared
    func segment(_ ownership: RadiusNativeAgentTabOwnership?) -> RadiusTabSegmentPresentation {
      .init(id: "pane", tabId: 12, title: "User page", active: false, loading: true,
        audible: false, muted: false, favicons: [], agentOwnership: ownership)
    }
    let neighbor = RadiusTabSegmentPresentation(id: "neighbor", tabId: 13, title: "Neighbor",
      active: true, loading: false, audible: false, muted: false, favicons: [])
    func item(_ ownership: RadiusNativeAgentTabOwnership?) -> RadiusTabPresentationItem {
      .init(id: "split", kind: .tab, tabIds: [12, 13], groupId: nil, title: "Split",
        active: true, pinned: false, collapsed: false, segments: [segment(ownership), neighbor],
        agentOwnership: ownership, frame: .init(x: 0, y: 0, width: 240, height: 34))
    }
    let row = RadiusNativeTabRowView(item: item(.borrowed))
    let view = try XCTUnwrap(row.subviews.first { $0.accessibilityIdentifier() == "radius.native-shell.tab.12" })
    let icon = try XCTUnwrap(view.subviews.compactMap { $0 as? RadiusNativeTabFaviconView }.first)
    XCTAssertEqual(view.accessibilityLabel(), "User page, Agent-controlled tab")
    XCTAssertTrue(icon.hasAgentBadge)
    XCTAssertTrue(icon.isLoading, "Ownership must not replace the loading indicator")
    XCTAssertNil(icon.hitTest(.zero))
    row.item = item(nil)
    XCTAssertFalse(icon.hasAgentBadge)
    XCTAssertEqual(view.accessibilityLabel(), "User page")
  }

  func testNativeProtocolRoundTripOmitsAbsentOwnership() throws {
    let owned = RadiusNativeTab(tabId: 1, title: "Page", agentOwnership: .owned)
    XCTAssertEqual(try JSONDecoder().decode(RadiusNativeTab.self, from: JSONEncoder().encode(owned)), owned)
    let user = try JSONDecoder().decode(RadiusNativeTab.self, from: Data("{\"tabId\":2,\"title\":\"Agent-owned tab\"}".utf8))
    XCTAssertNil(user.agentOwnership, "A title cannot grant ownership")
  }

  @MainActor func testStackedSplitRowsAndDragCopiesReactToOwnershipOfAnUndisplayedPane() throws {
    _ = NSApplication.shared
    for pinned in [false, true] { for dark in [false, true] {
      func state(_ ownership: RadiusNativeAgentTabOwnership?) -> RadiusNativeBrowserShellState {
        .init(shellId: "stack-ownership", stackSplitTabFavicons: true, dark: dark,
          activeTabId: 11, tabs: [
            .init(tabId: 11, title: "Front", active: true, pinned: pinned),
            .init(tabId: 12, title: "Back", pinned: pinned),
            .init(tabId: 13, title: "Agent pane", pinned: pinned, agentOwnership: ownership),
          ], splitLayout: .init(slots: [
            .init(id: "split", root: .split(id: "panes", axis: .horizontal,
              children: [11, 12, 13].map { .leaf(id: "cell-\($0)", tabId: $0) }, sizes: nil)),
          ], activeSlotId: "split", focusedCellId: "cell-11"))
      }
      var cache = RadiusSidebarSceneCache()
      func item(_ ownership: RadiusNativeAgentTabOwnership?) throws -> RadiusTabPresentationItem {
        let scene = cache.build(state: state(ownership))
        return try XCTUnwrap((scene.pinnedRows + scene.rows).first { $0.tabIds == [11, 12, 13] })
      }
      let original = try item(nil)
      let row = RadiusNativeTabRowView(item: original)
      let ghost = RadiusNativeTabRowView(item: RadiusTabDragPresentationBuilder.make(source: original).ghostItem)
      for view in [row, ghost] {
        view.applyPresentation(item: view.item, tab: state(nil).tabs.first, group: nil,
          accentColor: .systemBlue, dark: dark, metrics: .radiusDefaults,
          visualStyle: .radiusDefaults, motion: .radiusDefaults, splitFaviconSources: [nil, nil])
        view.layoutSubtreeIfNeeded()
      }
      let stacks = try [row, ghost].map { view in
        try XCTUnwrap(view.subviews.compactMap { $0 as? RadiusNativeSplitFaviconStackView }.first)
      }
      let frames = stacks.map(\.frame)
      for ownership in [nil, .owned, .borrowed, nil, .owned] as [RadiusNativeAgentTabOwnership?] {
        let current = try item(ownership)
        XCTAssertEqual(current.frame, original.frame)
        row.item = current
        ghost.item = RadiusTabDragPresentationBuilder.make(source: current).ghostItem
        for (index, view) in [row, ghost].enumerated() {
          view.layoutSubtreeIfNeeded()
          let stack = stacks[index]
          let badge = try XCTUnwrap(stack.subviews.compactMap { $0 as? NSImageView }.first)
          XCTAssertFalse(stack.isHiddenOrHasHiddenAncestor)
          XCTAssertEqual(stack.hasAgentBadge, ownership != nil)
          XCTAssertEqual(badge.toolTip, ownership?.label)
          XCTAssertEqual(stack.frame, frames[index], "Ownership must not change stack geometry")
          XCTAssertTrue(stack.bounds.contains(badge.frame), "The badge cannot be clipped by the stack")
          XCTAssertNil(stack.hitTest(.zero))
          XCTAssertNil(badge.hitTest(.zero))
          XCTAssertEqual(view.accessibilityLabel(), current.accessibilityTitle)
          let icon = try XCTUnwrap(view.subviews.compactMap { $0 as? RadiusNativeTabFaviconView }.first)
          XCTAssertTrue(icon.isHidden, "The badge must be on the stack, not this hidden icon")
        }
      }
    } }
  }

  @MainActor func testStackOwnershipUpdatesWithIdenticalImagesAndNoFocusAnimation() throws {
    _ = NSApplication.shared
    let stack = RadiusNativeSplitFaviconStackView(frame: .init(x: 0, y: 0, width: 24, height: 20))
    stack.wantsLayer = true
    let images = [NSImage(size: .init(width: 16, height: 16)), NSImage(size: .init(width: 16, height: 16))]
    for dark in [false, true] { for reducedMotion in [false, true] {
      for ownership in [nil, .owned, .borrowed, nil] as [RadiusNativeAgentTabOwnership?] {
        stack.apply(images: images, dark: dark, frontTabId: 11,
          reducedMotion: reducedMotion, agentOwnership: ownership)
        XCTAssertEqual(stack.hasAgentBadge, ownership != nil)
        let badge = try XCTUnwrap(stack.subviews.compactMap { $0 as? NSImageView }.first)
        XCTAssertEqual(badge.toolTip, ownership?.label)
        XCTAssertEqual(badge.contentTintColor, dark ? .white
          : NSColor(srgbRed: 34/255, green: 32/255, blue: 26/255, alpha: 1))
        XCTAssertNil(stack.layer?.animation(forKey: RadiusNativeSplitFaviconStackView.focusFadeKey))
      }
    } }
  }

  func testSidebarSceneAndDragCopiesRetainOwnershipWithoutChangingGeometry() throws {
    for pinned in [false, true] {
      func state(_ ownership: RadiusNativeAgentTabOwnership?) -> RadiusNativeBrowserShellState {
        .init(shellId: "ownership", tabs: [.init(tabId: 11, title: "Research", pinned: pinned,
          agentOwnership: ownership)])
      }
      var cache = RadiusSidebarSceneCache()
      let ordinary = cache.build(state: state(nil))
      let claimed = cache.build(state: state(.owned))
      let row = try XCTUnwrap((claimed.pinnedRows + claimed.rows).first { $0.tabIds == [11] })
      let original = try XCTUnwrap((ordinary.pinnedRows + ordinary.rows).first { $0.tabIds == [11] })
      XCTAssertEqual(row.agentOwnership, .owned)
      XCTAssertEqual(row.frame, original.frame)
      XCTAssertFalse(row.hasSameContent(as: original))
      XCTAssertEqual(RadiusTabDragPresentationBuilder.make(source: row).ghostItem.agentOwnership, .owned)
      XCTAssertEqual(cache.build(state: state(nil)), ordinary)
    }
  }

  func testReleaseDuringDragClearsSavedOwnershipFromCurrentGhostRow() throws {
    let source = RadiusTabPresentationItem(id: "slot:tab:11", kind: .tab, tabIds: [11],
      groupId: nil, title: "Research", active: false, pinned: false, collapsed: false,
      agentOwnership: .owned, frame: .init(x: 8, y: 0, width: 240, height: 34))
    let presentation = RadiusTabDragPresentationBuilder.make(source: source)
    let decision = RadiusTabDragPlacementDecision(placement: .normal(orderIndex: 0),
      previewState: .init(kind: .outside, direction: .down, sourceGroupId: nil,
        targetGroupId: nil, targetGroupTabIndex: nil, targetOrderIndex: 0),
      memory: .init(), sourceGroupPlaceholderSide: nil, sourceOrderIndex: 0,
      structuralProjectionRequired: true, targetItemID: "slot:tab:12", targetPosition: .before)
    for ownership in [RadiusNativeAgentTabOwnership.owned, .borrowed, nil] {
      let state = RadiusNativeBrowserShellState(shellId: "release-during-drag", tabs: [
        .init(tabId: 11, title: "Research", agentOwnership: ownership),
        .init(tabId: 12, title: "User page"),
      ])
      let projection = RadiusTabDragSceneProjector.project(state: state, presentation: presentation,
        source: source, decision: decision)
      XCTAssertNotNil(projection.ghostRowID)
      XCTAssertEqual(projection.ghostItem.agentOwnership, ownership,
        "A current row's nil is an ownership release, not missing metadata")
      XCTAssertEqual(projection.state.tabs.map(\.tabId), [11, 12])
    }
  }
}
