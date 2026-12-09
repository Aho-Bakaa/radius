import CoreGraphics
import CElectronNativeBrowser
import XCTest
@testable import RadiusBrowserBridge
@testable import RadiusNativeTabs

/// Pure presentation/transport tests. Real AppKit controls and viewports are
/// exercised separately in a fresh-profile linked-engine window.
final class NativeBrowserAppKitProjectionTests: XCTestCase {
  @MainActor func testGroupSectionPolicyIsNotIndividualTabPinning() async throws {
    let value = try await observation()
    let native = try XCTUnwrap(value.catalog.groups.first)
    let state = try projection(value, shell: .init(shellId: "test", tabGroups: [
      .init(id: "project", name: "stale", tabIds: [999], pinned: true,
        kind: "project-chat", projectId: "work", nativeOrderIndex: 0),
    ]), groupIDs: [native.id: "project"])
    XCTAssertTrue(state.tabGroups[0].pinned)
    XCTAssertEqual(state.tabGroups[0].nativeOrderIndex, 0)
    XCTAssertEqual(state.tabGroups[0].tabIds, [100, 101])
    XCTAssertEqual(state.tabGroups[0].name, native.title)
    XCTAssertTrue(state.tabs.allSatisfy { !$0.pinned })
  }
  @MainActor private func observation(empty: Bool = false, revision: UInt64? = nil, unsplit: Bool = false) async throws -> NativeBrowserWindowObservation {
    let fake = FakeBrowser()
    fake.state.tab_count = empty ? 0 : 2
    if empty { fake.state.active_web_contents_id = -1 }
    if let revision { fake.state.model_revision = revision }
    fake.mutateCatalog = { [unowned fake] catalog in
      catalog.view.pointee.state = fake.state
      if unsplit {
        catalog.tabs.pointee.split = .init()
        catalog.tabs.advanced(by: 1).pointee.split = .init()
      }
      if empty { catalog.view.pointee.tab_count = 0; catalog.view.pointee.group_count = 0 }
    }
    let client = try NativeBrowserClient(nativeContentView: fake.nativeView,
      api: FakeBrowser.addingLayout(FakeBrowser.navigationCommandAPI))
    defer { try? client.close() }
    return try await client.readWindowObservation()
  }

  @MainActor func testPinnedEmptyAndPopulatedHeadersRetainApplicationSectionOrder() async throws {
    let value = try await observation()
    let native = try XCTUnwrap(value.catalog.groups.first)
    let empty = RadiusNativeTabGroup(id: "empty", name: "Empty", tabIds: [], pinned: true, nativeOrderIndex: 0)
    let live = RadiusNativeTabGroup(id: "live", name: "Live", tabIds: [100, 101], pinned: true, nativeOrderIndex: 0)
    for headers in [[empty, live], [live, empty]] {
      let state = try projection(value, shell: .init(shellId: "test", tabGroups: headers), groupIDs: [native.id: "live"])
      XCTAssertEqual(state.tabGroups.map(\.id), headers.map(\.id))
      XCTAssertEqual(state.tabs.map(\.tabId), [100, 101])
      XCTAssertEqual(state.tabGroups.first { $0.id == "live" }?.tabIds, [100, 101])
      XCTAssertTrue(state.tabs.allSatisfy { !$0.pinned })
    }
  }

  private func split(_ value: NativeBrowserWindowObservation) throws -> NativeBrowserWindowObservation {
    func id(_ string: String) -> NativeBrowserLayoutID { .init(value: string, utf8: Data(string.utf8)) }
    let layout = NativeBrowserLayout(snapshot: value.snapshot,
      slots: [.init(id: id("slot"), metadataJSON: "null", rootNodeIndex: 0)],
      nodes: [
        .init(id: id("split"), metadataJSON: nil, kind: .horizontal, webContentsID: nil,
          children: [.init(nodeIndex: 1, size: 2), .init(nodeIndex: 2, size: 3)]),
        .init(id: id("cell-é"), metadataJSON: nil, kind: .leaf, webContentsID: 100, children: []),
        .init(id: id("cell-e\u{301}"), metadataJSON: nil, kind: .leaf, webContentsID: 101, children: []),
      ], activeSlotIndex: 0, focusedNodeIndex: 1, tabIDsInOrder: [100, 101])
    return try .init(catalog: value.catalog, activeNavigation: value.activeNavigation, layout: layout)
  }

