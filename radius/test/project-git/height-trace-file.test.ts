import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { projectGitHeightTraceFile } from '../../src/main/lib/project-git/height-trace-file.ts'

const NAME = 'radius-project-git-height-trace.jsonl'

function withTmpdir(directory: string, run: () => void): void {
  const keys = ['TMPDIR', 'TMP', 'TEMP'] as const
  const saved = keys.map((key) => process.env[key])
  for (const key of keys) process.env[key] = directory
  try {
    run()
  } finally {
    keys.forEach((key, index) => {
      const value = saved[index]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    })
  }
}

test('darwin and linux keep the exact /tmp path', () => {
  assert.equal(projectGitHeightTraceFile('darwin'), `/tmp/${NAME}`)
  assert.equal(projectGitHeightTraceFile('linux'), `/tmp/${NAME}`)
})

test('win32 resolves through the OS temp directory', () => {
  withTmpdir('/radius-win-tmpdir-test', () => {
    const expected = join(tmpdir(), NAME)
    assert.ok(expected.startsWith(join('/radius-win-tmpdir-test')))
    assert.equal(projectGitHeightTraceFile('win32'), expected)
    assert.notEqual(projectGitHeightTraceFile('win32'), `/tmp/${NAME}`)
  })
})
