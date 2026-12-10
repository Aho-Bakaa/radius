/** Cheap capability discovery; no credentials, transports or device keys. */
export const DEFAULT_CLOUD_AGENTS_URL = 'https://cloud-agents.radiusbrowser.com'

export function cloudAgentsBaseUrl(
  env: NodeJS.ProcessEnv = process.env,
  _options: { isPackaged?: boolean; releaseChannel?: string | null } = {},
): string | null {
  if (env.RADIUS_CLOUD_AGENTS_ENABLED === '0') return null
  const raw = env.RADIUS_CLOUD_AGENTS_URL?.trim()
  if (raw) return raw.replace(/\/$/, '')
  if (env.RADIUS_CLOUD_AGENTS_ENABLED === '1') return DEFAULT_CLOUD_AGENTS_URL
  // Default OFF unless explicitly enabled via RADIUS_CLOUD_AGENTS_URL or RADIUS_CLOUD_AGENTS_ENABLED=1.
  return null
}


/**
 * Where the app gets the signed-in person's Amika token, which lets their Macs
 * reach each other. On for everyone who is signed in, unlike cloud agents:
 * `RADIUS_CLOUD_AGENTS_ENABLED=0` still turns it off, and
 * `RADIUS_CLOUD_AGENTS_URL` still points it elsewhere.
 */
export function amikaControlPlaneUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.RADIUS_CLOUD_AGENTS_ENABLED === '0' || env.RADIUS_AMIKA === '0') return null
  const raw = env.RADIUS_CLOUD_AGENTS_URL?.trim()
  return raw ? raw.replace(/\/$/, '') : DEFAULT_CLOUD_AGENTS_URL
}
