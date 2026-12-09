import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseBrowserClaimTabInput } from '../../src/main/features/browser-harness/operations/browser-harness-inputs.ts'
import { prepareBrowserClaimTabArguments } from '../../src/main/lib/browser-use/prepare-arguments.ts'
import { AgentTabsOwnershipStore } from '../../src/shared/tabs/agent-tabs-ownership-store.ts'

const repoRoot = join(import.meta.dirname, '../../..')

async function source(path: string): Promise<string> {
  return readFile(join(repoRoot, path), 'utf8')
}

async function sourceOperationsAggregate(): Promise<string> {
  const root = join(repoRoot, 'radius/src/main/features/browser-harness/operations')
  const files = await readdir(root, { withFileTypes: true })
  const sources = await Promise.all(
    files
      .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
      .map((entry) => readFile(join(root, entry.name), 'utf8')),
  )
  return sources.join('\n')
}

test('the retired renderer agent-command path is absent from the production contract', async () => {
  const contract = await source('radius/src/shared/tabs/agent-tabs.ts')
  assert.doesNotMatch(contract, /AGENT_TABS_COMMAND_CHANNEL|AGENT_TABS_REPLY_CHANNEL_PREFIX|agentTabsReplyChannel/)
  for (const filename of ['agent-tabs-renderer-service.ts', 'agent-tabs-snapshots.ts']) {
    assert.equal(existsSync(join(repoRoot, 'radius/src/renderer/features/tabs/agent-tabs', filename)), false)
  }
})

test('agent tabs unavailable detection prefers the typed error sentinel', async () => {
  const shared = await source('radius/src/main/features/browser-harness/operations/shared.ts')
  const controller = await source('radius/src/main/features/browser-harness/agent-tabs/agent-tabs-controller.ts')
  const contract = await source('radius/src/shared/tabs/agent-tabs.ts')

  assert.match(contract, /AGENT_TABS_ERROR_UNAVAILABLE = 'agent-tabs\/unavailable'/)
  assert.match(contract, /code\?: AgentTabsErrorCode/)
  assert.match(shared, /response\.code === AGENT_TABS_ERROR_UNAVAILABLE/)
  assert.match(controller, /AGENT_TABS_ERROR_UNAVAILABLE/)
})

test('claimed tab indicator ids include all agent-controlled tabs', () => {
  const store = new AgentTabsOwnershipStore()

  store.set(10, { ownership: 'owned' })
  store.set(20, { ownership: 'borrowed' })

  assert.deepEqual([...store.ownedTabIds()], [10])
  assert.deepEqual([...store.claimedTabIds()], [10, 20])
})

test('workspace closure prunes native-absent agent claims in one publication', () => {
  const store = new AgentTabsOwnershipStore()
  store.set(10, { ownership: 'owned' })
  store.set(20, { ownership: 'borrowed' })
  store.set(30, { ownership: 'owned' })
  let publications = 0
  const unsubscribe = store.subscribe(() => { publications += 1 })
  store.prune(new Set([30]))
  assert.deepEqual([...store.claimedTabIds()], [30])
  assert.equal(publications, 1)
  store.prune(new Set([30]))
  assert.equal(publications, 1)
  unsubscribe()
})

test('owner-scoped stale state cannot clear another active agent owner', () => {
  const store = new AgentTabsOwnershipStore()

  store.set(10, { ownership: 'owned' }, 'owner-a')
  store.set(10, { ownership: 'borrowed' }, 'owner-b')
  assert.equal(store.activeOwnership(10), 'owned')
  store.setOwnerControlState('owner-a', 'stale')
  assert.equal(store.activeOwnership(10), 'borrowed')

  assert.deepEqual([...store.claimedTabIds()], [10])
  assert.deepEqual([...store.ownedTabIds()], [10])
  assert.equal(store.get(10, 'owner-a')?.controlState, 'stale')
  assert.equal(store.get(10, 'owner-b')?.controlState, 'active')

  store.setOwnerControlState('owner-b', 'stale')
  assert.equal(store.activeOwnership(10), undefined)
  assert.deepEqual([...store.claimedTabIds()], [])
  assert.deepEqual([...store.ownedTabIds()], [10])
})

