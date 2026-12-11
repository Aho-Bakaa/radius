import type { PiInferenceProviderId } from '@shared/pi/inference-providers'
import type { BrowserShellRuntimeProvider } from '@shared/chat/contracts'

export type BrowserShellAgentAuthId = 'pi' | BrowserShellRuntimeProvider | PiInferenceProviderId
export type BrowserShellAgentCredentialSource =
  | 'auth-file'
  | 'environment'
  | 'ambient'
  | 'models-json'
  | 'secure-store'
  | 'none'

export type BrowserShellAgentCredentialType =
  | 'oauth'
  | 'api-key'
  | 'ambient'
  | 'none'

export type BrowserShellAgentAuthStatus = {
  connected: boolean
  source?: BrowserShellAgentAuthId | 'none'
  credentialSource?: BrowserShellAgentCredentialSource
  credentialType?: BrowserShellAgentCredentialType
  error?: string
}

export type BrowserShellAgentAuthStatuses = Record<BrowserShellAgentAuthId, BrowserShellAgentAuthStatus>

export const AGENT_AUTH_GET_STATUSES_CHANNEL = 'browser-shell:agent-auth:get-statuses'
export const AGENT_AUTH_CHANGED_EVENT = 'browser-shell:agent-auth:changed'

/**
 * Chat asks the main process to run a harness's own sign-in flow (the one
 * Settings and onboarding use) for the provider a held message needs.
 */
export const AGENT_AUTH_CONNECT_HARNESS_CHANNEL = 'browser-shell:agent-auth:connect-harness'

export type BrowserShellAgentHarnessConnectRequest = {
  provider: string
  /**
   * `check` re-reads the provider's status and never starts a sign-in. The
   * status feed can lag a login done outside Radius, so chat asks once before
   * it holds a message.
   */
  mode?: 'sign-in' | 'check'
  /**
   * The chat's project folder, for `check`: a project on another Mac runs its
   * chats there, so this Mac's own sign-in does not hold them.
   */
  projectPath?: string
}

export type BrowserShellAgentHarnessConnectResponse =
  /** The provider reports connected (already, or the sign-in just finished). */
  | { status: 'connected' }
  /** Not connected: a `check`, a cancelled sign-in, or one that left no credentials. */
  | { status: 'not-connected' }
  /**
   * The sign-in is running and the user is still in it. This call does not
   * wait for a person to log in; the auth-changed broadcast reports success.
   */
  | { status: 'started' }
  /** This provider has no sign-in flow (an API key lane); open Settings. */
  | { status: 'needs-settings' }
  | { status: 'error'; message: string }
