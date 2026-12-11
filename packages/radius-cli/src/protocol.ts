export const RADIUS_AUTOMATION_PROTOCOL_MIN = 1
export const RADIUS_AUTOMATION_PROTOCOL_MAX = 1
export const RADIUS_AUTOMATION_EVENT_SCHEMA_VERSION = 1

export const RADIUS_AUTOMATION_RENDERER_REQUEST_CHANNEL = 'radius:automation:renderer-request'
export const RADIUS_AUTOMATION_RENDERER_RESPONSE_CHANNEL = 'radius:automation:renderer-response'
export const RADIUS_AUTOMATION_RENDERER_EVENT_CHANNEL = 'radius:automation:renderer-event'

export type RadiusAutomationErrorCode =
  | 'RADIUS_NOT_RUNNING'
  | 'INSTANCE_AMBIGUOUS'
  | 'AUTHENTICATION_FAILED'
  | 'PROTOCOL_INCOMPATIBLE'
  | 'CAPABILITY_UNAVAILABLE'
  | 'WINDOW_NOT_READY'
  | 'REVISION_CONFLICT'
  | 'WINDOW_NOT_FOUND'
  | 'GROUP_NOT_FOUND'
  | 'SPACE_NOT_FOUND'
  | 'TAB_NOT_FOUND'
  | 'TAB_NOT_IN_GROUP'
  | 'CROSS_GROUP_MOVE_REQUIRES_FLAG'
  | 'INVALID_SPLIT'
  | 'COMMAND_CONFLICT'
  | 'COMMAND_TIMEOUT'
  | 'FOREGROUND_FOCUS_NOT_ALLOWED'
  | 'INVALID_REQUEST'
  | 'INTERNAL_ERROR'
  | 'CHAT_NOT_FOUND'
  | 'CHAT_TURN_FAILED'
  | 'OUTSIDE_AGENTS_DISABLED'

export type RadiusAutomationError = {
  code: RadiusAutomationErrorCode
  message: string
  details?: Record<string, unknown>
}

export type RadiusAutomationCommand = {
  resource: 'app' | 'window' | 'space' | 'group' | 'tab' | 'chat' | 'browser'
  verb: string
  subject?: string
  values?: string[]
  options?: Record<string, unknown>
}

export type RadiusAutomationHandshake = {
  appVersion: string
  capabilities: Record<string, number>
  channel: string
  instanceId: string
  protocol: number
}

export type RadiusAutomationRequest = {
  id: string
  method: 'handshake' | 'command' | 'subscribe'
  params?: Record<string, unknown>
  token: string
}

export type RadiusAutomationResponse =
  | { id: string; ok: true; value: unknown }
  | { error: RadiusAutomationError; id: string; ok: false }

export type RadiusAutomationEventScope = {
  groupIds: string[]
  instanceId: string
  tabIds: string[]
  windowId?: string
}

export type RadiusAutomationEventName =
  | 'command.started'
  | 'command.finished'
  | 'command.failed'
  | 'window.ready'
  | 'workspace.changed'
  | 'workspace.snapshot'

export type RadiusAutomationEvent = {
  event: RadiusAutomationEventName
  payload: unknown
  schemaVersion: typeof RADIUS_AUTOMATION_EVENT_SCHEMA_VERSION
  scope: RadiusAutomationEventScope
  timestamp: string
  windowId?: string
}

export type RadiusAutomationEventInput = {
  event: Exclude<RadiusAutomationEventName, 'workspace.snapshot'>
  payload: unknown
  timestamp: string
  windowId?: string
}

export type RadiusAutomationRendererRequest = {
  command: RadiusAutomationCommand
  requestId: string
  windowId: number
}

export type RadiusAutomationRendererResponse = {
  error?: RadiusAutomationError
  requestId: string
  value?: unknown
}

export type RadiusAutomationInstanceDescriptor = {
  appVersion: string
  channel: string
  endpoint: string
  instanceId: string
  pid: number
  protocol: { min: number; max: number }
  token: string
  updatedAt: string
}

export const RADIUS_AUTOMATION_CAPABILITIES: Record<string, number> = {
  'browser.call': 1,
  'browser.manual': 1,
  'browser.session': 1,
  'browser.status': 1,
  'browser.tools': 1,
  'chat.cancel': 1,
  'chat.events': 1,
  'chat.reply': 1,
  'chat.send': 1,
  'chat.status': 1,
  'events.subscribe': 1,
  'groups.create': 1,
  'groups.get': 1,
  'groups.list': 1,
  'groups.move': 1,
  'groups.rename': 1,
  'groups.show': 1,
  'machines.targets': 1,
  'tabs.close': 1,
  'tabs.focus': 1,
  'tabs.get': 1,
  'tabs.list': 1,
  'tabs.move': 1,
  'tabs.navigate': 1,
  'tabs.open': 1,
  'tabs.openAdjacent': 1,
  'tabs.openProjectChat': 1,
  'tabs.separate': 1,
  'tabs.split': 1,
  'tabs.wait': 1,
  'windows.focus': 1,
  'windows.get': 1,
  'windows.list': 1,
  'spaces.list': 1,
  'spaces.get': 1,
}

/**
 * A place the running app's switch_workspace tool can move an agent session
 * to, as the app sees it (`radius app machines`). `kind` says how it is
 * reached: a Radius Cloud Mac, a Mac added with `radius machine add` (ssh or
 * `amika:<rig>`), or a host from the person's ssh config not added yet.
 */
export type RadiusAppMachineHost = {
  /** What to pass as switch_workspace's `machine`. */
  name: string
  displayName?: string
  kind: 'cloud_mac' | 'machine' | 'ssh_host'
  /** An ssh destination, `amika:<rig>`, or `cloud:<vm>`. */
  target: string
  user?: string
  hostname?: string
  /** Cloud Macs only: `running`, `stopped`, `starting`… */
  cloudVmState?: string
}

