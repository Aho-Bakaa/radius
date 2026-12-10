import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { app, BrowserWindow, dialog, ipcMain, nativeImage, shell, type MessageBoxOptions, type NativeImage } from 'electron'

import {
  AGENT_AUTH_CHANGED_EVENT,
  AGENT_AUTH_CONNECT_HARNESS_CHANNEL,
  AGENT_AUTH_GET_STATUSES_CHANNEL,
  type BrowserShellAgentAuthStatuses,
  type BrowserShellAgentHarnessConnectRequest,
  type BrowserShellAgentHarnessConnectResponse,
} from '@shared/agent-auth/contracts'
import {
  getPiInferenceProviderDefinition,
  parsePiInferenceProviderId,
  PI_DEFAULT_INFERENCE_PROVIDER_ID,
  PI_INFERENCE_PROVIDERS,
  type PiInferenceProviderId,
} from '@shared/pi/inference-providers'

import {
  clearPiOAuthProviderAuth,
  getPiProviderAuthStatus,
  loginToPiOAuthProvider,
} from '@main/lib/pi/pi-auth'
import { resetIdlePiSessions } from '@main/lib/pi/pi-runtime-lifecycle'
import { remoteProjectOf } from '@main/lib/remote-macs/remote-project'
import {
  getRuntimeManagedAgentAuthStatus,
  listRuntimeManagedAgentExtensions,
} from '@main/lib/agent-runtime/extensions/service.ts'
import { getNativeSettingsPreferences } from '@main/features/settings/settings-preferences-store'

type AgentAuthResult = {
  ok: boolean
  message?: string
  canceled?: boolean
}

export type AgentAuthDeviceCodeInfo = {
  userCode: string
  verificationUri: string
}

export type AgentAuthFlowOwner = 'nux' | 'settings'

export type AgentAuthConnectOptions = {
  owner?: AgentAuthFlowOwner
  onDeviceCode?: (info: AgentAuthDeviceCodeInfo) => void
  openDeviceCodeInBrowser?: boolean
  suppressInstructionDialog?: boolean
  suppressResultDialog?: boolean
}

const listeners = new Set<() => void>()
let registered = false
const UNOWNED_AGENT_AUTH_SUBSCRIBER = Symbol('unowned-agent-auth-subscriber')
type AgentAuthSubscriberKey = AgentAuthFlowOwner | typeof UNOWNED_AGENT_AUTH_SUBSCRIBER
type AgentAuthDeviceCodeState = {
  latest?: AgentAuthDeviceCodeInfo
}
const connectInFlightByProvider = new Map<PiInferenceProviderId, {
  controller: AbortController
  subscribers: Map<AgentAuthSubscriberKey, AgentAuthConnectOptions>
  deviceCodeState: AgentAuthDeviceCodeState
  promise: Promise<AgentAuthResult>
}>()
let radiusDialogIcon: NativeImage | null | undefined

type ElectronProcess = NodeJS.Process & {
  resourcesPath?: string
}

function getRadiusDialogIcon(): NativeImage | undefined {
  if (radiusDialogIcon !== undefined) {
    return radiusDialogIcon ?? undefined
  }

  const resourcesPath = (process as ElectronProcess).resourcesPath
  const candidatePaths = [
    join(app.getAppPath(), 'resources', 'build', 'icons', 'radius-prod.png'),
    resourcesPath ? join(resourcesPath, 'icon.icns') : undefined,
    resourcesPath ? join(resourcesPath, 'radius-prod.png') : undefined,
  ].filter((value): value is string => Boolean(value))

  for (const iconPath of candidatePaths) {
    if (!existsSync(iconPath)) continue
    const icon = nativeImage.createFromPath(iconPath)
    if (!icon.isEmpty()) {
      radiusDialogIcon = icon.resize({ width: 64, height: 64 })
      return radiusDialogIcon
    }
  }

  radiusDialogIcon = null
  return undefined
}

export function onAgentAuthChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

async function broadcastAgentAuthChanged(): Promise<void> {
  const statuses = await getAgentAuthStatuses()
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // Keep auth notifications best-effort.
    }
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue
    window.webContents.send(AGENT_AUTH_CHANGED_EVENT, statuses)
  }
}

export function emitAgentAuthChanged(): void {
  void broadcastAgentAuthChanged().catch((error) => {
    console.warn('[browser-shell:agent-auth] failed to broadcast auth change:', error)
  })
}

