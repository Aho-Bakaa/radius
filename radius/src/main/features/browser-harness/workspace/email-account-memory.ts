import { session, type WebContents } from 'electron'
import { getProfileRegistry } from '@main/features/profiles/registry/profile-registry'
import type { RadiusAgentHostBrowserHarnessContext } from '@shared/agent-runtime/agent-host-contracts'

import { getBrowserPageSession } from '../page-session/index.ts'
import { withBrowserOperationTimeout } from '../page-session/operation-scope.ts'
import { activeBrowserHarnessLeaseProfileId } from '../rpc/browser-harness-control-lease.ts'
import { gmailReopenUrl, listRememberedEmailAccounts, readGmailAccountLabel, rememberGmailAccount } from './remembered-email.ts'

function persistentProfileSession(context: RadiusAgentHostBrowserHarnessContext | undefined) {
  const profileId = activeBrowserHarnessLeaseProfileId(context?.controlLease)
  if (!profileId) return null
  const profile = getProfileRegistry().getProfile(profileId)
  if (!profile || profile.offTheRecord || !profile.partition.startsWith('persist:')) return null
  return session.fromPartition(profile.partition)
}

export function rememberedEmailAccounts(context: RadiusAgentHostBrowserHarnessContext | undefined) {
  try {
    const storagePath = persistentProfileSession(context)?.getStoragePath()
    return storagePath ? listRememberedEmailAccounts(storagePath) : []
  } catch {
    return []
  }
}

export async function learnEmailAccount(
  context: RadiusAgentHostBrowserHarnessContext | undefined,
  contents: WebContents,
): Promise<void> {
  try {
    if (contents.isDestroyed()) return
    const url = contents.getURL()
    const reopenUrl = gmailReopenUrl(url)
    if (!reopenUrl) return
    const profileSession = persistentProfileSession(context)
    // Match the live page's partition as well as the chat identity.
    if (!profileSession || profileSession !== contents.session) return
    const storagePath = profileSession.getStoragePath()
    if (!storagePath) return

    const label = await withBrowserOperationTimeout(
      () => getBrowserPageSession(contents).evaluatePageFunction(readGmailAccountLabel, [], { world: 'isolated' }),
      500,
      'Read Gmail account control',
    )
    if (!contents.isDestroyed() && gmailReopenUrl(contents.getURL()) === reopenUrl
      && persistentProfileSession(context) === profileSession) {
      rememberGmailAccount(storagePath, url, label)
    }
  } catch {
    // Sign-in redirects, missing page controls and stalled pages leave memory unchanged.
  }
}