export type RadiusAppMachines = {
  /** Agent sessions here are offered switch_workspace (Settings, AI, Other Macs). */
  otherMacs: boolean
  /** Radius Cloud Macs can be used, and spun up on demand, by this account. */
  cloudMacs: boolean
  hosts: RadiusAppMachineHost[]
}

/** Shared CLI/server validation: never silently choose one move destination. */
export function validateMoveCommand(command: RadiusAutomationCommand): string | null {
  if (command.verb !== 'move' || !['tab', 'group'].includes(command.resource)) return null
  const options = command.options ?? {}
  const allowed = new Set(['windowId', 'spaceId', 'groupId', 'ungrouped', 'index', 'ifWorkspaceRevision', 'timeoutMs', 'idOnly', 'background'])
  if (Object.keys(options).some(key => !allowed.has(key))) return 'Unsupported option for move'
  if (!command.subject?.trim() || command.values?.length) return 'move requires exactly one tab or group ID'
  for (const key of ['spaceId', 'groupId']) {
    if (options[key] !== undefined && (typeof options[key] !== 'string' || !options[key].trim())) return `${key} requires a non-empty ID`
  }
  if (options.ungrouped !== undefined && options.ungrouped !== true) return '--ungrouped must be true'
  const destinations = Number(options.spaceId !== undefined) + Number(options.groupId !== undefined) + Number(options.ungrouped === true)
  if (destinations !== 1) return 'move requires exactly one destination: --space, --group, or --ungrouped'
  if (command.resource === 'group' && options.spaceId === undefined) return 'group move requires --space'
  if (options.index !== undefined && (!Number.isSafeInteger(options.index) || (options.index as number) < 0 || options.groupId === undefined)) {
    return '--index requires --group and a non-negative integer'
  }
  if (options.ifWorkspaceRevision !== undefined && (!Number.isSafeInteger(options.ifWorkspaceRevision) || (options.ifWorkspaceRevision as number) < 0)) {
    return '--if-workspace-revision requires a non-negative integer'
  }
  return null
}

/** Where a reader is in a conversation: every event up to `seq` of `turnId` has been read. */
export type RadiusChatCursor = `${string}:${number}`

export function encodeChatCursor(turnId: string, seq: number): RadiusChatCursor {
  return `${turnId}:${seq}`
}

export function decodeChatCursor(value: string): { seq: number; turnId: string } | null {
  const separator = value.lastIndexOf(':')
  if (separator <= 0) return null
  const seq = Number(value.slice(separator + 1))
  return Number.isSafeInteger(seq) ? { seq, turnId: value.slice(0, separator) } : null
}

export type RadiusChatTurn = {
  error?: string
  id: string
  status: 'running' | 'completed' | 'failed' | 'cancelled'
}

export type RadiusChatPendingPermission = {
  permissionId: string
  toolName?: string
  turnId: string
}

/** `chat status`, and the envelope of every `chat events` page. */
export type RadiusChatStatus = {
  /** The turn still running, or null when the conversation is idle. */
  activeTurnId: string | null
  conversationId: string
  /** Prompts the agent is waiting on: answer with `chat approve` or `chat deny`. */
  pendingPermissions: RadiusChatPendingPermission[]
  turns: RadiusChatTurn[]
}

export type RadiusChatEventsPage = RadiusChatStatus & {
  /** Pass back as `--after` to read on from here; unchanged when nothing new arrived. */
  cursor: RadiusChatCursor | null
  /** Canonical Radius agent events, each stamped with the cursor that follows it. */
  events: Array<Record<string, unknown> & { cursor: RadiusChatCursor }>
  /** More events were ready than fit in this page. */
  truncated: boolean
}

export type RadiusChatSendResult = {
  conversationId: string
  projectPath: string | null
  tabId: string
}

/** Version range of the machine-to-machine hello spoken over SSH. */
export const RADIUS_MACHINE_PROTOCOL_MIN = 1
export const RADIUS_MACHINE_PROTOCOL_MAX = 1

export type RadiusMachineInstance = {
  appVersion: string
  channel: string
  /** False when the app's automation protocol does not overlap this CLI's. */
  compatible: boolean
  error?: string
  instanceId: string
  pid: number
}

/** What `radius machine hello --json` prints about the Mac it runs on. */
export type RadiusMachineHello = {
  arch: string
  cliVersion: string
  /** True when this user owns the Mac's console (a logged-in desktop session). */
  consoleSession: boolean
  distribution: 'app' | 'npm'
  hostname: string
  instances: RadiusMachineInstance[]
  machineId: string
  machineProtocol: { min: number; max: number }
  osVersion: string
  platform: string
  user: string
}

export function encodeTabId(tabId: number): string {
  return `tab_${tabId}`
}

export function decodeTabId(value: string): number | null {
  const match = /^(?:tab_)?([1-9]\d*)$/.exec(value.trim())
  if (!match) return null
  const id = Number(match[1])
  return Number.isSafeInteger(id) ? id : null
}

export function encodeWindowId(windowId: number): string {
  return `window_${windowId}`
}

export function decodeWindowId(value: string): number | null {
  const match = /^(?:window_)?([1-9]\d*)$/.exec(value.trim())
  if (!match) return null
  const id = Number(match[1])
  return Number.isSafeInteger(id) ? id : null
}

export function encodeGroupId(groupId: string): string {
  return `group_${encodeURIComponent(groupId)}`
}

export function decodeGroupId(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  if (!trimmed.startsWith('group_')) return trimmed
  try {
    return decodeURIComponent(trimmed.slice('group_'.length)) || null
  } catch {
    return null
  }
}
