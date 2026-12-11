import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildRadiusCoreFileViewerPageUrl,
  buildRadiusCoreProjectGitDiffPageUrl,
  buildRadiusCoreProjectSettingsPageUrl,
  buildRadiusCoreTerminalPopoutPageUrl,
  CHROME_DOWNLOADS_URL,
  DIALOG_PLAYGROUND_URL,
  DOWNLOADS_URL,
  metadataWithRadiusCoreSurfaceInstanceForInternalPageUrl,
  NEWTAB_URL,
  parseFileViewerPageUrl,
  resolveInternalPageAlias,
  toUserFacingInternalPageUrl,
} from '../../src/shared/internal-pages/urls.ts'
import { buildRadiusCoreChatPageUrl } from '../../src/shared/chat/chat-url.ts'
import {
  buildRadiusCoreSurfaceUrl,
  readRadiusCoreSurfaceInstanceFromMetadata,
} from '../../src/shared/radius-core-surfaces'

test('default browser tab URL opens the Radius chat start page', () => {
  assert.equal(NEWTAB_URL, 'radius://chat/')
})

test('the retired Sol scheme is not treated as an internal-page alias', () => {
  const retiredUrl = 'sol://settings'
  assert.equal(resolveInternalPageAlias(retiredUrl), retiredUrl)
  assert.equal(toUserFacingInternalPageUrl(retiredUrl), retiredUrl)
})

test('the removed browser-shell scheme is not treated as an internal-page alias', () => {
  const retiredUrl = 'browser-shell://settings'
  assert.equal(resolveInternalPageAlias(retiredUrl), retiredUrl)
  assert.equal(toUserFacingInternalPageUrl(retiredUrl), retiredUrl)
})

test('newtab aliases execute as the Radius Core chat start surface', () => {
  const radiusCoreChatUrl = buildRadiusCoreSurfaceUrl('chat')
  assert.equal(resolveInternalPageAlias('chrome://newtab'), radiusCoreChatUrl)
  assert.equal(resolveInternalPageAlias('chrome://new-tab-page/'), radiusCoreChatUrl)
  assert.equal(
    resolveInternalPageAlias('radius://newtab/?projectAttached=1#ready'),
    buildRadiusCoreSurfaceUrl('chat', {
      query: { projectAttached: '1' },
      hash: 'ready',
    }),
  )
  assert.equal(
    resolveInternalPageAlias('radius://chat/?projectAttached=1#ready'),
    buildRadiusCoreSurfaceUrl('chat', {
      query: { projectAttached: '1' },
      hash: 'ready',
    }),
  )
  assert.equal(toUserFacingInternalPageUrl(radiusCoreChatUrl), 'radius://chat/')
  assert.equal(toUserFacingInternalPageUrl(buildRadiusCoreSurfaceUrl('newtab')), 'radius://newtab/')
})

test('newtab command URLs execute on the Radius Core surface that owns their route', () => {
  assert.equal(
    resolveInternalPageAlias('radius://newtab/?startChat=1&prompt=hello'),
    buildRadiusCoreSurfaceUrl('chat', {
      query: { startChat: '1', prompt: 'hello' },
    }),
  )
  assert.equal(
    resolveInternalPageAlias('radius://chat/?startChat=1&prompt=hello'),
    buildRadiusCoreSurfaceUrl('chat', {
      query: { startChat: '1', prompt: 'hello' },
    }),
  )
  assert.equal(
    resolveInternalPageAlias('radius://chat/#start-chat-123?prompt=hello'),
    buildRadiusCoreSurfaceUrl('chat', {
      hash: 'start-chat-123?prompt=hello',
    }),
  )
})