export async function getAgentAuthStatuses(
  options: { includeRuntimeManagedExtensions?: boolean } = {},
): Promise<BrowserShellAgentAuthStatuses> {
  const statuses = {} as BrowserShellAgentAuthStatuses
  let firstConnectedProvider: PiInferenceProviderId | null = null
  let firstError: string | undefined

  for (const provider of PI_INFERENCE_PROVIDERS) {
    try {
      const authStatus = await getPiProviderAuthStatus(provider.id)
      const connected = authStatus.connected
      statuses[provider.id] = {
        connected,
        source: connected ? provider.id : 'none',
        credentialSource: authStatus.source,
        credentialType: authStatus.credentialType,
      }
      if (connected && !firstConnectedProvider) {
        firstConnectedProvider = provider.id
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      statuses[provider.id] = {
        connected: false,
        source: 'none',
        credentialSource: 'none',
        credentialType: 'none',
        error: message,
      }
      firstError ??= message
    }
  }

  statuses.pi = {
    connected: firstConnectedProvider !== null,
    source: firstConnectedProvider ?? 'none',
    credentialSource: firstConnectedProvider
      ? statuses[firstConnectedProvider]?.credentialSource
      : 'none',
    credentialType: firstConnectedProvider
      ? statuses[firstConnectedProvider]?.credentialType
      : 'none',
    error: firstConnectedProvider ? undefined : firstError,
  }

  if (options.includeRuntimeManagedExtensions !== false) {
    const activeSetupLanes = getNativeSettingsPreferences().agentHarnessActiveSetupLanes
    for (const extension of listRuntimeManagedAgentExtensions()) {
      const statusController = extension.settings?.status ?? extension.auth?.status
      if (!statusController) continue
      try {
        const setupLaneId = activeSetupLanes[extension.id]
        const authStatus = await getRuntimeManagedAgentAuthStatus(extension.provider, {
          ...(setupLaneId ? { setupLaneId } : {}),
        })
        if (!authStatus) continue
        statuses[extension.provider] = {
          connected: authStatus.connected,
          source: authStatus.connected ? extension.provider : 'none',
          credentialSource: authStatus.credentialSource,
          credentialType: authStatus.credentialType,
        }
      } catch (error) {
        statuses[extension.provider] = {
          connected: false,
          source: 'none',
          credentialSource: 'none',
          credentialType: 'none',
          error: error instanceof Error ? error.message : String(error),
        }
      }
    }
  }

  return statuses
}

function isAgentAuthCancellationError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return error.name === 'AbortError' || /aborted|cancelled|canceled|login cancelled/i.test(error.message)
}

function notifyAgentAuthDeviceCodeSubscriber(
  providerId: PiInferenceProviderId,
  subscriber: AgentAuthConnectOptions,
  info: AgentAuthDeviceCodeInfo,
): void {
  try {
    subscriber.onDeviceCode?.(info)
  } catch (error) {
    console.warn(`[browser-shell:pi-auth:${providerId}] device code subscriber failed:`, error)
  }
}

