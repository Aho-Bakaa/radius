import { createRequire } from 'node:module'
import type { PluginOption } from 'vite'
import { initializeSentryBuildTrust } from './sentry-build-trust.mjs'

import { readRadiusBrowserBuildMetadata } from './radius-build-metadata.ts'
import {
  RADIUS_BROWSER_SENTRY_DSN,
  RADIUS_BROWSER_SENTRY_PROJECT,
} from '../src/shared/observability/sentry-config.ts'

const require = createRequire(import.meta.url)

export {
  RADIUS_BROWSER_SENTRY_DSN,
  RADIUS_BROWSER_SENTRY_PROJECT,
} from '../src/shared/observability/sentry-config.ts'

export function readPackageVersion(packageMetadata: Record<string, unknown>): string {
  const version = packageMetadata.version
  return typeof version === 'string' && version.trim() ? version.trim() : '0.0.0'
}

export function readSentrySourceMapsEnabled(): boolean {
  return Boolean(process.env.SENTRY_AUTH_TOKEN?.trim() && process.env.SENTRY_ORG?.trim())
}

export function buildRendererSentryDefines(
  packageMetadata: Record<string, unknown>,
): Record<string, string> {
  const metadata = readRadiusBrowserBuildMetadata(packageMetadata, { isPackaged: false })

  return {
    __RADIUS_BROWSER_VERSION__: JSON.stringify(readPackageVersion(packageMetadata)),
    __RADIUS_BROWSER_SENTRY_DSN__: JSON.stringify(
      process.env.RADIUS_BROWSER_SENTRY_DSN ?? process.env.SENTRY_DSN ?? RADIUS_BROWSER_SENTRY_DSN,
    ),
    __RADIUS_BROWSER_SENTRY_ENABLE_DEV__: JSON.stringify(process.env.RADIUS_BROWSER_SENTRY_ENABLE_DEV === '1'),
    __RADIUS_BROWSER_RELEASE_LANE__: JSON.stringify(metadata.releaseLane),
    __RADIUS_BROWSER_RELEASE_CHANNEL__: JSON.stringify(metadata.releaseChannel),
    __RADIUS_BROWSER_UPDATE_CHECKS_ENABLED__: JSON.stringify(metadata.updateChecksEnabled),
  }
}

export function buildMainSentryDefines(): Record<string, string> {
  return {
    'process.env.RADIUS_BROWSER_SENTRY_DSN': JSON.stringify(process.env.RADIUS_BROWSER_SENTRY_DSN ?? RADIUS_BROWSER_SENTRY_DSN),
    'process.env.SENTRY_DSN': JSON.stringify(process.env.SENTRY_DSN ?? ''),
    // RADIUS_BROWSER_SENTRY_ENABLE_DEV is deliberately not inlined: the main
    // process reads it at launch, so an unpackaged build (the eval fleet
    // bundle) can turn Sentry on per run. Inlined, it froze to the build
    // shell's value and the launch flag did nothing.
  }
}

export function createSentrySourceMapPlugin(packageVersion: string): PluginOption | null {
  const authToken = process.env.SENTRY_AUTH_TOKEN?.trim()
  const org = process.env.SENTRY_ORG?.trim()
  if (!authToken || !org) return null

  initializeSentryBuildTrust()

  const { sentryVitePlugin } = require('@sentry/vite-plugin') as {
    sentryVitePlugin: (options: Record<string, unknown>) => PluginOption
  }

  return sentryVitePlugin({
    org,
    project: process.env.RADIUS_BROWSER_SENTRY_PROJECT ?? RADIUS_BROWSER_SENTRY_PROJECT,
    authToken,
    release: {
      name: `radiusbrowser@${packageVersion}`,
    },
    sourcemaps: {
      filesToDeleteAfterUpload: ['./**/*.map'],
    },
  })
}
