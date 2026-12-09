import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import type * as TitleState from '../../src/main/lib/terminal/terminal-title-state.ts'
import * as contracts from '../../src/shared/terminal/contracts.ts'
import * as integration from '../../src/main/lib/terminal/terminal-cwd-integration.ts'
import * as subscribers from '../../src/main/lib/terminal/terminal-event-subscribers.ts'
import * as batching from '../../src/main/lib/terminal/terminal-output-batcher.ts'
import * as replay from '../../src/main/lib/terminal/terminal-replay-buffer.ts'
import * as resizing from '../../src/main/lib/terminal/terminal-resize-coalescer.ts'

function titleFixture() {
  const paths = new Map([
    ['/project', '/project'], ['/project/', '/project'], ['/project-alias', '/project'],
    ['/project/other', '/project/other'], ['/different-project', '/different-project'],
    ['/home/user', '/home/user'], ['/home/alias', '/home/user'], ['/not-directory', '/not-directory'],
  ])
  let filesystemReads = 0
  const loads: string[] = []
  const pathExports = {} as { resolveTerminalCwd(path?: string | null): string }
  vm.runInNewContext(executable('../../src/main/lib/terminal/terminal-paths.ts'), {
    exports: pathExports, require: (name: string) => {
      loads.push(name)
      if (name === 'node:os') return { homedir: () => '/home/alias' }
      if (name === 'node:fs') return {
        existsSync: (path: string) => { filesystemReads++; return paths.has(path) },
        statSync: (path: string) => { filesystemReads++; return { isDirectory: () => path !== '/not-directory' } },
        realpathSync: (path: string) => {
          filesystemReads++
          const resolved = paths.get(path)
          if (!resolved) throw Error('Path disappeared')
          return resolved
        },
      }
      throw Error(`Unexpected path dependency: ${name}`)
    },
  })
  const titles = {} as typeof TitleState
  vm.runInNewContext(executable('../../src/main/lib/terminal/terminal-title-state.ts'), {
    exports: titles, console, require: (name: string) => {
      loads.push(name)
      if (name === './terminal-paths.ts') return pathExports
      throw Error(`Unexpected title dependency: ${name}`)
    },
  })
  return { titles, paths, loads, filesystemReads: () => filesystemReads }
}
const { titles } = titleFixture()
const scope = (name: string): TitleState.TerminalTitleScope & { projectPath: string } => ({
  scopeId: name, conversationId: 'conversation', terminalInstanceId: 'default', projectPath: '/project',
})
const publish = (identity: ReturnType<typeof scope>, id: string, title?: string,
  state: contracts.BrowserShellTerminalState = 'running') => titles.publishTerminalTitle({ ...identity, id, title, state })

test('reads trimmed OSC titles only, with a caller-owned Terminal fallback', () => {
  const identity = scope('title')
  assert.equal(titles.readTerminalTitle(identity), null)
  assert.equal(titles.readTerminalTitle(identity) ?? 'Terminal', 'Terminal')
  titles.claimTerminalTitle(identity, 'owner')
  publish(identity, 'owner', '  foreground app  ')
  assert.equal(titles.readTerminalTitle(identity), 'foreground app')
  publish(identity, 'owner', '  ')
  assert.equal(titles.readTerminalTitle(identity), null)
  publish(identity, 'owner', undefined, 'exited')
})

test('publishes changed keys once and removes ownership on every terminal end state', () => {
  for (const state of ['stopping', 'exited', 'failed'] as const) {
    const identity = scope(state), changes: string[] = []
    const off = titles.subscribeTerminalTitles(key => changes.push(key))
    try {
      titles.claimTerminalTitle(identity, state)
      publish(identity, state, 'first')
      publish(identity, state, ' first ')
      assert.deepEqual(changes, [titles.terminalTitleKey(identity)])
      publish(identity, state, 'stale title', state)
      assert.equal(titles.readTerminalTitle(identity), null)
      publish(identity, state, 'late state')
      publish(identity, state, undefined, state)
      assert.equal(titles.readTerminalTitle(identity), null, 'ended owners cannot implicitly reacquire')
      assert.equal(changes.length, 2)
    } finally { off() }
  }
})

