import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

import { amikaControlPlaneUrl, cloudAgentsBaseUrl } from '../../src/main/lib/cloud-agents/client.ts'
import { startupNativeAuthMode } from '../../src/main/features/nux/nux-returning-auth.ts'
import { createNuxSkipController } from '../../src/main/features/nux/nux-skip.ts'
import { shouldRecordChatTelemetry } from '../../src/main/lib/observability/chat-telemetry/config.ts'
import { readRadiusBrowserBuildMetadata } from '../../build/radius-build-metadata.ts'
import {
  RADIUS_BROWSER_SENTRY_DSN,
  shouldEnableRadiusBrowserSentry,
} from '../../src/shared/observability/sentry-config.ts'
import { createSentrySourceMapPlugin } from '../../build/radius-vite-sentry.ts'

test('Sentry DSN is empty by default and disabled for both dev and packaged builds', () => {
  assert.equal(RADIUS_BROWSER_SENTRY_DSN, '')
  assert.equal(shouldEnableRadiusBrowserSentry({ dsn: RADIUS_BROWSER_SENTRY_DSN, isPackaged: true }), false)
  assert.equal(shouldEnableRadiusBrowserSentry({ dsn: RADIUS_BROWSER_SENTRY_DSN, isPackaged: false, forceEnableInDev: true }), false)
  assert.equal(createSentrySourceMapPlugin('0.1.0'), null)
})

test('Cloud Agents defaults OFF even on packaged nightly builds unless explicitly enabled', () => {
  const emptyEnv: NodeJS.ProcessEnv = {}
  assert.equal(cloudAgentsBaseUrl(emptyEnv, { isPackaged: true, releaseChannel: 'nightly' }), null)
  assert.equal(cloudAgentsBaseUrl(emptyEnv, { isPackaged: true, releaseChannel: 'stable' }), null)
  assert.equal(cloudAgentsBaseUrl(emptyEnv, { isPackaged: false, releaseChannel: 'nightly' }), null)
  assert.equal(
    cloudAgentsBaseUrl({ RADIUS_CLOUD_AGENTS_ENABLED: '1' }, { isPackaged: false }),
    'https://cloud-agents.radiusbrowser.com',
  )
  assert.equal(
    cloudAgentsBaseUrl({ RADIUS_CLOUD_AGENTS_URL: 'https://custom.example.com/' }, { isPackaged: false }),
    'https://custom.example.com',
  )
})

test('Amika access is off in a build without hosted sign-in, and on for signed-in users of one that has it', () => {
  assert.equal(amikaControlPlaneUrl({}), null)
  assert.equal(amikaControlPlaneUrl({}, { signInConfigured: false }), null)
  assert.equal(amikaControlPlaneUrl({ RADIUS_CLOUD_AGENTS_ENABLED: '1' }, { signInConfigured: false }), null)
  assert.equal(amikaControlPlaneUrl({}, { signInConfigured: true }), 'https://cloud-agents.radiusbrowser.com')
  assert.equal(amikaControlPlaneUrl({ RADIUS_AMIKA: '0' }, { signInConfigured: true }), null)
  assert.equal(amikaControlPlaneUrl({ RADIUS_CLOUD_AGENTS_ENABLED: '0' }, { signInConfigured: true }), null)
  assert.equal(amikaControlPlaneUrl({ RADIUS_CLOUD_AGENTS_URL: 'https://custom.example.com/' }, { signInConfigured: true }), 'https://custom.example.com')
})

test('NUX returning-auth never triggers reauth when WorkOS auth is disabled', async () => {
  const mode = await startupNativeAuthMode({
    skip: false,
    onboarding: false,
    session: async () => ({ authenticated: false, authDisabled: true }),
  })
  assert.equal(mode, null)
})

test('Dead NUX stamp backend and website stamp bundle are removed while card-opening frames stay', () => {
  assert.equal(existsSync(resolve('src/main/features/nux/nux-stamps.ts')), false)
  const builderYml = readFileSync(resolve('electron-builder.yml'), 'utf8')
  assert.doesNotMatch(builderYml, /website\/public\/stamps\/nux/)
  assert.equal(
    existsSync(resolve('../packages/brand/src/assets/ornaments/card-opening/frame_1.png')),
    true,
  )
})