  private func projection(_ observation: NativeBrowserWindowObservation,
                          shell: RadiusNativeBrowserShellState = .init(shellId: "test"),
                          groupIDs: [NativeBrowserToken: String] = [:]) throws -> RadiusNativeBrowserShellState {
    try RadiusNativeBrowserProjection.make(observation, product: .init(shell: shell, groupIDs: groupIDs), revision: 17)
  }

  @MainActor func testBrowserObservationReplacesStaleProductTabAuthorityWithoutRounding() async throws {
    let value = try await observation()
    let state = try projection(value, shell: .init(nativeRevision: 1, nativeLayoutRevision: 1,
      shellId: "test", profileName: "Profile", spaceSwipeHaptics: false, accentColor: "#123456", dark: true, activeTabId: 999,
      tabs: [.init(tabId: 999, title: "invented", active: true),
             .init(tabId: 100, title: "old title", pinned: true, favicons: ["fixture-icon"],
               faviconStatus: .streaming, agentOwnership: .owned) ]))
    XCTAssertEqual(state.nativeRevision, 9_007_199_254_740_999)
    XCTAssertEqual(state.nativeLayoutRevision, 28)
    XCTAssertEqual(state.tabs.map(\.tabId), [100, 101])
    XCTAssertEqual(state.activeTabId, 100)
    XCTAssertEqual(state.tabs[0].title, value.catalog.tabs[0].title)
    XCTAssertFalse(state.tabs[0].pinned)
    XCTAssertEqual(state.tabs[0].favicons, ["fixture-icon"])
    XCTAssertEqual(state.tabs[0].faviconStatus, .streaming)
    XCTAssertNil(state.tabs[1].faviconStatus)
    XCTAssertEqual(state.tabs[0].agentOwnership, .owned)
    XCTAssertNil(state.tabs[1].agentOwnership)
    XCTAssertEqual(state.tabs[0].url, value.activeNavigation?.visibleURL)
    XCTAssertEqual(state.tabs[0].canGoBack, value.activeNavigation?.flags.contains(.backButtonEnabled))
    XCTAssertTrue(state.tabs[1].muted)
    XCTAssertFalse(state.spaceSwipeHaptics)
    XCTAssertEqual(state.profileName, "Profile")
    XCTAssertEqual(state.accentColor, "#123456")
    XCTAssertTrue(state.dark)
  }

  @MainActor func testUnsupportedSignedRevisionFailsInsteadOfTruncating() async throws {
    let value = try await observation(revision: UInt64.max)
    XCTAssertThrowsError(try projection(value))
  }

  @MainActor func testGroupNameLoadingIsPresentationOnlyAndCannotFollowAStaleName() async throws {
    let value = try await observation()
    let group = try XCTUnwrap(value.catalog.groups.first)
    for name in [group.title, "stale name"] {
      let state = try projection(value, shell: .init(shellId: "test", tabGroups: [
        .init(id: "g", name: name, tabIds: [100, 101], nameLoading: true, nameGeneration: 2),
      ]), groupIDs: [group.id: "g"])
      XCTAssertEqual(state.tabGroups[0].name, group.title)
      XCTAssertEqual(state.tabGroups[0].nameLoading, name == group.title)
      XCTAssertEqual(state.tabGroups[0].nameGeneration, name == group.title ? 2 : nil)
      XCTAssertEqual(state.tabGroups[0].tabIds, [100, 101])
    }
  }

