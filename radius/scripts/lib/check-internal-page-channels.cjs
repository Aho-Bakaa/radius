const { execFileSync } = require('node:child_process')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

// Run the real TypeScript contracts at build time. Neither the SDK nor an
// extra channel-list copy is added to the production renderer hot path.
function checkInternalPageChannels(appRoot) {
  execFileSync(process.execPath, [
    // --import takes a URL; a bare C:\ path is read as a "c:" protocol on Windows.
    '--import', pathToFileURL(require.resolve('tsx')).href,
    path.join(appRoot, 'scripts/check-internal-page-channels.ts'),
  ], {
    cwd: appRoot,
    env: { ...process.env, TSX_TSCONFIG_PATH: path.join(appRoot, 'tsconfig.test.json') },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
}

module.exports = { checkInternalPageChannels }