test('owner release and popup inheritance preserve unrelated ownership records', () => {
  const store = new AgentTabsOwnershipStore()

  store.set(10, { ownership: 'owned' }, 'owner-a')
  store.set(10, { ownership: 'borrowed' }, 'owner-b')
  store.copyOwners(10, 20)
  assert.equal(store.activeOwnership(20), 'owned')
  store.deleteOwner('owner-a')

  assert.equal(store.get(10, 'owner-a'), undefined)
  assert.equal(store.get(20, 'owner-a'), undefined)
  assert.equal(store.get(10, 'owner-b')?.ownership, 'borrowed')
  assert.equal(store.get(20, 'owner-b')?.ownership, 'borrowed')
  assert.deepEqual([...store.claimedTabIds()], [10, 20])
  assert.equal(store.activeOwnership(20), 'borrowed')
  store.deleteOwner('owner-b')
  assert.equal(store.activeOwnership(10), undefined)
  assert.equal(store.activeOwnership(20), undefined)
})

test('turn registry cleanup leaves browser target lifetime to the session layer', async () => {
  const turnRegistry = await source('radius/src/main/features/browser-harness/rpc/browser-harness-turn-registry.ts')
  const sessionRegistry = await source('radius/src/main/features/browser-harness/session/session-registry.ts')
  const chatTurnService = await source('radius/src/main/lib/chat/chat-turn-service.ts')

  // The turn registry is authorization-only. Owned target lifetime stays on
  // the session registry, while claimed borrowed user tabs are released by
  // chat turn cleanup so their claimed-tab chrome cannot linger.
  assert.doesNotMatch(turnRegistry, /clearBrowserHarnessTargetCacheForTurn/)
  assert.match(sessionRegistry, /disposeByConversation/)
  assert.match(sessionRegistry, /SESSION_IDLE_TTL_MS/)
  assert.match(sessionRegistry, /sweepIdle/)
  assert.match(chatTurnService, /releaseAgentControlledTabsAtTurnEnd\(active\)/)
})

