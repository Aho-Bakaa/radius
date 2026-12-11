import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HEIGHT_TRACE_FILE_NAME = 'radius-project-git-height-trace.jsonl'

export function projectGitHeightTraceFile(platform: NodeJS.Platform = process.platform): string {
  // `/tmp` resolves to `<drive>:\tmp` on Windows, which normally does not exist.
  if (platform === 'win32') {
    return join(tmpdir(), HEIGHT_TRACE_FILE_NAME)
  }
  return `/tmp/${HEIGHT_TRACE_FILE_NAME}`
}
