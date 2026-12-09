import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { nuxLegalDocumentUrl } from '../../src/shared/nux/legal-document'

function sourceFunction(path: string, name: string): string {
  const source = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const fn = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)
  assert.ok(fn)
  return ts.transpileModule(`${fn.getText(source)}\nexports.${name}=${name}`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
}
const parserSource = sourceFunction('../../src/main/features/settings/native-settings-bridge.ts', 'parseNativeNuxAction')
const handlerSource = sourceFunction('../../src/main/index.ts', 'handleNativeNuxAction')

test('legal destinations are exact public HTTPS pages, never renderer-supplied URLs', () => {
  assert.equal(nuxLegalDocumentUrl('terms'), 'https://radius.computer/terms')
  assert.equal(nuxLegalDocumentUrl('privacy'), 'https://radius.computer/privacy')
  for (const value of [null, undefined, {}, [], 'Terms', 'https://evil.test', 'javascript:alert(1)', '../privacy']) {
    assert.equal(nuxLegalDocumentUrl(value), null)
  }
})

test('native parser accepts only document identifiers and strips extra payload', () => {
  const exports: Record<string, (json: string) => unknown> = {}
  runInNewContext(parserSource, { exports, nuxLegalDocumentUrl })
  for (const document of ['terms', 'privacy']) {
    assert.equal(JSON.stringify(exports.parseNativeNuxAction(JSON.stringify({
      type: 'open-legal-document', document, url: 'https://evil.test', password: 'discarded',
    }))), JSON.stringify({ type: 'open-legal-document', document }))
  }
  for (const document of ['', 'https://evil.test', null, {}, []]) {
    assert.equal(JSON.stringify(exports.parseNativeNuxAction(JSON.stringify({ type: 'open-legal-document', document }))),
      JSON.stringify({ type: 'analytics-ignored' }))
  }
})

test('real main handler opens the selected document without auth or setup mutation', async () => {
  const opened: string[] = []
  const exports: Record<string, (action: unknown) => Promise<void>> = {}
  runInNewContext(handlerSource, {
    exports, nuxLegalDocumentUrl, createMacNativeSettingsBridge: () => ({}),
    shell: { openExternal: async (url: string) => { opened.push(url) } },
  })
  for (const document of ['terms', 'privacy', 'https://evil.test']) {
    await exports.handleNativeNuxAction({ type: 'open-legal-document', document })
  }
  assert.deepEqual(opened, ['https://radius.computer/terms', 'https://radius.computer/privacy'])
})

test('external-browser failure is contained without rejecting the native action', async () => {
  const warnings: unknown[] = []
  const exports: Record<string, (action: unknown) => Promise<void>> = {}
  runInNewContext(handlerSource, {
    exports, nuxLegalDocumentUrl, createMacNativeSettingsBridge: () => ({}),
    console: { warn: (...args: unknown[]) => warnings.push(args) },
    shell: { openExternal: async () => { throw new Error('Browser unavailable') } },
  })
  await exports.handleNativeNuxAction({ type: 'open-legal-document', document: 'privacy' })
  assert.equal(warnings.length, 1)
})

test('legal actions do not enter the setup analytics event mapping', () => {
  const exports: Record<string, (action: unknown) => void> = {}
  runInNewContext(sourceFunction('../../src/main/index.ts', 'trackNativeNuxInteraction'), {
    exports, nativeNuxAnalytics: { interaction: () => assert.fail('Legal links are not setup funnel actions') },
  })
  exports.trackNativeNuxInteraction({ type: 'open-legal-document', document: 'terms' })
})

test('analytics mapping typechecks against the real NativeNuxAction union', () => {
  const radius = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
  const mainPath = resolve(radius, 'src/main/index.ts')
  const main = ts.createSourceFile(mainPath, readFileSync(mainPath, 'utf8'), ts.ScriptTarget.Latest, true)
  const tracker = main.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'trackNativeNuxInteraction')
  assert.ok(tracker)
  const virtualPath = resolve(radius, 'src/main/nux-analytics-typecheck-fixture.ts')
  const virtualSource = [
    "import type { NativeNuxAction } from './features/settings/native-settings-bridge'",
    "import type { ProductAnalyticsNuxAction } from '../shared/product-analytics/contracts'",
    'declare const nativeNuxAnalytics: { interaction(action: ProductAnalyticsNuxAction, attributes?: unknown): void }',
    tracker.getText(main),
    'export { trackNativeNuxInteraction }',
  ].join('\n')
  const configPath = resolve(radius, 'tsconfig.node.json')
  const config = ts.readConfigFile(configPath, ts.sys.readFile)
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, radius)
  const options = { ...parsed.options, composite: false, incremental: false, noEmit: true, skipLibCheck: true }
  const host = ts.createCompilerHost(options)
  const getSourceFile = host.getSourceFile.bind(host)
  host.getSourceFile = (path, languageVersion, onError, shouldCreateNewSourceFile) => path === virtualPath
    ? ts.createSourceFile(path, virtualSource, languageVersion, true)
    : getSourceFile(path, languageVersion, onError, shouldCreateNewSourceFile)
  const program = ts.createProgram([virtualPath], options, host)
  const file = program.getSourceFile(virtualPath)
  assert.ok(file)
  const diagnostics = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)]
  assert.deepEqual(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')), [])
})