  @MainActor func testEmptyWindowDoesNotInventPageOrViewport() async throws {
    let value = try await observation(empty: true)
    let state = try projection(value)
    XCTAssertNil(state.activeTabId)
    XCTAssertTrue(state.tabs.isEmpty)
    XCTAssertTrue(state.splitLayout.slots.isEmpty)
    XCTAssertFalse(state.singlePaneLayout.enabled)
    XCTAssertNil(state.addressBarPresentation.tabId)
    XCTAssertEqual(try viewports(value, state: state, managed: [], visible: []), [])
  }

  @MainActor func testSplitKeysPreserveByteIdentityAndExactWeights() async throws {
    let value = try split(await observation())
    let state = try projection(value)
    XCTAssertFalse(state.singlePaneLayout.enabled)
    guard case .split(let key, let axis, let children, let sizes) = state.splitLayout.slots[0].root else {
      return XCTFail("native split was flattened")
    }
    XCTAssertEqual(key, RadiusNativeBrowserProjection.viewKey(value.layout.nodes[0].id))
    XCTAssertEqual(axis, .horizontal)
    XCTAssertEqual(sizes, [2, 3])
    XCTAssertEqual(children.flatMap(\.tabIds), [100, 101])
    XCTAssertEqual(value.layout.nodes[1].id.value, value.layout.nodes[2].id.value)
    let first = RadiusNativeBrowserProjection.viewKey(value.layout.nodes[1].id)
    let second = RadiusNativeBrowserProjection.viewKey(value.layout.nodes[2].id)
    XCTAssertNotEqual(first, second)
    XCTAssertEqual(RadiusNativeBrowserPresentationIdentity.layoutID(for: first, in: value), value.layout.nodes[1].id)
    XCTAssertEqual(RadiusNativeBrowserPresentationIdentity.layoutID(for: second, in: value), value.layout.nodes[2].id)
    XCTAssertNil(RadiusNativeBrowserPresentationIdentity.layoutID(for: "unknown", in: value))
    XCTAssertEqual(state.splitLayout.focusedCellId, first)
    XCTAssertEqual(Set(state.splitPaneToolbars.map(\.cellId)).count, 2)
    XCTAssertEqual(state.focusedSplitPaneToolbar?.tabId, 100)
  }

  @MainActor func testExplicitProjectGroupBindingPreservesAnnotationsAndEmptyProjects() async throws {
    let value = try await observation()
    let token = try XCTUnwrap(value.catalog.groups.first?.id)
    let state = try projection(value, shell: .init(shellId: "test", tabGroups: [
      .init(id: "project", name: "old", tabIds: [999], collapsed: true, kind: "project",
        managed: true, projectId: "product-project", workspaceKind: "worktree"),
      .init(id: "empty", name: "Empty project", tabIds: [], emptyGroupOrderIndex: 3),
    ], tabSections: [.init(id: "section", title: "Projects", groupIds: ["project", "empty"]) ]), groupIDs: [token: "project"])
    XCTAssertEqual(state.tabGroups[0].tabIds, [100, 101])
    XCTAssertEqual(state.tabGroups[0].name, value.catalog.groups[0].title)
    XCTAssertEqual(state.tabGroups[0].color, "green")
    XCTAssertFalse(state.tabGroups[0].collapsed)
    XCTAssertTrue(state.tabGroups[0].managed)
    XCTAssertEqual(state.tabGroups[0].projectId, "product-project")
    XCTAssertEqual(state.tabGroups[0].workspaceKind, "worktree")
    XCTAssertEqual(state.tabGroups[1].emptyGroupOrderIndex, 3)
    XCTAssertEqual(state.tabSections[0].groupIds, ["project", "empty"])
  }

  @MainActor func testUnboundPopulatedProjectAndDuplicateAnnotationsFailExplicitly() async throws {
    let value = try await observation()
    XCTAssertThrowsError(try projection(value, shell: .init(shellId: "test",
      tabGroups: [.init(id: "unbound", name: "Project", tabIds: [100]) ])))
    XCTAssertThrowsError(try projection(value, shell: .init(shellId: "test",
      tabs: [.init(tabId: 100, title: "one"), .init(tabId: 100, title: "two") ])))
  }