test('a replaced session cannot overwrite or retire the current owner', () => {
  const identity = scope('replacement')
  titles.claimTerminalTitle(identity, 'old')
  publish(identity, 'old', 'old title')
  titles.claimTerminalTitle(identity, 'new')
  assert.equal(titles.readTerminalTitle(identity), null)
  publish(identity, 'new', 'new title')
  publish(identity, 'old', 'late old title')
  publish(identity, 'old', undefined, 'exited')
  assert.equal(titles.readTerminalTitle(identity), 'new title')
  titles.claimTerminalTitle(identity, 'new')
  assert.equal(titles.readTerminalTitle(identity), 'new title', 'same-owner claim is idempotent')
  publish(identity, 'new', undefined, 'exited')
})

test('scope, conversation, instance and exact project path cannot leak titles', () => {
  const base = scope('isolation')
  const identities = [base, { ...base, scopeId: 'other' }, { ...base, conversationId: 'other' },
    { ...base, terminalInstanceId: 'other' }, { ...base, projectPath: '/project/other' },
    { ...base, projectPath: '/different-project' }]
  identities.forEach((identity, index) => {
    titles.claimTerminalTitle(identity, String(index))
    publish(identity, String(index), `title ${index}`)
  })
  identities.forEach((identity, index) => assert.equal(titles.readTerminalTitle(identity), `title ${index}`))
  assert.equal(titles.readTerminalTitle({ ...base, projectPath: undefined }), null)
  assert.equal(titles.terminalTitleKey({ ...base, projectPath: undefined }), titles.terminalTitleKey({ ...base, projectPath: null }))
  assert.notEqual(titles.terminalTitleKey({ ...base, scopeId: 'a:b', conversationId: 'c' }),
    titles.terminalTitleKey({ ...base, scopeId: 'a', conversationId: 'b:c' }))
  identities.forEach((identity, index) => publish(identity, String(index), undefined, 'exited'))
})

test('subscriptions have independent, releasable lifetimes', () => {
  const identity = scope('listeners'), changes: string[] = []
  const listener = (key: string) => changes.push(key)
  const first = titles.subscribeTerminalTitles(listener), second = titles.subscribeTerminalTitles(listener)
  titles.claimTerminalTitle(identity, 'owner')
  publish(identity, 'owner', 'first')
  assert.equal(changes.length, 2)
  first(); first()
  publish(identity, 'owner', 'second')
  assert.equal(changes.length, 3)
  second()
  publish(identity, 'owner', undefined, 'exited')
  assert.equal(changes.length, 3)
})

function executable(path: string): string {
  return ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
}

test('title readers load without importing the PTY, terminal runtime, or other services', () => {
  const fixture = titleFixture()
  assert.equal(fixture.filesystemReads(), 0, 'imports do no filesystem work')
  assert.deepEqual(fixture.loads.sort(), ['./terminal-paths.ts', 'node:fs', 'node:os'].sort())
  assert.equal(fixture.titles.readTerminalTitle(scope('cold')), null)
  const off = fixture.titles.subscribeTerminalTitles(() => {})
  off()
})

test('home and symlink lookup paths share the exact terminal service canonical identity', () => {
  const identity = { ...scope('canonical'), projectPath: '/home/user' }, changes: string[] = []
  const off = titles.subscribeTerminalTitles(key => changes.push(key))
  try {
    titles.claimTerminalTitle(identity, 'home')
    publish(identity, 'home', 'home title')
    for (const projectPath of [undefined, null, '', '  ', '/home/alias', '/home/user']) {
      const lookup = { ...identity, projectPath }
      assert.equal(titles.readTerminalTitle(lookup), 'home title')
      assert.equal(titles.terminalTitleKey(lookup), changes[0])
    }
    const project = { ...identity, projectPath: '/project' }
    titles.claimTerminalTitle(project, 'project')
    publish(project, 'project', 'project title')
    assert.equal(titles.readTerminalTitle({ ...project, projectPath: ' /project-alias ' }), 'project title')
    assert.equal(titles.readTerminalTitle({ ...project, projectPath: '/project/' }), 'project title')
    assert.equal(titles.readTerminalTitle({ ...project, projectPath: undefined }), 'home title')
    publish(project, 'project', undefined, 'exited')
  } finally { publish(identity, 'home', undefined, 'exited'); off() }
})

test('invalid lookup paths return null, never another matching scope or home title', () => {
  const identity = { ...scope('invalid'), projectPath: '/home/user' }
  titles.claimTerminalTitle(identity, 'home')
  publish(identity, 'home', 'private home title')
  for (const projectPath of ['/missing', '/not-directory']) {
    assert.equal(titles.readTerminalTitle({ ...identity, projectPath }), null)
    assert.throws(() => titles.terminalTitleKey({ ...identity, projectPath }))
  }
  publish(identity, 'home', undefined, 'exited')
})