test('Chrome WebUI routes display as Radius URLs while loading Chrome internals', () => {
  assert.equal(resolveInternalPageAlias('radius://settings'), 'chrome://settings')
  assert.equal(resolveInternalPageAlias('radius://settings/security'), 'chrome://settings/security')
  assert.equal(resolveInternalPageAlias('radius://password-manager'), 'chrome://password-manager')
  assert.equal(resolveInternalPageAlias('radius://password-manager/'), 'chrome://password-manager/')
  assert.equal(resolveInternalPageAlias('radius://password-manager/passwords'), 'chrome://password-manager/passwords')
  assert.equal(resolveInternalPageAlias('radius://discards'), 'chrome://discards')
  assert.equal(resolveInternalPageAlias('radius://extensions/?id=abc'), 'chrome://extensions/?id=abc')
  assert.equal(toUserFacingInternalPageUrl('chrome://settings/security'), 'radius://settings/security')
  assert.equal(toUserFacingInternalPageUrl('chrome://password-manager'), 'radius://password-manager')
  assert.equal(toUserFacingInternalPageUrl('chrome://password-manager/passwords'), 'radius://password-manager/passwords')
  assert.equal(toUserFacingInternalPageUrl('chrome://discards'), 'radius://discards')
  assert.equal(toUserFacingInternalPageUrl('chrome://extensions/?id=abc'), 'radius://extensions/?id=abc')
  assert.equal(toUserFacingInternalPageUrl('chrome://history/'), 'radius://history/')
})

test('removed direct Radius pages fall back to Chrome-owned routes', () => {
  assert.equal(resolveInternalPageAlias('radius://editing-events'), 'chrome://editing-events')
  assert.equal(resolveInternalPageAlias('radius://tab-tearout-debug'), 'chrome://tab-tearout-debug')
  assert.equal(toUserFacingInternalPageUrl('radius://chat/?id=abc'), 'radius://chat/?id=abc')
})

test('Radius Core surface aliases execute as WebUI resource pages and display as Radius routes', () => {
  const chatUrl = buildRadiusCoreChatPageUrl('chat:abc')
  const terminalUrl = buildRadiusCoreTerminalPopoutPageUrl({
    scopeId: 'scope-1',
    conversationId: 'chat:abc',
    terminalInstanceId: 'terminal-1',
  })
  const diffsUrl = buildRadiusCoreProjectGitDiffPageUrl({
    projectPath: '/repo/app',
    projectLabel: 'App',
    mode: 'branch',
    baseBranch: 'release/next',
  })
  const filesUrl = buildRadiusCoreFileViewerPageUrl({
    filePath: '/repo/app/page.jsx',
    line: 7,
  })
  const projectSettingsUrl = buildRadiusCoreProjectSettingsPageUrl({
    projectPath: '/repo/app',
    projectLabel: 'App',
  })
  const dialogPlaygroundUrl = buildRadiusCoreSurfaceUrl('dialog-playground')

  assert.equal(resolveInternalPageAlias('radius://chat/?id=chat%3Aabc'), chatUrl)
  assert.equal(toUserFacingInternalPageUrl(chatUrl), 'radius://chat/?id=chat%3Aabc')

  assert.equal(
    resolveInternalPageAlias('radius://terminal/?scopeId=scope-1&conversationId=chat%3Aabc&terminalInstanceId=terminal-1'),
    terminalUrl,
  )
  assert.equal(
    toUserFacingInternalPageUrl(terminalUrl),
    'radius://terminal/?scopeId=scope-1&conversationId=chat%3Aabc&terminalInstanceId=terminal-1',
  )

  assert.equal(
    resolveInternalPageAlias('radius://diffs/?projectPath=%2Frepo%2Fapp&projectLabel=App'),
    'radius://diffs/?projectPath=%2Frepo%2Fapp&projectLabel=App',
  )
  assert.equal(
    toUserFacingInternalPageUrl(diffsUrl),
    'radius://diffs/?projectPath=%2Frepo%2Fapp&projectLabel=App&mode=branch&baseBranch=release%2Fnext',
  )
  assert.equal(
    resolveInternalPageAlias('radius://files/?path=%2Frepo%2Fapp%2Fpage.jsx&line=7'),
    filesUrl,
  )
  assert.equal(
    resolveInternalPageAlias('chrome-extension://ipfpagldkkhnhogkiickbhfhealnoimd/repo/app/page.jsx:7'),
    filesUrl,
  )
  assert.equal(
    toUserFacingInternalPageUrl(filesUrl),
    'radius://files/?path=%2Frepo%2Fapp%2Fpage.jsx&line=7',
  )
  assert.equal(
    resolveInternalPageAlias('radius://project-settings/?projectPath=%2Frepo%2Fapp&projectLabel=App'),
    projectSettingsUrl,
  )
  assert.equal(
    toUserFacingInternalPageUrl(projectSettingsUrl),
    'radius://project-settings/?projectPath=%2Frepo%2Fapp&projectLabel=App',
  )
  assert.equal(DIALOG_PLAYGROUND_URL, 'radius://dialog-playground/')
  assert.equal(resolveInternalPageAlias(DIALOG_PLAYGROUND_URL), dialogPlaygroundUrl)
  assert.equal(toUserFacingInternalPageUrl(dialogPlaygroundUrl), DIALOG_PLAYGROUND_URL)
})