test('Chat telemetry and content-data sharing default OFF, honor RADIUS_TELEMETRY_DISABLED, and stay off in unpackaged builds', () => {
  assert.equal(shouldRecordChatTelemetry(false, {}), false)
  assert.equal(shouldRecordChatTelemetry(true, {}), false)
  const configuredEnv = { MAIN_VITE_INSPECTOR_API_BASE_URL: 'https://api.example.test' }
  assert.equal(shouldRecordChatTelemetry(true, { ...configuredEnv, RADIUS_TELEMETRY_DISABLED: '1' }), false)
  assert.equal(shouldRecordChatTelemetry(true, configuredEnv, { isPackaged: false }), false)
  assert.equal(shouldRecordChatTelemetry(true, configuredEnv, { isPackaged: true }), true)

  const prefsSource = readFileSync(
    resolve('src/main/features/settings/settings-preferences-store.ts'),
    'utf8',
  )
  assert.match(prefsSource, /shareChatTelemetry:\s*false/)
  assert.match(prefsSource, /shareContentData:\s*false/)
})

test('ReleaseKit update checks stay OFF in dev and unsigned OSS builds, and ON for packaged official builds', () => {
  const saved = {
    lane: process.env.RELEASE_KIT_LANE,
    channel: process.env.RELEASE_KIT_CHANNEL,
    url: process.env.RELEASE_KIT_URL,
    enabled: process.env.RELEASE_KIT_UPDATE_CHECKS_ENABLED,
    rEnabled: process.env.RADIUS_BROWSER_UPDATE_CHECKS_ENABLED,
  }
  delete process.env.RELEASE_KIT_LANE
  delete process.env.RELEASE_KIT_CHANNEL
  delete process.env.RELEASE_KIT_URL
  delete process.env.RELEASE_KIT_UPDATE_CHECKS_ENABLED
  delete process.env.RADIUS_BROWSER_UPDATE_CHECKS_ENABLED
  try {
    const devMeta = readRadiusBrowserBuildMetadata({ name: 'radiusbrowser', version: '0.1.0' }, { isPackaged: false })
    assert.equal(devMeta.updateChecksEnabled, false)
    const unsignedMeta = readRadiusBrowserBuildMetadata({ name: 'radiusbrowser', version: '0.1.0' }, { isPackaged: true })
    assert.equal(unsignedMeta.updateChecksEnabled, false)
    const officialMeta = readRadiusBrowserBuildMetadata({
      name: 'radiusbrowser',
      version: '0.1.0',
      releaseKit: { lane: 'production', channel: 'stable' },
    }, { isPackaged: true })
    assert.equal(officialMeta.updateChecksEnabled, true)
    assert.equal(officialMeta.releaseKitUrl, 'https://release-kit.dev')
  } finally {
    if (saved.lane !== undefined) process.env.RELEASE_KIT_LANE = saved.lane
    if (saved.channel !== undefined) process.env.RELEASE_KIT_CHANNEL = saved.channel
    if (saved.url !== undefined) process.env.RELEASE_KIT_URL = saved.url
    if (saved.enabled !== undefined) process.env.RELEASE_KIT_UPDATE_CHECKS_ENABLED = saved.enabled
    if (saved.rEnabled !== undefined) process.env.RADIUS_BROWSER_UPDATE_CHECKS_ENABLED = saved.rEnabled
  }
})

test('NUX skip controller allows completion when WorkOS auth is disabled', async () => {
  let completed = false
  let showedAuth = false
  const skip = createNuxSkipController({
    authBusy: () => false,
    getSession: async () => ({ authenticated: false, authDisabled: true, expiresAt: null }),
    showAuth: () => { showedAuth = true },
    settleOptionalSetup: async () => {},
    complete: async () => { completed = true },
    showError: () => { throw new Error('unexpected error') },
  })
  await skip.request()
  assert.equal(showedAuth, false)
  assert.equal(completed, true)
})

test('AuthGate allows access when WorkOS auth is disabled in local/OSS mode', () => {
  const authGateSource = readFileSync(resolve('src/renderer/app/AuthGate.tsx'), 'utf8')
  assert.match(authGateSource, /if\s*\(\s*session\.authenticated\s*\|\|\s*session\.authDisabled\s*\)/)
})