test('agent tabs controller routes through the browser harness turn registry', async () => {
  const controller = await source('radius/src/main/features/browser-harness/agent-tabs/agent-tabs-controller.ts')
  const factory = await source('radius/src/main/features/browser-harness/session/wiring.ts')
  const registry = await source('radius/src/main/features/browser-harness/rpc/browser-harness-turn-registry.ts')
  const operations = await sourceOperationsAggregate()
  const runtime = await source('radius/src/main/features/browser-harness/user-runtime/facades/browser.ts')

  assert.match(controller, /getBrowserHarnessTurn\(lease\)/)
  assert.doesNotMatch(controller, /AGENT_TABS_COMMAND_CHANNEL|agentTabsReplyChannel|\.send\(/)
  assert.match(controller, /service\.handleCommand\(command\)/)
  assert.match(controller, /kind: 'resolve'/)
  assert.match(controller, /kind: 'commitClaim'/)
  assert.doesNotMatch(controller, /kind: 'focus'/)
  assert.doesNotMatch(runtime, /focus:\s*async/)
  // The controller dispatches main-owned policy — target identity lives on the
  // session, and the WebContents is resolved from authoritative fork identity
  // in the session page factory, never inferred via registry diffing.
  assert.doesNotMatch(controller, /browserTabRegistry/)
  assert.doesNotMatch(controller, /rememberAgentSelectedTargetWebContents/)
  assert.match(controller, /sendTo\(webContents: WebContents/)
  assert.match(controller, /rendererHostsByOwner/)
  assert.match(controller, /controlStateByOwner/)
  assert.match(controller, /pendingMutationsByOwner/)
  assert.match(controller, /state === 'revoked'/)
  assert.match(controller, /sendTo\(webContents, \{ kind: 'setControlState', state, ownerId \}\)/)
  assert.match(controller, /sendTo\(webContents, \{ kind: 'releaseOwner', ownerId \}\)/)
  assert.match(controller, /openOwnedTab/)
  assert.match(factory, /\.getBrowserTab\?\.\(browserTabId\)/)
  assert.match(factory, /resolveOwnedPageWebContents/)
  assert.match(registry, /registerBrowserHarnessTurn/)
  assert.match(registry, /getBrowserHarnessTurn/)
  assert.match(operations, /agentTabsController\.claim/)
  assert.match(operations, /agentTabsController\.list/)
  assert.match(runtime, /open: async \(input: Omit<AgentTabsOpenCommand/)
  assert.match(runtime, /claim: async \(input: Omit<AgentTabsClaimCommand/)
  assert.match(runtime, /release: async \(input: Omit<AgentTabsReleaseCommand/)
})

test('browser_claim_tab may start from a chat context while claiming a browser tab', async () => {
  const claimTab = await source('radius/src/main/features/browser-harness/operations/claim-tab.ts')
  const sessionTabs = await source('radius/src/main/features/browser-harness/operations/session-tabs.ts')
  const controller = await source('radius/src/main/features/browser-harness/agent-tabs/agent-tabs-controller.ts')

  assert.match(claimTab, /agentTabsController\.claim\(context, \{ tabId, browserTabId, targetId, url \}\)/)
  assert.match(claimTab, /bindClaimedSnapshotToSession\(context, live\.tab\)/)
  // The renderer can commit the chat page itself when a renderer handle collides
  // with the chat tab's native id; the claim path must refuse it before binding.
  assert.match(claimTab, /isChatSurfaceUrl\(live\.tab\.url\)/)
  assert.match(claimTab, /cannot claim the chat page target/)
  assert.match(claimTab, /normalizeAgentTabSnapshot\(live\.tab\)/)
  assert.match(claimTab, /statePart\('browser_claim_tab observation', observe\(webContents, context\)\)/)
  // Claiming never asserts on the STARTING context (the chat page is a legal
  // starting point); the chat-surface guard applies to the claim TARGET, both
  // before main ownership is committed and after WebContents resolution.
  assert.doesNotMatch(claimTab, /assertBrowserHarnessTargetAllowed\(context\)/)
  assert.doesNotMatch(claimTab, /grouped the tab/)
  assert.match(controller, /isChatSurfaceUrl\(resolveResponse\.tab\.url\)/)
  assert.match(sessionTabs, /isChatSurfaceUrl\(wc\.getURL\(\)\)/)
  assert.match(claimTab, /isChatSurfaceUrl\(requested\.url\)/)
  assert.match(claimTab, /isChatSurfaceUrl\(resolved\.getURL\(\)\)/)
})

test('main agent policy owns mutations while renderer bridge only projects control state', async () => {
  const bridge = await source('radius/src/renderer/features/tabs/agent-tabs/renderer-agent-tabs-bridge-service.ts')
  const store = await source('radius/src/shared/tabs/agent-tabs-ownership-store.ts')
  const groups = await source('radius/src/renderer/features/tabs/groups/tab-groups.ts')
  const groupObservation = await source('radius/src/shared/tabs/tab-group-observation.ts')
  const runtime = await source('radius/src/renderer/features/tabs/hooks/use-contentview-runtime.ts')
  const workspaceModel = await source('radius/src/renderer/features/tabs/workspace/tab-workspace-model.ts')
  const sidebarGroupDrag = await source('radius/src/renderer/features/tabs/hooks/use-sidebar-group-drag-controller.ts')
  const tabsBar = await source('radius/src/renderer/features/tabs/components/tabs-bar.tsx')
  const sidebar = await source('radius/src/renderer/features/tabs/components/tabs-sidebar.tsx')
  const sidebarGroupHeader = await source('radius/src/renderer/features/tabs/components/tabs-sidebar-group-header-row.tsx')
  const sidebarTab = await source('radius/src/renderer/features/tabs/components/tabs-sidebar-ungrouped-tab-row.tsx')
  const sidebarPinned = await source('radius/src/renderer/features/tabs/components/tabs-sidebar-pinned-section.tsx')
  const css = await source('radius/src/renderer/shared/styles/browser-shell.css')

  assert.doesNotMatch(bridge, /AgentTabsRendererService|handleCommand|subscribePopupOpened/)
  assert.match(bridge, /agentTabsOwnershipStore/)
  assert.match(bridge, /this\.source\.subscribe/)
  assert.match(bridge, /this\.projection\.accept\(snapshot\)/)
  assert.doesNotMatch(bridge, /React\./)
  assert.match(store, /ownership: AgentTabOwnership/)
  assert.match(store, /groupTitle\?: string/)
  assert.match(store, /claimedTabIds\(\): Set<number>/)
  const native = await source('radius/src/main/features/browser-harness/agent-tabs/native-agent-tabs-service.ts')
  assert.match(native, /type: 'materialize', tabId: tab\.id/)
  assert.match(native, /type: 'groupTabs', wcIds: \[id\]/)
  assert.match(native, /ownership: 'owned'/)
  assert.match(native, /ownership: existing\?\.ownership \?\? 'borrowed'/)
  assert.match(groups, /export \{ isProjectFolderTabGroup, type TabGroup \} from '@shared\/tabs\/tab-group-observation'/)
  assert.match(groupObservation, /kind\?: 'user' \| 'project-chat' \| 'agent'/)
  assert.match(runtime, /const model = workspaceModelRef\.current[\s\S]*?model\.createGroup\(tabId, options\)/)
  assert.match(workspaceModel, /type:\s*'groupTabs'[\s\S]*tabs:\s*groupTabIds/)
  assert.match(workspaceModel, /collapsed: options\?\.collapsed/)
  assert.match(workspaceModel, /metadata: nativeMetadataForGroup/)
  assert.match(sidebarGroupDrag, /group\.kind !== 'agent'/)
  assert.match(sidebar, /agentClaimedGroupIds/)
  assert.match(sidebarGroupHeader, /state\.agentClaimedGroupIds\.has\(item\.group\.id\)/)
  assert.match(sidebarGroupHeader, /data-agent-claimed=/)
  assert.match(tabsBar, /agentClaimedGroupIds/)
  assert.match(tabsBar, /data-agent-claimed=/)
  assert.match(sidebarTab, /data-agent-claimed=/)
  assert.match(sidebarPinned, /data-agent-claimed=/)
  assert.doesNotMatch(css, /data-agent-claimed='true'/)
  assert.doesNotMatch(css, /agent-tab-claimed-glow-pulse/)
})

test('browser_claim_tab accepts browserTabId and numeric tab ids from tools', () => {
  assert.deepEqual(parseBrowserClaimTabInput({ tabId: 3 }), {
    tabId: '3',
    browserTabId: undefined,
    targetId: undefined,
    url: undefined,
  })
  assert.deepEqual(parseBrowserClaimTabInput({ browserTabId: 5 }), {
    tabId: undefined,
    browserTabId: '5',
    targetId: undefined,
    url: undefined,
  })
  assert.deepEqual(prepareBrowserClaimTabArguments({ browserTabId: 6, tabId: 3 }), {
    tabId: '3',
    browserTabId: '6',
  })
})

test('browser_claim_tab cannot report a grouped-tab target failure after mutating ownership', async () => {
  const controller = await source('radius/src/main/features/browser-harness/agent-tabs/agent-tabs-controller.ts')
  const claimTab = await source('radius/src/main/features/browser-harness/operations/claim-tab.ts')
  const resolveIndex = controller.indexOf("kind: 'resolve'")
  const guardIndex = controller.indexOf('isChatSurfaceUrl(resolveResponse.tab.url)')
  const commitIndex = controller.indexOf("kind: 'commitClaim'")

  // resolve → chat-surface guard → commitClaim: main ownership is only
  // mutated after the target is known to be claimable.
  assert.ok(resolveIndex >= 0)
  assert.ok(guardIndex > resolveIndex)
  assert.ok(commitIndex > guardIndex)
  assert.doesNotMatch(claimTab, /grouped the tab but could not resolve/)

  // WebContents resolution runs after commitClaim, so a binding failure must
  // roll the committed claim back (best-effort release) instead of leaving
  // durable claimed-tab chrome behind.
  const sessionTabs = await source('radius/src/main/features/browser-harness/operations/session-tabs.ts')
  assert.match(sessionTabs, /export async function bindClaimedSnapshotToSession/)
  assert.match(sessionTabs, /\.release\(context, \{ \.\.\.identity, closeOwned: false \}\)/)
  assert.match(claimTab, /bindClaimedSnapshotToSession\(context, live\.tab\)/)

  // bindSnapshotToSession captures the session BEFORE the async WebContents
  // resolution and re-checks disposal after it: a conversation disposed
  // mid-resolve must fail the bind (rolled back above), not mint a phantom
  // session that outlives its already-fired disposal IPC.
  const captureIndex = sessionTabs.indexOf('const session = browserSessions.for(context)')
  const resolveAwaitIndex = sessionTabs.indexOf('await resolveSnapshotWebContents')
  const disposedCheckIndex = sessionTabs.indexOf('session.isDisposed()')
  assert.ok(captureIndex >= 0)
  assert.ok(resolveAwaitIndex > captureIndex)
  assert.ok(disposedCheckIndex > resolveAwaitIndex)
})