test('encoded absolute file paths decode once before file viewer routing', () => {
  const filesUrl = resolveInternalPageAlias(
    '/Users/dev/Desktop/Radius%20File%20Viewer%20Test%20Files/02-sample-image.png',
  )

  assert.doesNotMatch(filesUrl, /%2520/u)
  assert.deepEqual(parseFileViewerPageUrl(filesUrl), {
    filePath: '/Users/dev/Desktop/Radius File Viewer Test Files/02-sample-image.png',
    line: null,
    column: null,
    workspacePath: null,
  })

  const encodedColonUrl = resolveInternalPageAlias('/Users/dev/Desktop/recording%3A123')
  assert.deepEqual(parseFileViewerPageUrl(encodedColonUrl), {
    filePath: '/Users/dev/Desktop/recording:123',
    line: null,
    column: null,
    workspacePath: null,
  })

  const encodedColonWithLineUrl = resolveInternalPageAlias('/Users/dev/Desktop/recording%3A123:7')
  assert.deepEqual(parseFileViewerPageUrl(encodedColonWithLineUrl), {
    filePath: '/Users/dev/Desktop/recording:123',
    line: 7,
    column: null,
    workspacePath: null,
  })
})

test('Radius Core internal page metadata is stamped from user-facing aliases', () => {
  const metadata = metadataWithRadiusCoreSurfaceInstanceForInternalPageUrl(
    undefined,
    'radius://diffs/?projectPath=%2Frepo%2Fapp&projectLabel=App&mode=branch',
  )
  const instance = readRadiusCoreSurfaceInstanceFromMetadata(metadata)

  assert.equal(instance?.surfaceName, 'diffs')
  assert.equal(instance?.url, buildRadiusCoreProjectGitDiffPageUrl({
    projectPath: '/repo/app',
    projectLabel: 'App',
    mode: 'branch',
  }))
})

test('downloads stay on the Chrome-owned WebUI route', () => {
  assert.equal(CHROME_DOWNLOADS_URL, 'chrome://downloads')
  assert.equal(DOWNLOADS_URL, CHROME_DOWNLOADS_URL)
  assert.equal(resolveInternalPageAlias('chrome://downloads'), 'chrome://downloads')
  assert.equal(resolveInternalPageAlias('radius://downloads'), 'chrome://downloads')
  assert.equal(toUserFacingInternalPageUrl('chrome://downloads'), 'chrome://downloads')
  assert.equal(toUserFacingInternalPageUrl('radius://downloads/index.html'), 'chrome://downloads')
})

test('local HTML file URLs pass through for browser rendering unless a line or column is targeted', () => {
  for (const url of [
    'file:///Users/dev/Documents/report.html',
    'file:///Users/dev/Documents/page.HTM',
    'file:///Users/dev/Documents/doc.xhtml#section',
    'file:///Users/dev/Documents/snapshot.mhtml?raw=1',
    'file:///Users/dev/Documents/snapshot.mht',
  ]) {
    assert.equal(parseFileViewerPageUrl(url), null, url)
    assert.equal(resolveInternalPageAlias(url), url, url)
  }

  const explicitViewer = buildRadiusCoreFileViewerPageUrl({ filePath: '/Users/dev/Documents/report.html' })
  assert.equal(resolveInternalPageAlias(explicitViewer), explicitViewer)
  assert.equal(parseFileViewerPageUrl(explicitViewer)?.filePath, '/Users/dev/Documents/report.html')

  const withLineSuffix = resolveInternalPageAlias('file:///Users/dev/Documents/report.html:42:7')
  assert.deepEqual(parseFileViewerPageUrl(withLineSuffix), {
    filePath: '/Users/dev/Documents/report.html',
    line: 42,
    column: 7,
    workspacePath: null,
  })

  const withLineQuery = resolveInternalPageAlias('file:///Users/dev/Documents/report.html?line=15')
  assert.deepEqual(parseFileViewerPageUrl(withLineQuery), {
    filePath: '/Users/dev/Documents/report.html',
    line: 15,
    column: null,
    workspacePath: null,
  })
})