  @MainActor func testClosingLastGroupedTabDoesNotRejectStaleProductAnnotations() async throws {
    let value = try await observation(empty: true)
    let state = try projection(value, shell: .init(shellId: "test", tabGroups: [
      .init(id: "project", name: "Radius", tabIds: [100, 101], kind: "project-chat",
        managed: true, projectId: "radius", emptyGroupOrderIndex: 2),
      .init(id: "ordinary", name: "Research", tabIds: [100, 101]),
    ]))
    XCTAssertTrue(state.tabs.isEmpty)
    XCTAssertEqual(state.tabGroups.map(\.id), ["project"])
    XCTAssertEqual(state.tabGroups[0].tabIds, [])
    XCTAssertEqual(state.tabGroups[0].emptyGroupOrderIndex, 2)
    XCTAssertEqual(state.tabGroups[0].projectId, "radius")
  }

  @MainActor func testUnboundGroupWithMixedClosedAndLiveMembersStillFails() async throws {
    let value = try await observation()
    XCTAssertThrowsError(try projection(value, shell: .init(shellId: "test", tabGroups: [
      .init(id: "wrong-binding", name: "Radius", tabIds: [999, 100], kind: "project-chat")
    ])))
  }

  @MainActor func testStaleAddressAndToolbarDecorationsDoNotFollowSelection() async throws {
    let value = try await observation()
    let state = try projection(value, shell: .init(shellId: "test",
      singlePaneLayout: .init(targetWebContentsId: 999, permissionPromptId: "wrong-page"),
      addressBarPresentation: .init(tabId: 100, url: "stale URL", displayTitle: "wrong title", loadProgress: 0.7)))
    XCTAssertNil(state.singlePaneLayout.permissionPromptId)
    XCTAssertNil(state.addressBarPresentation.displayTitle)
    XCTAssertEqual(state.addressBarPresentation.url, value.activeNavigation?.visibleURL)
  }

  @MainActor func testMatchingDecorationsRemainOnTheirNativeTarget() async throws {
    let value = try await observation()
    let url = try XCTUnwrap(value.activeNavigation?.visibleURL)
    let state = try projection(value, shell: .init(shellId: "test",
      singlePaneLayout: .init(targetWebContentsId: 100, bookmarksVisible: true,
        terminalActionVisible: true, terminalActionEnabled: true, permissionPromptId: "prompt"),
      addressBarPresentation: .init(tabId: 100, url: url, displayTitle: "Product label")))
    XCTAssertTrue(state.singlePaneLayout.bookmarksVisible)
    XCTAssertTrue(state.singlePaneLayout.terminalActionEnabled)
    XCTAssertEqual(state.singlePaneLayout.permissionPromptId, "prompt")
    XCTAssertEqual(state.addressBarPresentation.displayTitle, "Product label")
    XCTAssertEqual(state.singlePaneLayout.layoutRevision, 17)
  }

  private func viewports(_ value: NativeBrowserWindowObservation, state: RadiusNativeBrowserShellState,
                         managed: [Int], visible: [Int], panes: [RadiusNativeBrowserSplitViewportGeometry] = [],
                         revision: Int = 17) throws -> [NativeBrowserViewport] {
    let layout = RadiusNativeBrowserGeometryEngine.layout(windowContentBounds: CGRect(x: 0, y: 0, width: 1200, height: 800),
      sidebarWidth: 248, sidebarMinimumWidth: 212, sidebarMaximumWidth: 360, sidebarCollapsed: false,
      contentFullscreen: false, input: state.singlePaneLayout)
    let geometry = RadiusNativeBrowserGeometry(shellId: "test", layoutRevision: revision,
      nativeLayoutRevision: state.nativeLayoutRevision, sequence: 1, layout: layout, splitViewports: panes,
      viewportVisibilityAuthoritative: true, managedViewportTargetWebContentsIds: managed,
      visibleViewportTargetWebContentsIds: visible)
    return try RadiusNativeBrowserViewportProjection.make(geometry, state: state, observation: value)
  }

