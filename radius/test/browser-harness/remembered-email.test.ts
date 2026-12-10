import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { JSDOM } from 'jsdom'

import { buildReadonlyPageEvalSource } from '../../src/main/features/browser-harness/page-session/page-eval-facade.ts'
import {
  gmailReopenUrl,
  listRememberedEmailAccounts,
  readGmailAccountLabel,
  rememberGmailAccount,
} from '../../src/main/features/browser-harness/workspace/remembered-email.ts'
import { createBrowserHarnessToolDefinitions } from '../../src/main/lib/browser-use/tool-factory.ts'

const FIRST_INBOX = 'https://mail.google.com/mail/u/0/#inbox'
const SECOND_INBOX = 'https://mail.google.com/mail/u/1/#inbox'
const NOW = Date.UTC(2026, 11, 9)

test('reopen URLs are constrained to Gmail inboxes and discard message, search and query data', () => {
  assert.equal(gmailReopenUrl('https://mail.google.com/mail/u/0/?secret=secret#search/private-message'), FIRST_INBOX)
  assert.equal(gmailReopenUrl('https://mail.google.com/mail/u/1#inbox/message-id'), SECOND_INBOX)
  for (const url of [
    'https://mail.google.com.example.com/mail/u/0/',
    'https://accounts.google.com/signin',
    'https://mail.google.com:8080/mail/u/0/',
    'http://mail.google.com/mail/u/0/',
    'https://name:secret@mail.google.com/mail/u/0/',
    'https://mail.google.com/mail/u/0/redirect',
  ]) {
    assert.equal(gmailReopenUrl(url), null)
  }
})

test('the isolated-world probe reads the current visible account control in a rendered mailbox', async () => {
  const browser = new JSDOM(`
    <input name="q" style="visibility: visible" value="private search text">
    <a style="visibility: hidden" href="https://accounts.google.com/SignOutOptions?hl=en"
       aria-label="Google Account: Hidden (other@example.com)"></a>
    <a style="visibility: visible" href="https://accounts.google.com/SignOutOptions?hl=en"
       aria-label="Google Account: Example (work@example.com)"></a>
  `, { url: FIRST_INBOX, runScripts: 'outside-only' })
  try {
    // JSDOM has no layout. Give each element a rectangle, including the
    // visibility:hidden element, so the probe still exercises that check.
    Object.defineProperty(browser.window.Element.prototype, 'getClientRects', {
      value: () => [{ width: 10, height: 10 }],
    })
    const source = buildReadonlyPageEvalSource({
      source: readGmailAccountLabel.toString(),
      sourceKind: 'function',
      serializedArgs: '[]',
      traceReads: false,
    })
    assert.equal(await browser.window.eval(source), 'work@example.com')
    browser.window.document.querySelector('input')?.remove()
    assert.equal(await browser.window.eval(source), null)
  } finally {
    browser.window.close()
  }
})

test('verified hints survive a new lookup, keep distinct accounts and stay in their profile store', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'radius-remembered-email-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const work = path.join(root, 'work')
  const personal = path.join(root, 'personal')
  mkdirSync(work)
  mkdirSync(personal)

  rememberGmailAccount(work, FIRST_INBOX, 'Work@Example.com', NOW)
  rememberGmailAccount(work, SECOND_INBOX, 'other@example.com', NOW + 1)
  rememberGmailAccount(work, SECOND_INBOX, 'work@example.com', NOW + 2)
  rememberGmailAccount(work, SECOND_INBOX, 'work@example.com', NOW + 3)
  rememberGmailAccount(work, FIRST_INBOX, 'message text', NOW + 4)
  rememberGmailAccount(work, 'https://accounts.google.com/signin', 'signedout@example.com', NOW + 4)

  assert.deepEqual(listRememberedEmailAccounts(work), [
    { service: 'Gmail', accountLabel: 'work@example.com', reopenUrl: SECOND_INBOX, lastVerifiedAt: NOW + 2 },
    { service: 'Gmail', accountLabel: 'other@example.com', reopenUrl: SECOND_INBOX, lastVerifiedAt: NOW + 1 },
  ])
  assert.deepEqual(listRememberedEmailAccounts(personal), [])
  const file = path.join(work, 'radius-remembered-email.json')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.doesNotMatch(readFileSync(file, 'utf8'), /message text|signedout/)
  writeFileSync(file, 'partial JSON')
  assert.deepEqual(listRememberedEmailAccounts(work), [])
})

test('the shared browser_tabs tool requests account hints only for email tasks', async () => {
  const inputs: unknown[] = []
  const tabs = createBrowserHarnessToolDefinitions(async (method, params) => {
    inputs.push({ method, params })
    return { content: [] }
  }).find(tool => tool.name === 'browser_tabs')
  assert.ok(tabs)
  await tabs.execute('email', tabs.prepareArguments({ service: 'email' }))
  await tabs.execute('default', tabs.prepareArguments({}))
  await tabs.execute('unsupported', tabs.prepareArguments({ service: 'calendar' }))
  assert.deepEqual(inputs, [
    { method: 'browser_tabs', params: { service: 'email' } },
    { method: 'browser_tabs', params: {} },
    { method: 'browser_tabs', params: {} },
  ])
})