test('claim, publication and retirement never re-resolve a removed session directory', () => {
  const fixture = titleFixture(), api = fixture.titles, identity = scope('removed'), changes: string[] = []
  const key = api.terminalTitleKey(identity)
  fixture.paths.delete(identity.projectPath)
  const before = fixture.filesystemReads()
  const off = api.subscribeTerminalTitles(changed => changes.push(changed))
  api.claimTerminalTitle(identity, 'owner')
  api.publishTerminalTitle({ ...identity, id: 'owner', title: 'running', state: 'running' })
  api.publishTerminalTitle({ ...identity, id: 'owner', state: 'stopping' })
  api.publishTerminalTitle({ ...identity, id: 'owner', title: 'late', state: 'running' })
  assert.equal(fixture.filesystemReads(), before)
  assert.deepEqual(changes, [key, key])
  fixture.paths.set(identity.projectPath, identity.projectPath)
  assert.equal(api.readTerminalTitle(identity), null, 'restoring the path cannot revive retired ownership')
  off()
})

test('real session state events publish titles; raw output does not; stop and exit clear titles', () => {
  const require = createRequire(import.meta.url)
  let data: (text: string) => void = () => {}, exit: (event: { exitCode: number }) => void = () => {}
  const kills: string[] = []
  const pty = { pid: 123, onData: (fn: typeof data) => { data = fn; return { dispose() {} } },
    onExit: (fn: typeof exit) => { exit = fn; return { dispose() {} } },
    write() {}, resize() {}, kill: (signal: string) => { kills.push(signal) } }
  const modules: Record<string, unknown> = {
    'node-pty': { spawn: () => pty }, '@shared/terminal/contracts': contracts,
    '@main/features/project-settings/project-settings-service': {
      getProjectSettingsSnapshot: () => ({ effective: { git: { baseRef: 'main' } } }),
      getProjectSettingsEnvironment: () => ({}),
    },
    '@main/features/worktrees/worktree-service': { resolveSourceProjectPathForWorkspace: (path: string) => path },
    './terminal-cwd-integration.ts': integration, './terminal-event-subscribers.ts': subscribers,
    './terminal-output-batcher.ts': batching, './terminal-replay-buffer.ts': replay,
    './terminal-resize-coalescer.ts': resizing, './terminal-title-state.ts': titles,
  }
  const exports = {} as { BrowserShellTerminalSession: new (request: TitleState.TerminalTitleScope, path: string) => {
    start(): unknown; stop(): unknown; getReplayData(): string
  } }
  vm.runInNewContext(executable('../../src/main/lib/terminal/terminal-session.ts'), {
    exports, process, console, require: (name: string) => {
      if (name in modules) return modules[name]
      if (name.startsWith('node:')) return require(name)
      throw Error(`Unexpected terminal dependency: ${name}`)
    },
  })
  const identity = scope('session'), changes: string[] = []
  const off = titles.subscribeTerminalTitles(key => changes.push(key))
  const session = new exports.BrowserShellTerminalSession(identity, identity.projectPath)
  try {
    session.start()
    data('\x1b]777;radius-cwd-ready\x07')
    data('\x1b]0;ignored shell prompt title\x07')
    assert.equal(titles.readTerminalTitle(identity), null)
    data('\x1b]777;radius-command:start;tool\x07')
    data('\x1b]0;  Live tool  \x07')
    assert.equal(titles.readTerminalTitle(identity), 'Live tool')
    assert.equal(changes.length, 1)
    data('ordinary output\n')
    session.getReplayData()
    assert.equal(changes.length, 1)
    data('\x1b]777;radius-command:end\x07')
    assert.equal(titles.readTerminalTitle(identity), null)
    data('\x1b]777;radius-command:start;tool\x07\x1b]2;Again\x07')
    assert.equal(titles.readTerminalTitle(identity), 'Again')
    session.stop()
    assert.equal(titles.readTerminalTitle(identity), null, 'clear before waiting for process exit')
    assert.deepEqual(kills, [process.platform === 'win32' ? undefined : 'SIGHUP'])
    const count = changes.length
    exit({ exitCode: 0 })
    assert.equal(changes.length, count, 'late exit cannot republish the stopped title')
  } finally { session.stop(); exit({ exitCode: 0 }); off() }
})