  @MainActor func testSingleViewportUsesNativeMembershipAndAppKitTopLeftGeometry() async throws {
    let value = try await observation(), state = try projection(value)
    let result = try viewports(value, state: state, managed: [100], visible: [100])
    // The current layout keeps the six-DIP trailing browser-card inset too.
    XCTAssertEqual(result, [.init(webContentsID: 100, x: 254, y: 44, width: 940, height: 750,
      corners: .init(topLeft: 0, topRight: 0, bottomRight: 10, bottomLeft: 10))])
    XCTAssertThrowsError(try viewports(value, state: state, managed: [101], visible: [101]))
    XCTAssertThrowsError(try viewports(value, state: state, managed: [100], visible: [100], revision: 16))
    XCTAssertFalse(try XCTUnwrap(viewports(value, state: state, managed: [100], visible: []).first).visible)
  }

  @MainActor func testSplitViewportRejectsWrongCellAndQuantizesSharedEdges() async throws {
    let value = try split(await observation()), state = try projection(value)
    let key = { (index: Int) in RadiusNativeBrowserProjection.viewKey(value.layout.nodes[index].id) }
    let panes: [RadiusNativeBrowserSplitViewportGeometry] = [
      .init(cellId: key(1), tabId: 100, targetWebContentsId: 100, viewportRect: CGRect(x: 10.3, y: 40, width: 200.3, height: 100)),
      .init(cellId: key(2), tabId: 101, targetWebContentsId: 101, viewportRect: CGRect(x: 210.6, y: 40, width: 200.3, height: 100)),
    ]
    let result = try viewports(value, state: state, managed: [100, 101], visible: [100, 101], panes: panes)
    XCTAssertEqual(result[0].x + result[0].width, result[1].x)
    XCTAssertThrowsError(try viewports(value, state: state, managed: [100, 101], visible: [100, 101], panes: [
      .init(cellId: key(2), tabId: 100, targetWebContentsId: 100, viewportRect: .init(x: 0, y: 0, width: 10, height: 10)), panes[1],
    ]))
    XCTAssertThrowsError(try viewports(value, state: state, managed: [100, 101], visible: [100, 101], panes: [panes[0]]))
  }

  @MainActor func testReorderUsesShownNativeAnchorAfterRemovingSource() async throws {
    let value = try await observation(), state = try projection(value)
    let group = try XCTUnwrap(state.tabGroups.first?.id)
    let after = try RadiusNativeReorderPlacement.make(tabID: 100, ids: [100], targetID: 101,
      targetGroup: group, targetPinned: false, position: .after, shown: value, presentation: state)
    XCTAssertEqual(after.ids, [100])
    XCTAssertEqual(after.index, 1)
    let before = try RadiusNativeReorderPlacement.make(tabID: 101, ids: [], targetID: 100,
      targetGroup: group, targetPinned: false, position: .before, shown: value, presentation: state)
    XCTAssertEqual(before.ids, [101])
    XCTAssertEqual(before.index, 0)
    XCTAssertEqual(value.catalog.tabs.map(\.webContentsID), [100,101])
  }

  @MainActor func testReorderRejectsMembershipTransitionsAndInvalidAnchors() async throws {
    let value = try await observation(), state = try projection(value)
    let group = try XCTUnwrap(state.tabGroups.first?.id)
    for (ids, target, targetGroup, pinned): ([Int], Int, String?, Bool) in [
      ([100], 101, nil, false), ([100], 101, group, true),
      ([100], 100, group, false), ([100,100], 101, group, false),
      ([999], 101, group, false), ([100], 999, group, false),
    ] {
      XCTAssertThrowsError(try RadiusNativeReorderPlacement.make(tabID: 100, ids: ids, targetID: target,
        targetGroup: targetGroup, targetPinned: pinned, position: .after, shown: value, presentation: state))
    }
  }