async function connectAgentAuthOnce(
  providerId: PiInferenceProviderId,
  signal: AbortSignal,
  deviceCodeState: AgentAuthDeviceCodeState,
  getSubscribers: () => readonly AgentAuthConnectOptions[],
): Promise<AgentAuthResult> {
  const provider = getPiInferenceProviderDefinition(providerId)
  if (provider.authKind !== 'oauth') {
    return {
      ok: false,
      message: `${provider.label} is configured through Pi auth.json, environment variables, or models.json. Open Settings > Agents and use Configure instead of browser login.`,
    }
  }

  try {
    await loginToPiOAuthProvider(providerId, {
      signal,
      openExternal: (url) => shell.openExternal(url),
      onAuth: (info) => {
        if (!info.instructions) return
        if (!getSubscribers().some((subscriber) => !subscriber.suppressInstructionDialog)) return
        const focusedWindow = BrowserWindow.getFocusedWindow()
        const options: MessageBoxOptions = {
          type: 'info',
          icon: getRadiusDialogIcon(),
          message: `${provider.label} login`,
          detail: info.instructions,
        }
        void (focusedWindow ? dialog.showMessageBox(focusedWindow, options) : dialog.showMessageBox(options)).catch(() => {})
      },
      onDeviceCode: (info) => {
        deviceCodeState.latest = info
        for (const subscriber of getSubscribers()) {
          notifyAgentAuthDeviceCodeSubscriber(providerId, subscriber, info)
        }
      },
      shouldOpenDeviceCodeInBrowser: () => (
        getSubscribers().some((subscriber) => subscriber.openDeviceCodeInBrowser !== false)
      ),
      onProgress: (message) => {
        console.info(`[browser-shell:pi-auth:${providerId}]`, message)
      },
      onPrompt: (prompt) => {
        if (prompt.allowEmpty) return Promise.resolve('')
        return Promise.reject(new Error(
          `${prompt.message} ${provider.label} login needs an interactive prompt that is not available in Settings yet.`,
        ))
      },
    })
    resetIdlePiSessions()
    emitAgentAuthChanged()
    return {
      ok: true,
      message: provider.connectedMessage,
    }
  } catch (error) {
    emitAgentAuthChanged()
    if (signal.aborted || isAgentAuthCancellationError(error)) {
      return {
        ok: false,
        canceled: true,
        message: `${provider.label} login canceled.`,
      }
    }
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

function agentAuthSubscriberKey(options: AgentAuthConnectOptions): AgentAuthSubscriberKey {
  return options.owner ?? UNOWNED_AGENT_AUTH_SUBSCRIBER
}

export function connectAgentAuth(
  provider: PiInferenceProviderId = PI_DEFAULT_INFERENCE_PROVIDER_ID,
  options: AgentAuthConnectOptions = {},
): Promise<AgentAuthResult> {
  const providerId = parsePiInferenceProviderId(provider)
  const existing = connectInFlightByProvider.get(providerId)
  if (existing && !existing.controller.signal.aborted) {
    existing.subscribers.set(agentAuthSubscriberKey(options), options)
    if (existing.deviceCodeState.latest) {
      notifyAgentAuthDeviceCodeSubscriber(providerId, options, existing.deviceCodeState.latest)
    }
    return existing.promise
  }

  const controller = new AbortController()
  const deviceCodeState: AgentAuthDeviceCodeState = {}
  const subscribers = new Map<AgentAuthSubscriberKey, AgentAuthConnectOptions>([
    [agentAuthSubscriberKey(options), options],
  ])
  const promise = connectAgentAuthOnce(
    providerId,
    controller.signal,
    deviceCodeState,
    () => [...subscribers.values()],
  ).finally(() => {
    if (connectInFlightByProvider.get(providerId)?.promise === promise) {
      connectInFlightByProvider.delete(providerId)
    }
  })
  connectInFlightByProvider.set(providerId, {
    controller,
    subscribers,
    deviceCodeState,
    promise,
  })
  return promise
}

export function cancelAgentAuth(
  provider: PiInferenceProviderId = PI_DEFAULT_INFERENCE_PROVIDER_ID,
  owner?: AgentAuthFlowOwner,
): boolean {
  const providerId = parsePiInferenceProviderId(provider)
  const inFlight = connectInFlightByProvider.get(providerId)
  if (!inFlight) return false

  if (owner) {
    if (!inFlight.subscribers.delete(owner)) return false
    if (inFlight.subscribers.size > 0) return true
  }

  inFlight.controller.abort()
  connectInFlightByProvider.delete(providerId)
  return true
}

export function cancelAgentAuthForOwner(owner: AgentAuthFlowOwner): PiInferenceProviderId[] {
  const releasedProviders: PiInferenceProviderId[] = []
  for (const providerId of connectInFlightByProvider.keys()) {
    if (cancelAgentAuth(providerId, owner)) {
      releasedProviders.push(providerId)
    }
  }
  return releasedProviders
}

export async function disconnectAgentAuth(
  provider: PiInferenceProviderId = PI_DEFAULT_INFERENCE_PROVIDER_ID,
): Promise<void> {
  cancelAgentAuth(provider)
  await clearPiOAuthProviderAuth(parsePiInferenceProviderId(provider))
  resetIdlePiSessions()
  emitAgentAuthChanged()
}

export function registerAgentAuthIpcHandlers(handlers: {
  /** Runs a harness sign-in for chat; owned by the settings router. */
  connectHarness?: (
    provider: string,
    mode: 'sign-in' | 'check',
  ) => Promise<BrowserShellAgentHarnessConnectResponse>
} = {}): void {
  if (registered) return
  registered = true
  ipcMain.handle(AGENT_AUTH_GET_STATUSES_CHANNEL, () => {
    return getAgentAuthStatuses()
  })
  ipcMain.handle(AGENT_AUTH_CONNECT_HARNESS_CHANNEL, async (
    _event,
    request: BrowserShellAgentHarnessConnectRequest | undefined,
  ): Promise<BrowserShellAgentHarnessConnectResponse> => {
    const provider = typeof request?.provider === 'string' ? request.provider.trim() : ''
    if (!provider) return { status: 'needs-settings' }
    // A project on another Mac: its chats run there, with that Mac's sign-in or
    // the one this Mac hands over, so this Mac's own status must not hold them.
    if (request?.mode === 'check' && typeof request.projectPath === 'string' && remoteProjectOf(request.projectPath)) {
      return { status: 'connected' }
    }
    if (!handlers.connectHarness) return { status: 'needs-settings' }
    return await handlers.connectHarness(provider, request?.mode === 'check' ? 'check' : 'sign-in')
  })
}
