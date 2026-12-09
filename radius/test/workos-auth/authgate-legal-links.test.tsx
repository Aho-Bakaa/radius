import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const legalChannel = 'browser-shell:workos-auth:open-legal-document'
const urls = ['https://radius.computer/terms', 'https://radius.computer/privacy']

// Execute the production modules, substituting only Electron, CSS, and decorative
// icons. The DOM tests exercise the real AuthForm hooks and event handlers.
function load(path: string, dependencies: Record<string, unknown> = {}, globals = {}) {
  const exports: Record<string, any> = {}
  const source = readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8')
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText
  runInNewContext(code, {
    exports, console, ...globals,
    require: (id: string) => {
      if (id in dependencies) return dependencies[id]
      if (id.startsWith('@shared/')) return load(id.replace('@shared/', 'shared/') + '.ts')
      return require(id)
    },
  })
  return exports
}

for (const phase of ['signup', 'signin', 'verify-email'] as const) {
  for (const busy of [false, true]) {
    test(`legal links work without submitting auth: ${phase}, busy=${busy}`, async () => {
      const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://radius.invalid/' })
      const previous = { window: globalThis.window, document: globalThis.document, act: (globalThis as any).IS_REACT_ACT_ENVIRONMENT }
      const opened: string[] = []
      let authCalls = 0
      Object.assign(dom.window, { browserShell: { auth: {
        openLegalDocument: async (document: string) => { opened.push(document); return true },
        passwordSignIn: () => { authCalls++ }, passwordSignUp: () => { authCalls++ }, verifyEmail: () => { authCalls++ },
      } } })
      Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
      const { AuthForm } = load('renderer/app/AuthGate.tsx', {
        '@renderer/features/auth/renderer-auth-session-store': {},
        '@renderer/shared/styles/auth-gate-assets.css': {},
        '@devicon/react': { GithubOriginalIcon: () => null, GoogleOriginalIcon: () => null },
      }, { window: dom.window })
      const root = createRoot(dom.window.document.getElementById('root')!)
      try {
        await act(async () => root.render(<AuthForm busy={busy} initialMode={phase === 'signin' ? 'signin' : 'signup'}
          pendingEmailVerification={phase === 'verify-email' ? { pendingAuthenticationToken: 'synthetic', email: 'synthetic@example.invalid' } : null} />))
        const links = [...dom.window.document.querySelectorAll<HTMLAnchorElement>('.radius-auth-gate__legal a')]
        assert.equal(links.length, 2)
        assert.deepEqual(links.map(link => link.textContent), ['Terms of Service', 'Privacy Policy'])
        assert.deepEqual(links.map(link => link.href), urls)
        for (const link of links) {
          link.focus()
          assert.equal(dom.window.document.activeElement, link)
          assert.equal(link.tabIndex, 0)
          const event = new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })
          await act(async () => { link.dispatchEvent(event) })
          assert.equal(event.defaultPrevented, true, 'do not navigate the gated renderer')
        }
        assert.deepEqual(opened, ['terms', 'privacy'])
        assert.equal(authCalls, 0)
        assert.equal(dom.window.document.querySelector('form')?.dataset.authStep, phase === 'verify-email' ? 'verify-email' : 'credentials')
        assert.equal(dom.window.document.querySelector('input[name="email"]')?.getAttribute('value') ?? '', '')

        ;(dom.window as any).browserShell.auth.openLegalDocument = async () => { throw new Error('unavailable') }
        await act(async () => links[0].click())
        assert.match(dom.window.document.querySelector('[role="alert"]')?.textContent ?? '', /could not open/i)
        assert.equal(authCalls, 0)
      } finally {
        await act(async () => root.unmount())
        Object.assign(globalThis, { window: previous.window, document: previous.document, IS_REACT_ACT_ENVIRONMENT: previous.act })
        dom.window.close()
      }
    })
  }
}

test('legal IPC allowlists destinations without requiring or mutating an auth session', async () => {
  const callbacks = new Map<string, (...args: any[]) => any>()
  const opened: string[] = []
  let fail = false
  const module = load('main/lib/workos-auth/ipc-handlers.ts', {
    electron: {
      ipcMain: { handle: (channel: string, handler: (...args: any[]) => any) => callbacks.set(channel, handler) },
      shell: { openExternal: async (url: string) => { if (fail) throw new Error('unavailable'); opened.push(url) } },
    },
  })
  module.registerWorkOSAuthIpcHandlers(new Proxy({}, { get: () => () => { assert.fail('legal link must not invoke auth') } }))
  const handler = callbacks.get(legalChannel)
  assert.ok(handler, 'legal IPC must be registered')
  assert.equal(await handler({}, 'terms'), true)
  assert.equal(await handler({}, 'privacy'), true)
  assert.deepEqual(opened, urls)
  for (const invalid of [undefined, null, '', 'toString', '__proto__', 'constructor', 'https://evil.invalid', { document: 'terms' }]) {
    assert.equal(await handler({}, invalid), false)
  }
  assert.deepEqual(opened, urls)
  fail = true
  assert.equal(await handler({}, 'terms'), false)
})