  @MainActor func testGroupPlacementResolvesShownNativeTokenAndMemberCut() async throws {
    let value = try await observation(unsplit:true), state = try projection(value)
    let group = try XCTUnwrap(state.tabGroups.first), nativeID = try XCTUnwrap(value.catalog.groups.first?.nativeGroupID)
    let move = try RadiusNativeGroupPlacement.make(tabID:100,ids:[100],targetID:101,targetGroup:group.id,
      groupIndex:1,targetPinned:false,position:.after,shown:value,presentation:state,groupIDs:[:])
    XCTAssertEqual(move.id,100);XCTAssertEqual(move.group,nativeID);XCTAssertEqual(move.index,1)
    let token = try XCTUnwrap(value.catalog.groups.first?.id)
    let projectState = try projection(value,shell:.init(shellId:"test",tabGroups:[
      .init(id:"product-project",name:"Project",tabIds:[100,101],kind:"project")]),groupIDs:[token:"product-project"])
    let mapped = try RadiusNativeGroupPlacement.make(tabID:101,ids:[101],targetID:100,targetGroup:"product-project",
      groupIndex:0,targetPinned:false,position:.before,shown:value,presentation:projectState,groupIDs:[token:"product-project"])
    XCTAssertEqual(mapped.group,nativeID);XCTAssertEqual(mapped.index,0)
    XCTAssertThrowsError(try RadiusNativeGroupPlacement.make(tabID:101,ids:[101],targetID:100,targetGroup:"product-project",
      groupIndex:0,targetPinned:false,position:.before,shown:value,presentation:projectState,groupIDs:[:]))
  }

  @MainActor func testGroupPlacementRejectsMissingGroupAndPartialOrInvalidInputs() async throws {
    let value = try await observation(unsplit:true), state = try projection(value)
    let group = try XCTUnwrap(state.tabGroups.first?.id)
    for (ids,groupID,index,pinned):([Int],String?,Int?,Bool) in [
      ([100],"missing",0,false),([100],group,nil,false),([100],group,-1,false),
      ([100],group,2,false),([100],group,0,true),([100,101],group,0,false),([100,100],group,0,false)
    ] {
      XCTAssertThrowsError(try RadiusNativeGroupPlacement.make(tabID:100,ids:ids,targetID:101,
        targetGroup:groupID,groupIndex:index,targetPinned:pinned,position:.after,
        shown:value,presentation:state,groupIDs:[:]))
    }
    let leave = try RadiusNativeGroupPlacement.make(tabID:100,ids:[100],targetID:101,targetGroup:nil,
      groupIndex:nil,targetPinned:false,position:.after,shown:value,presentation:state,groupIDs:[:])
    XCTAssertNil(leave.group);XCTAssertEqual(leave.index,1)
    XCTAssertThrowsError(try RadiusNativeGroupPlacement.make(tabID:100,ids:[100],targetID:100,targetGroup:nil,
      groupIndex:nil,targetPinned:false,position:.after,shown:value,presentation:state,groupIDs:[:]))
  }

