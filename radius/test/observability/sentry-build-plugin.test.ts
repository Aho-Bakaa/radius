import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'

const require = createRequire(import.meta.url)
// The build config consumes Release Kit's CommonJS SDK through Vite's bundler.
// Use the same CommonJS interop here rather than native ESM named-export probing.
const {
  createSentrySourceMapPlugin,
  readSentrySourceMapsEnabled,
} = require('../../build/radius-vite-sentry.ts') as typeof import('../../build/radius-vite-sentry.ts')
const moduleLoader = require('node:module')
const controlledVariables = [
  'SENTRY_AUTH_TOKEN', 'SENTRY_ORG', 'SSL_CERT_FILE', 'CURL_CA_BUNDLE', 'SSL_CERT_DIR',
  'SENTRY_PROPERTIES', 'OPENSSL_CONF', 'OPENSSL_CONF_INCLUDE',
]

function withIsolatedBuildEnv(run: () => void) {
  const previous = Object.fromEntries(controlledVariables.map((name) => [name, process.env[name]]))
  for (const name of controlledVariables) delete process.env[name]
  try {
    run()
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

test('Sentry source-map plugin installs verified trust before loading the upload integration', () => {
  withIsolatedBuildEnv(() => {
    process.env.SENTRY_AUTH_TOKEN = 'dummy-build-token'
    process.env.SENTRY_ORG = 'test-org'
    const originalLoad = moduleLoader._load
    const calls: Array<Record<string, unknown>> = []
    try {
      moduleLoader._load = function (request: string, ...args: unknown[]) {
        if (request !== '@sentry/vite-plugin') return originalLoad.call(this, request, ...args)
        assert.match(process.env.SSL_CERT_FILE!, /cacert-2026-10-20\.pem$/)
        assert.equal(process.env.CURL_CA_BUNDLE, process.env.SSL_CERT_FILE)
        assert.match(process.env.SSL_CERT_DIR!, /empty-certs$/)
        assert.equal(readFileSync(process.env.SENTRY_PROPERTIES!, 'utf8'), 'http.verify_ssl=true\n')
        return {
          sentryVitePlugin(options: Record<string, unknown>) {
            calls.push(options)
            return { name: 'fixture-sentry' }
          },
        }
      }
      assert.deepEqual(createSentrySourceMapPlugin('1.2.3'), { name: 'fixture-sentry' })
      assert.deepEqual(createSentrySourceMapPlugin('1.2.3'), { name: 'fixture-sentry' })
      assert.equal(calls.length, 2)
      assert.deepEqual(calls[0]?.release, { name: 'radiusbrowser@1.2.3' })
    } finally {
      moduleLoader._load = originalLoad
    }
  })
})

test('Sentry source-map plugin fails before vendor loading when custom trust is unsafe', () => {
  withIsolatedBuildEnv(() => {
    process.env.SENTRY_AUTH_TOKEN = 'dummy-build-token'
    process.env.SENTRY_ORG = 'test-org'
    process.env.SSL_CERT_FILE = '/unreviewed-ca.pem'
    const originalLoad = moduleLoader._load
    let loaded = false
    try {
      moduleLoader._load = function (request: string, ...args: unknown[]) {
        if (request === '@sentry/vite-plugin') loaded = true
        return originalLoad.call(this, request, ...args)
      }
      assert.throws(() => createSentrySourceMapPlugin('1.2.3'), /cannot safely preserve SSL_CERT_FILE/)
      assert.equal(loaded, false)
    } finally {
      moduleLoader._load = originalLoad
    }
  })
})

test('Sentry source-map plugin leaves non-upload builds alone', () => {
  withIsolatedBuildEnv(() => {
    process.env.SSL_CERT_FILE = '/unreviewed-ca.pem'
    assert.equal(readSentrySourceMapsEnabled(), false)
    assert.equal(createSentrySourceMapPlugin('1.2.3'), null)
    assert.equal(process.env.SSL_CERT_FILE, '/unreviewed-ca.pem')
    assert.equal(process.env.SENTRY_PROPERTIES, undefined)
  })
})

test('readSentrySourceMapsEnabled matches createSentrySourceMapPlugin and requires both token and org', () => {
  withIsolatedBuildEnv(() => {
    process.env.SENTRY_AUTH_TOKEN = 'dummy-build-token'
    assert.equal(readSentrySourceMapsEnabled(), false)
    assert.equal(createSentrySourceMapPlugin('1.2.3'), null)

    delete process.env.SENTRY_AUTH_TOKEN
    process.env.SENTRY_ORG = 'test-org'
    assert.equal(readSentrySourceMapsEnabled(), false)
    assert.equal(createSentrySourceMapPlugin('1.2.3'), null)

    process.env.SENTRY_AUTH_TOKEN = 'dummy-build-token'
    assert.equal(readSentrySourceMapsEnabled(), true)
  })
})
