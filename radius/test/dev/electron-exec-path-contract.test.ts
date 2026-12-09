import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import test from 'node:test'

import { electronSourceTest } from '../helpers/electron-source.ts'

const radiusRoot = join(import.meta.dirname, '../..')
const resolverPath = join(radiusRoot, 'scripts/resolve-electron-exec-path.cjs')
const devElectronCliArgsPath = join(radiusRoot, 'scripts/resolve-dev-electron-cli-args.cjs')
const devElectronViteRunnerPath = join(radiusRoot, 'scripts/run-electron-vite-dev.cjs')
const devUserDataDirPath = join(radiusRoot, 'scripts/resolve-dev-user-data-dir.cjs')

// Reads the Electron fork's source: skipped where the fork is not checked out (app CI).
electronSourceTest('Radius dev forces electron-vite to use the Radius Electron fork alias', async () => {
  const packageJson = JSON.parse(
    await readFile(join(radiusRoot, 'package.json'), 'utf8'),
  ) as { scripts?: Record<string, string> }
  const devScript = [
    packageJson.scripts?.dev ?? '',
    await readFile(join(radiusRoot, 'scripts/run-dev.cjs'), 'utf8'),
  ].join('\n')
  const devRunner = await readFile(devElectronViteRunnerPath, 'utf8')
  const builderConfig = await readFile(join(radiusRoot, 'electron-builder.yml'), 'utf8')
  const makefile = await readFile(join(radiusRoot, '..', 'Makefile'), 'utf8')
  const electronForkRoot = join(radiusRoot, '..', 'electron-dev', 'src', 'electron')
  const electronBrowserMainParts = await readFile(
    join(electronForkRoot, 'shell/browser/electron_browser_main_parts.cc'),
    'utf8',
  )
  const browserProcessImpl = await readFile(
    join(electronForkRoot, 'shell/browser/browser_process_impl.cc'),
    'utf8',
  )

  assert.match(
    devScript,
    /ELECTRON_EXEC_PATH = runNodeScript\('\.\/scripts\/resolve-electron-exec-path\.cjs'\)/,
    'electron-vite should not resolve a root workspace electron peer',
  )
  assert.match(
    devScript,
    /ELECTRON_OS_CRYPT_APP_NAME = env\.ELECTRON_OS_CRYPT_APP_NAME \|\| 'Radius Dev'/,
    'direct Radius dev launches should use the dev-only macOS OSCrypt identity',
  )
  assert.match(
    devScript,
    /run-electron-vite-dev\.cjs/,
    'direct Radius dev launches should use the wrapper that forwards Electron CLI args after --',
  )
  assert.match(
    devRunner,
    /resolveDevElectronCliArgs/,
    'the dev runner should merge required Electron CLI args instead of replacing developer args',
  )
  assert.match(
    devRunner,
    /args\.push\('--', \.\.\.electronArgs\)/,
    'the dev runner should pass Electron args after -- so electron-vite does not overwrite them with []',
  )
  assert.match(
    devScript,
    /resolve-dev-user-data-dir\.cjs/,
    'direct Radius dev launches should use an isolated dev user data directory',
  )
  assert.doesNotMatch(
    devScript,
    /RADIUS_SECURE_JSON_STORE_ALLOW_PLAINTEXT_FALLBACK/,
    'direct Radius dev launches should not expose a plaintext secure-store write fallback',
  )
  assert.doesNotMatch(
    devScript,
    /unset [^;']*ELECTRON_EXEC_PATH/,
    'the dev script should not clear the Radius-local Electron executable override',
  )

  const resolved = execFileSync(
    process.execPath,
    [resolverPath],
    { cwd: radiusRoot, encoding: 'utf8' },
  )

  assert.match(
    resolved,
    /@sandbox-technologies[+/]electron/,
    'Radius-local electron alias should resolve to @sandbox-technologies/electron',
  )
  assert.match(
    makefile,
    /ELECTRON_OS_CRYPT_APP_NAME="Radius Dev"/,
    'local Electron.app launches should use a dev-only macOS OSCrypt Keychain identity',
  )
  assert.doesNotMatch(
    makefile,
    /node scripts\/resolve-dev-electron-cli-args\.cjs/,
    'make dev should let the Radius dev runner forward Electron args after --',
  )
  assert.match(
    makefile,
    /BROWSER_SHELL_USER_DATA_DIR="\$\$BROWSER_SHELL_USER_DATA_DIR"/,
    'make dev should pass an isolated dev user data directory to Radius',
  )
  assert.match(
    makefile,
    /node scripts\/resolve-dev-user-data-dir\.cjs/,
    'make dev should compute an isolated dev user data directory',
  )
  assert.doesNotMatch(
    makefile,
    /RADIUS_SECURE_JSON_STORE_ALLOW_PLAINTEXT_FALLBACK/,
    'make dev should not expose a plaintext secure-store write fallback',
  )
  assert.match(
    builderConfig,
    /helperBundleId: com\.inspector\.radiusbrowser\.helper/,
    'packaged helpers should use stable Radius bundle identifiers for macOS trust decisions',
  )
  assert.match(
    builderConfig,
    /ELECTRON_OS_CRYPT_APP_NAME: "Radius"/,
    'packaged launches should preserve the legacy Chromium OSCrypt keychain identity',
  )
  assert.match(
    electronBrowserMainParts,
    /trimmed_env_app_name == kRadiusOSCryptAppName[\s\S]*bundle_app_name == kRadiusOSCryptAppName[\s\S]*return kRadiusOSCryptAppName[\s\S]*return kRadiusDevOSCryptAppName/,
    'the Electron fork should only honor the legacy production OSCrypt identity for a bundled Radius.app',
  )
  assert.match(
    electronBrowserMainParts,
    /fallback_app_name == kRadiusOSCryptAppName\)[\s\S]*return kRadiusDevOSCryptAppName/,
    'unbranded local Electron.app launches should not fall back to the production Radius Keychain item',
  )
  assert.match(
    browserProcessImpl,
    /os_crypt_async_->GetInstance\(base::BindOnce\([\s\S]*OSCrypt\.AsyncInitialization\.Time/,
    'Electron should prewarm OSCrypt providers at startup like Chrome',
  )

  const cliArgsEnv = {
    ...process.env,
    ELECTRON_CLI_ARGS: '["--remote-debugging-port=9444"]',
  }
  delete cliArgsEnv.RADIUS_DEV_USE_MOCK_KEYCHAIN
  const mergedCliArgs = JSON.parse(execFileSync(
    process.execPath,
    [devElectronCliArgsPath],
    { cwd: radiusRoot, env: cliArgsEnv, encoding: 'utf8' },
  )) as string[]
  assert.deepEqual(
    mergedCliArgs,
    process.platform === 'darwin'
      ? ['--remote-debugging-port=9444', '--use-mock-keychain']
      : ['--remote-debugging-port=9444'],
    'dev Electron CLI args should preserve existing args and add mock keychain only on macOS',
  )

  const disabledMockCliArgs = JSON.parse(execFileSync(
    process.execPath,
    [devElectronCliArgsPath],
    {
      cwd: radiusRoot,
      env: {
        ...cliArgsEnv,
        RADIUS_DEV_USE_MOCK_KEYCHAIN: '0',
      },
      encoding: 'utf8',
    },
  )) as string[]
  assert.deepEqual(
    disabledMockCliArgs,
    ['--remote-debugging-port=9444'],
    'RADIUS_DEV_USE_MOCK_KEYCHAIN=0 should be the explicit escape hatch for real Keychain testing',
  )

  const runnerDryRun = JSON.parse(execFileSync(
    process.execPath,
    [devElectronViteRunnerPath],
    {
      cwd: radiusRoot,
      env: {
        ...cliArgsEnv,
        RADIUS_ELECTRON_VITE_DEV_DRY_RUN: '1',
      },
      encoding: 'utf8',
    },
  )) as { args: string[] }
  assert.deepEqual(
    runnerDryRun.args,
    process.platform === 'darwin'
      ? ['dev', '--', '--remote-debugging-port=9444', '--use-mock-keychain']
      : ['dev', '--', '--remote-debugging-port=9444'],
    'the dev runner should forward merged Electron args after electron-vite dev --',
  )

  const userDataEnv = {
    ...process.env,
    SLOT: '7',
  }
  delete userDataEnv.BROWSER_SHELL_USER_DATA_DIR
  const devUserDataDir = execFileSync(
    process.execPath,
    [devUserDataDirPath],
    { cwd: radiusRoot, env: userDataEnv, encoding: 'utf8' },
  ).trim()
  assert.doesNotMatch(
    devUserDataDir,
    /Application Support[/\\]Electron/,
    'dev user data should not share Electron.app default storage',
  )
  assert.match(devUserDataDir, /slot7/, 'dev user data should be slot-scoped')
  if (process.platform === 'darwin') {
    assert.match(devUserDataDir, /Application Support[/\\]Radius Dev/, 'macOS dev user data should live under Radius Dev')
  }
})

// Reads the Electron fork's source: skipped where the fork is not checked out (app CI).
electronSourceTest('Radius omnibox search metadata does not access macOS Safe Storage', async () => {
  const electronChromiumRoot = join(radiusRoot, '..', 'electron-dev', 'src')
  const electronForkRoot = join(electronChromiumRoot, 'electron')
  const [
    browserContext,
    webDatabaseServiceHeader,
    webDatabaseServiceImpl,
    encryptorHeader,
    encryptorImpl,
  ] = await Promise.all([
    readFile(join(electronForkRoot, 'shell/browser/electron_browser_context.cc'), 'utf8'),
    readFile(join(electronChromiumRoot, 'components/webdata/common/web_database_service.h'), 'utf8'),
    readFile(join(electronChromiumRoot, 'components/webdata/common/web_database_service.cc'), 'utf8'),
    readFile(join(electronChromiumRoot, 'components/os_crypt/async/common/encryptor.h'), 'utf8'),
    readFile(join(electronChromiumRoot, 'components/os_crypt/async/common/encryptor.cc'), 'utf8'),
  ])

  assert.match(
    browserContext,
    /#if BUILDFLAG\(IS_MAC\)[\s\S]*keyword_web_database_->LoadDatabaseWithoutOSCryptForNonSecretData\(\);[\s\S]*#else[\s\S]*keyword_web_database_->LoadDatabase\(g_browser_process->os_crypt_async\(\)\);[\s\S]*#endif/,
    'macOS SearchEnginesWebData.db should load through a non-secret path so omnibox searches never wake Keychain',
  )
  assert.match(
    browserContext,
    /autofill_web_database_->LoadDatabase\(g_browser_process->os_crypt_async\(\)\);/,
    'AutofillWebData.db should continue to use the real macOS-backed encryptor because it can contain user secrets',
  )
  assert.match(
    browserContext,
    /PasswordStoreBuiltInBackend>[\s\S]*g_browser_process->os_crypt_async\(\)\);/,
    'password storage should continue to use the real macOS-backed encryptor',
  )
  assert.match(
    webDatabaseServiceHeader,
    /LoadDatabaseWithoutOSCryptForNonSecretData/,
    'WebDatabaseService should expose an explicit non-secret loading API instead of overloading the normal secret path',
  )
  assert.match(
    webDatabaseServiceImpl,
    /CreateForNonSecretDataWithoutOSCryptFallback/,
    'the non-secret web-data loading path should use an encryptor that cannot fall back to OSCrypt',
  )
  assert.match(
    encryptorHeader,
    /allow_os_crypt_sync_fallback_/,
    'the no-Keychain behavior should be modeled on Encryptor rather than by passing null crypto pointers',
  )
  assert.match(
    encryptorImpl,
    /if \(!allow_os_crypt_sync_fallback_\) \{\s*return std::nullopt;\s*\}/,
    'non-secret encryptors should fail encryption without falling through to OSCrypt',
  )
  assert.match(
    encryptorImpl,
    /if \(!allow_os_crypt_sync_fallback_\) \{\s*return false;\s*\}/,
    'non-secret encryptors should report crypto unavailable without falling through to OSCrypt availability checks',
  )
})

// Reads the Electron fork's source: skipped where the fork is not checked out (app CI).
electronSourceTest('Radius repairs corrupted built-in native search engine rows before omnibox use', async () => {
  const electronForkRoot = join(radiusRoot, '..', 'electron-dev', 'src', 'electron')
  const searchEngineService = await readFile(
    join(electronForkRoot, 'shell/browser/search/electron_search_engine_service.cc'),
    'utf8',
  )

  assert.match(
    searchEngineService,
    /void ElectronSearchEngineService::OnTemplateURLServiceLoaded\(\)[\s\S]*RepairBuiltinSearchEngines\(\);[\s\S]*RepairStarterPackEngines\(\)/,
    'built-in search engines should be repaired as soon as Chromium TemplateURLService loads',
  )
  assert.match(
    searchEngineService,
    /TemplateURLMatchesBuiltinRecord[\s\S]*template_url\.url\(\) == SearchUrlToTemplateUrl\(\*url\)[\s\S]*template_url\.suggestions_url\(\)/,
    'repair should verify canonical URL and suggestion templates, not just keyword labels',
  )
  assert.doesNotMatch(
    searchEngineService,
    /RepairPrepopulatedGoogleEngine|IsGoogleSearchEngineTemplateCorrupted/,
    'repair must cover DuckDuckGo and Bing too, not only the Google prepopulate row',
  )
})

test('Radius dev can opt into a local Electron fork executable', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'radius-electron-exec-path-'))
  try {
    const fakeElectron = join(tempDir, 'Electron')
    writeFileSync(fakeElectron, '#!/bin/sh\n')
    chmodSync(fakeElectron, 0o755)

    const resolved = execFileSync(
      process.execPath,
      [resolverPath],
      {
        cwd: radiusRoot,
        encoding: 'utf8',
        env: {
          ...process.env,
          RADIUS_ELECTRON_EXEC_PATH: fakeElectron,
        },
      },
    )

    assert.equal(resolved, fakeElectron)
  } finally {
    rmSync(tempDir, { force: true, recursive: true })
  }
})