  func testUngroupPlacementUsesWholeTargetGroupBoundary() throws {
    let snapshot = NativeBrowserSnapshot(.init(model_revision:7,layout_revision:4,
      window_session_id:3,active_web_contents_id:100,tab_count:3,reserved:0),owner:UUID())
    let group = NativeBrowserToken(.init(high:1,low:2))
    let tabs: [NativeBrowserTab] = [100,101,102].map { id in
      .init(webContentsID:id,flags:id == 100 ? [.active,.selected] : [],
        group:group,split:nil,title:"Tab \(id)",url:"about:blank")
    }
    let catalog = NativeBrowserCatalog(snapshot:snapshot,tabs:tabs,
      groups:[.init(id:group,nativeGroupID:3,collapsed:false,color:1,title:"A")])
    func key(_ value:String) -> NativeBrowserLayoutID { .init(value:value,utf8:Data(value.utf8)) }
    let layout = NativeBrowserLayout(snapshot:snapshot,
      slots:tabs.enumerated().map {.init(id:key("slot:\($0.offset)"),metadataJSON:"null",rootNodeIndex:$0.offset)},
      nodes:tabs.map {.init(id:key("cell:\($0.webContentsID)"),metadataJSON:nil,kind:.leaf,
        webContentsID:$0.webContentsID,children:[])},activeSlotIndex:0,focusedNodeIndex:0,
      tabIDsInOrder:tabs.map(\.webContentsID))
    let navigation = NativeBrowserNavigation(snapshot:snapshot,webContentsID:100,navigationRevision:1,
      presentationRevision:1,document:nil,flags:[],currentIndex:nil,committedIndex:nil,pendingIndex:nil,
      pendingEntryID:nil,committedURL:"about:blank",visibleURL:"about:blank",pendingURL:"",entries:[])
    let shown = try NativeBrowserWindowObservation(catalog:catalog,activeNavigation:navigation,layout:layout)
    let state = try projection(shown)
    for target in [101,102] {
      for position in [RadiusNativeDropPosition.before,.after] {
        let placement = try RadiusNativeGroupPlacement.make(tabID:100,ids:[100],targetID:target,
          targetGroup:nil,groupIndex:nil,targetPinned:false,position:position,
          shown:shown,presentation:state,groupIDs:[:])
        XCTAssertNil(placement.group)
        XCTAssertEqual(placement.index,position == .before ? 0 : 2)
      }
    }
  }

  @MainActor func testGroupPlacementRequiresWholeSplitAndHandlesOnlyCollection() async throws {
    let value = try await observation(), state = try projection(value)
    let group = try XCTUnwrap(state.tabGroups.first?.id)
    XCTAssertThrowsError(try RadiusNativeGroupPlacement.make(tabID:100,ids:[100],targetID:101,
      targetGroup:group,groupIndex:0,targetPinned:false,position:.before,
      shown:value,presentation:state,groupIDs:[:]))
    let noop = try RadiusNativeGroupPlacement.make(tabID:100,ids:[101,100],targetID:100,
      targetGroup:group,groupIndex:0,targetPinned:false,position:.before,
      shown:value,presentation:state,groupIDs:[:])
    XCTAssertEqual(noop.index,0)
    let leave = try RadiusNativeGroupPlacement.make(tabID:100,ids:[100,101],targetID:100,
      targetGroup:nil,groupIndex:nil,targetPinned:false,position:.after,
      shown:value,presentation:state,groupIDs:[:])
    XCTAssertNil(leave.group);XCTAssertEqual(leave.index,0)
  }

  @MainActor func testIntentDeliveryChoosesTypedOrLegacyExactlyOnce() {
    var native = 0, legacy = 0
    let envelope = RadiusNativeShellIntentEnvelope(sourceRevision: 3, sourceNativeRevision: 4,
      sourceNativeLayoutRevision: 5, shellId: "test")
    let typed = RadiusNativeIntentDelivery.native { intent, received in
      XCTAssertEqual(intent.action, .activateTab)
      XCTAssertEqual(received, envelope)
      native += 1
    }
    typed.deliver(.activateTab(tabId: 100), envelope: envelope)
    XCTAssertEqual(native, 1)
    XCTAssertEqual(legacy, 0)
    RadiusNativeIntentDelivery.legacyJSON { json in
      XCTAssertEqual(json["commandId"] as? String, envelope.commandId)
      legacy += 1
    }.deliver(.activateTab(tabId: 100), envelope: envelope)
    XCTAssertEqual(native, 1)
    XCTAssertEqual(legacy, 1)
  }
}
