import type { AgentTabsOwnershipSnapshot } from '@shared/tabs/agent-tabs-ownership-store'
export { AgentTabsOwnershipStore, type AgentTabRecord } from '@shared/tabs/agent-tabs-ownership-store'

/** Read-only UI projection. Main owns agent policy for the native window lifetime. */
export class AgentTabsOwnershipProjection {
  private snapshot: AgentTabsOwnershipSnapshot = { revision: -1, tabs: [] }
  private version = 0
  private readonly listeners = new Set<() => void>()
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  readonly getVersion = (): number => this.version
  accept(snapshot: AgentTabsOwnershipSnapshot): void {
    if (snapshot.revision < this.snapshot.revision) return
    this.snapshot = snapshot
    this.version++
    for (const listener of [...this.listeners]) listener()
  }
  get(tabId: number) { return this.snapshot.tabs.find(tab => tab.tabId === tabId)?.record }
  activeControl(tabId: number) { return this.snapshot.tabs.find(tab => tab.tabId === tabId)?.activeControl }
  controlId(tabId: number): string | undefined {
    const lease = this.activeControl(tabId)?.controlLease
    return lease ? `${lease.requestId}:${lease.turnId}` : undefined
  }
  ownership(tabId: number) { return this.get(tabId)?.ownership ?? null }
  /** Main computes active ownership; the aggregate record also includes stale owners. */
  activeOwnership(tabId: number) {
    return this.snapshot.tabs.find(tab => tab.tabId === tabId)?.activeOwnership
  }
  ownedTabIds(): Set<number> {
    return new Set(this.snapshot.tabs.filter(tab => tab.record.ownership === 'owned').map(tab => tab.tabId))
  }
  claimedTabIds(): Set<number> {
    return new Set(this.snapshot.tabs.filter(tab => tab.record.controlState !== 'stale').map(tab => tab.tabId))
  }
}

export const agentTabsOwnershipStore = new AgentTabsOwnershipProjection()
