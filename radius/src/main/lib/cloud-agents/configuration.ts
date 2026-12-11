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
 * reach each other. Off unless the build opted in to hosted sign-in
 * (`signInConfigured`: a build made with a WorkOS client, as official builds
 * are); a zero-env build has no sign-in and never starts it. In such a build
 * it is on for everyone who is signed in, unlike cloud agents:
 * `RADIUS_AMIKA=0` or `RADIUS_CLOUD_AGENTS_ENABLED=0` turns it off, and
 * `RADIUS_CLOUD_AGENTS_URL` points it elsewhere.
 */
export function amikaControlPlaneUrl(
  env: NodeJS.ProcessEnv = process.env,
  options: { signInConfigured: boolean } = { signInConfigured: false },
): string | null {
  if (!options.signInConfigured) return null
  if (env.RADIUS_CLOUD_AGENTS_ENABLED === '0' || env.RADIUS_AMIKA === '0') return null
  const raw = env.RADIUS_CLOUD_AGENTS_URL?.trim()
  return raw ? raw.replace(/\/$/, '') : DEFAULT_CLOUD_AGENTS_URL
}
