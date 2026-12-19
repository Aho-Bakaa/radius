import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile, unlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { URL } from 'node:url'
import process from 'node:process'
import { setTimeout, clearTimeout } from 'node:timers'
import { setTimeout as pause } from 'node:timers/promises'
import test from 'node:test'
import WebSocket from 'ws'
import { withPausedRenderer } from './fixtures/with-paused-renderer.cjs'
import { exerciseHeadlessResilience } from './fixtures/headless-resilience.mjs'
import { exerciseHeadlessContentRecovery } from './fixtures/headless-content-recovery.mjs'
import { exerciseHeadlessComposerSpace } from './fixtures/headless-composer-space.mjs'
import { exerciseTerminalShortcut } from './fixtures/headless-terminal-shortcut.mjs'
import { exerciseChatHandoff } from './fixtures/headless-chat-handoff.mjs'
import { observeHeadlessQuit, settleHeadlessQuit } from './fixtures/headless-quit-trace.mjs'

class Inspector {
  constructor(url) {
    this.pending = new Map(); this.scripts = new Set(); this.id = 0; this.ws = new WebSocket(url)
    this.ready = new Promise((done, fail) => { this.ws.once('open', done); this.ws.once('error', fail) })
    this.ws.on('message', data => {
      const message = JSON.parse(String(data)), pending = this.pending.get(message.id)
      if (message.method === 'Debugger.scriptParsed') this.scripts.add(message.params.url)
      if (!pending) return
      this.pending.delete(message.id); clearTimeout(pending.timer)
      if (message.error) pending.fail(Error(message.error.message)); else pending.done(message.result)
    })
    this.ws.on('close', () => {
      for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.fail(Error('Inspector closed')) }
      this.pending.clear()
    })
  }
  async command(method, params = {}, timeoutMs = 10000) {
    await this.ready
    const id = ++this.id
    return await new Promise((done, fail) => {
      const timer = setTimeout(() => { this.pending.delete(id); fail(Error('Inspector evaluation timeout')) }, timeoutMs)
      this.pending.set(id, { done, fail, timer })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async evaluate(expression, timeoutMs) {
    const result = await this.command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeoutMs)
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
    return result.result?.value
  }
  async scriptURLs() {
    await this.command('Debugger.enable')
    await this.command('Debugger.disable')
    return [...this.scripts]
  }
  close() { this.ws.close() }
}

async function listen(server) {
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  return server.address().port
}

const startupBenchmark = process.env.RADIUS_HEADLESS_STARTUP_BENCHMARK === '1'
const warmOnly = process.env.RADIUS_HEADLESS_WARM_ONLY === '1'
const desktopOnly = process.env.RADIUS_HEADLESS_DESKTOP_ONLY === '1'
const desktopCheckpoint = desktopOnly && process.env.RADIUS_HEADLESS_DESKTOP_CHECKPOINT
const resilienceOnly = process.env.RADIUS_HEADLESS_RESILIENCE_ONLY === '1' || desktopOnly
const recoveryOnly = process.env.RADIUS_HEADLESS_RECOVERY_ONLY === '1'
const composerSpaceOnly = process.env.RADIUS_HEADLESS_COMPOSER_SPACE_ONLY === '1'
const terminalShortcutOnly = process.env.RADIUS_HEADLESS_TERMINAL_SHORTCUT_ONLY === '1'
const chatHandoffOnly = process.env.RADIUS_HEADLESS_CHAT_HANDOFF_ONLY === '1'
test(chatHandoffOnly ? 'built Radius preserves input ownership across held chat hydration'
  : terminalShortcutOnly ? 'built Radius hands Cmd+J input to the exact new terminal in a nested split'
  : composerSpaceOnly ? 'built Radius preserves immediate composer input, saved history favicons and split Space creation'
  : desktopOnly ? 'built Radius preserves live split surfaces through native fullscreen and minimize/restore'
  : recoveryOnly ? 'built Radius recovers a crashed guest and offline content without losing another tab'
  : resilienceOnly ? 'built Radius preserves live surface state through repeated mutations and retires its resources'
  : warmOnly ? 'built Radius prepares, promotes and retires native warm surfaces with the complete host document blocked'
  : startupBenchmark ? 'diagnostic headless startup sample (not full product acceptance)' : 'built Radius restores, accepts native input and durably saves on quit with its complete host document blocked', {
  skip: !process.env.RADIUS_ELECTRON_EXEC_PATH || !process.env.CODEX_VIRTUAL_DISPLAY_ID,
  timeout: desktopCheckpoint ? 300000 : 90000,
}, async t => {
  const root = process.env.RADIUS_HEADLESS_APP_ROOT
    ? resolve(process.env.RADIUS_HEADLESS_APP_ROOT) : resolve(import.meta.dirname, '../..')
  const require = createRequire(import.meta.url)
  const { build } = createRequire(require.resolve('vite/package.json'))('esbuild')
  const dir = await mkdtemp(join(tmpdir(), 'radius-headless-product-'))
  t.diagnostic(`Evidence: ${dir}`)
  const profile = join(dir, 'profile'), home = join(dir, 'home')
  await mkdir(join(profile, 'Partitions/profile-default'), { recursive: true })
  await mkdir(join(profile, 'agent-runtimes'), { recursive: true }); await mkdir(home)
  // Browser-only acceptance uses an isolated profile whose optional AI runtimes
  // are explicitly evicted. No actual account or user configuration is read.
  await writeFile(join(profile, 'agent-runtimes/.radius-provisioning.json'), JSON.stringify({ schemaVersion: 1,
    agents: { codex: { retention: 'evicted' }, 'claude-code': { retention: 'evicted' } } }))
  await writeFile(join(profile, 'native-nux-startup-state.json'), JSON.stringify({ version: 1,
    startedAtMs: Date.now() - 2000, completedAtMs: Date.now() - 1000 }))
  await writeFile(join(home, 'config.toml'), 'version = 1\n[appearance]\ntheme = "light"\n')
  const expiresAt = Date.now() + 3600000
  await writeFile(join(profile, 'workos-auth-session.json'), JSON.stringify({ session: {
    accessToken: [Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url'),
      Buffer.from(JSON.stringify({ exp: expiresAt / 1000, sid: 'headless-test' })).toString('base64url'), 'test'].join('.'),
    refreshToken: 'isolated-test', expiresAt, sessionId: 'headless-test',
    user: { id: 'headless-test', email: 'headless@radius.local', emailVerified: true, firstName: 'Headless', lastName: 'Test' },
  }, pkce: null }))
  assert(process.env.RADIUS_NODE_HEADERS, 'RADIUS_NODE_HEADERS is required')
  execFileSync('/usr/bin/clang++', ['-std=c++17', '-shared', '-fPIC', '-undefined', 'dynamic_lookup', '-fobjc-arc',
    '-framework', 'AppKit', '-I', process.env.RADIUS_NODE_HEADERS,
    join(import.meta.dirname, 'fixtures/headless-appkit-probe.mm'), '-o', join(dir, 'input.node')])
  execFileSync('/usr/bin/swiftc', ['-O', '-parse-as-library',
    join(import.meta.dirname, 'fixtures/split-frame-capture.swift'), '-o', join(dir, 'capture')])
  const held = [], pageRequests = [], sockets = new Set()
  const restoreDelayMs = Number(process.env.RADIUS_HEADLESS_QUIT_RESTORE_DELAY_MS ?? 0)
  assert(Number.isSafeInteger(restoreDelayMs) && restoreDelayMs >= 0 && restoreDelayMs <= 2000)
  const quitDelayMs = Number(process.env.RADIUS_HEADLESS_QUIT_DELAY_MS ?? 0)
  assert(Number.isSafeInteger(quitDelayMs) && quitDelayMs >= 0 && quitDelayMs <= 2000)
  const server = createServer((request, response) => {
    const requestUrl = new URL(request.url, 'http://localhost')
    if (requestUrl.pathname === '/' && requestUrl.searchParams.get('headless-ready') === '1') {
      response.setHeader('content-type', 'text/html')
      void readFile(join(root, 'out/renderer/index.html')).then(bytes => response.end(bytes), () => { response.statusCode = 500; response.end() })
    } else if (requestUrl.pathname.startsWith('/assets/')) {
      const asset = resolve(root, 'out/renderer', '.' + requestUrl.pathname)
      if (!asset.startsWith(join(root, 'out/renderer/assets') + '/')) { response.statusCode = 400; response.end(); return }
      response.setHeader('content-type', asset.endsWith('.css') ? 'text/css' : 'text/javascript')
      void readFile(asset).then(bytes => response.end(bytes), () => { response.statusCode = 404; response.end() })
    } else if (requestUrl.pathname === '/history-icon.png') {
      response.setHeader('content-type', 'image/png')
      response.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAL0lEQVR4nO3OIQEAAAgDMEIQjLD0gxg3E/Or3rmkEhAQEBAQEBAQEBAQEBAQSAceCQtceZozgtQAAAAASUVORK5CYII=', 'base64'))
    } else if (request.url.startsWith('/page/')) {
      pageRequests.push(request.url)
      response.setHeader('content-type', 'text/html')
      const body = `<title>Headless ${request.url}</title>${composerSpaceOnly ? '<link rel="icon" href="/history-icon.png">' : ''}<body style="background:rgb(30,190,110)">
        <input id="probe" autofocus><a href="/page/navigated" id="next">Next</a>
        <a href="/page/popup" id="popup" target="_blank" onclick="window.popupTrusted=event.isTrusted">Popup</a>
        <button id="feature-popup" onclick="window.popupTrusted=event.isTrusted;window.open('/page/feature-popup','_blank','popup,width=420,height=560')">Compact popup</button></body>`
      if (resilienceOnly && requestUrl.pathname === '/page/two' && restoreDelayMs) {
        const timer = setTimeout(() => response.end(body), restoreDelayMs)
        response.once('close', () => clearTimeout(timer))
      } else response.end(body)
    } else held.push(request.url) // No headers, no host HTML, no preload or React bootstrap.
  })
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)) })
  const origin = `http://127.0.0.1:${await listen(server)}`
  const actionWorkspace = join(dir, 'action-workspace')
  await mkdir(actionWorkspace)
  const genericWorkspace = join(dir, 'generic-creation-workspace')
  await mkdir(genericWorkspace)
  const worktreeSource = join(dir, 'native-worktree-source')
  await mkdir(worktreeSource)
  execFileSync('git', ['init', '-b', 'main', worktreeSource])
  execFileSync('git', ['-C', worktreeSource, '-c', 'user.name=Headless Test',
    '-c', 'user.email=headless@radius.local', 'commit', '--allow-empty', '-m', 'Isolated worktree acceptance'])
  await writeFile(join(actionWorkspace, 'main.ts'), 'export const nativeActions = true\n')
  await writeFile(join(home, 'config.toml'), `version = 1
[appearance]
theme = "light"
[[actions.custom]]
id = "custom.headless-acceptance"
label = "Headless acceptance"
command = "browser.open-url"
[actions.custom.args]
url = "${origin}/page/actions"
target = "new-tab"
`)
  t.after(async () => {
    for (const socket of sockets) socket.destroy()
    if (server.listening) await new Promise(done => server.close(done))
  })
  const sessionPath = join(profile, 'Partitions/profile-default/BrowserTabSession.json')
  const lazyHistory = { activeIndex: 1, entries: [
    { url: origin + '/page/lazy-back', title: 'Lazy back' },
    { url: origin + '/page/lazy', title: 'Lazy current' },
  ] }
  const emptyGroupMetadata = { opaque: { keep: ['empty', 42] }, radius: { group: {
    id: 'project-chat:/isolated/project', name: 'Empty project', kind: 'project-chat',
    projectId: 'project:' + encodeURIComponent('/isolated/project'), workspaceKind: 'project', savedGroupId: 'saved-empty-project', createdAt: 123,
  } } }
  await writeFile(sessionPath, JSON.stringify({ version: 3,
    windows: [{ id: 'headless-window', updatedAt: Date.now(), groups: [{ id: 'project-chat:/isolated/project',
      name: 'Empty project', collapsed: false, createdAt: 123, tabIds: [], preserveWhenEmpty: true,
      savedGroupId: 'saved-empty-project', metadata: emptyGroupMetadata }], activeTabId: 'one', tabs: [
      { id: 'lazy', url: origin + '/page/lazy', restoreDisposition: 'on-demand', navigationHistory: lazyHistory,
        metadata: { opaque: { keep: ['lazy', 7] } } },
      { id: 'one', url: origin + '/page/one', restoreDisposition: 'immediate', metadata: { opaque: 'first' } },
      { id: 'two', url: origin + '/page/two', restoreDisposition: 'on-demand', metadata: { opaque: 'second' },
        navigationHistory: { activeIndex: 1, entries: [
          { url: origin + '/page/two-back', title: 'Two back' },
          { url: origin + '/page/two', title: 'Two current' },
          { url: origin + '/page/two-forward', title: 'Two forward' },
        ] } },
    ] }], lastActiveWindowId: 'headless-window' }))
  const reservation = createServer(), inspectorPort = await listen(reservation)
  await new Promise(done => reservation.close(done))
  const env = { ...process.env, RADIUS_HOME: home, HOME: home, RADIUS_CLOUD_AGENTS_ENABLED: '0',
    RADIUS_NATIVE_SIDEBAR_PREFERENCE_SUITE: 'radius.headless.sidebar.' + dir.split('/').at(-1),
    PI_CODING_AGENT_DIR: join(home, 'pi-agent'), CODEX_HOME: join(home, 'codex'), CLAUDE_CONFIG_DIR: join(home, 'claude'),
    BROWSER_SHELL_USER_DATA_DIR: profile,
    BROWSER_SHELL_SKIP_STARTUP_NUX: '1', BROWSER_SHELL_SUPPRESS_WINDOW_ACTIVATION: '1',
    BROWSER_SHELL_KEEP_WINDOWS_HIDDEN: '0', BSHELL_TEST_BRIDGE: '1', RADIUS_AUTH_BYPASS: '1',
    ELECTRON_RENDERER_URL: origin }
  if (warmOnly) {
    env.RADIUS_ENABLE_WARM_NEWTAB_SURFACE = '1'
    delete env.RADIUS_DISABLE_WARM_NEWTAB_SURFACE
  }
  if (resilienceOnly) {
    env.RADIUS_DISABLE_WARM_NEWTAB_SURFACE = '1'
    // Correctness fixtures fence input on the observed AppKit projection, not
    // merely on native model commit or an exiting view's accessibility ID.
    env.RADIUS_NATIVE_PERFORMANCE_TRACE = '1'
    delete env.RADIUS_ENABLE_WARM_NEWTAB_SURFACE
  }
  // Exercise Radius's production pre-ready declaration, not a partial legacy
  // override that can disagree with child-process custom-scheme registration.
  delete env.ELECTRON_EARLY_REGISTER_SCHEMES
  delete env.ELECTRON_RUN_AS_NODE; delete env.ELECTRON_OVERRIDE_DIST_PATH
  const executable = env.RADIUS_ELECTRON_EXEC_PATH
  await mkdir(join(dir, 'display-probe-profile'))
  const geometry = execFileSync(executable,
    [join(import.meta.dirname, 'fixtures/text-suggestion-anchor-radius.cjs'), '--text-anchor-display-probe', '--use-mock-keychain'],
    { env: { ...env, RADIUS_TEXT_ANCHOR_RUN_DIR: dir }, encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' })
  const { textAnchorDisplay: display, primary } = JSON.parse(geometry.split('\n').find(line => line.startsWith('{"textAnchorDisplay":')))
  const point = Object.fromEntries(['X', 'Y', 'WIDTH', 'HEIGHT'].map(key => [key.toLowerCase(), Number(env[`CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_${key}`])]))
  assert(process.env.RADIUS_DISPLAY_RUNNER, 'RADIUS_DISPLAY_RUNNER is required for independent current geometry')
  assert.equal(display.id, Number(env.CODEX_VIRTUAL_DISPLAY_ID))
  const observed = JSON.parse(execFileSync(process.env.RADIUS_DISPLAY_RUNNER,
    ['--inspect-display', String(display.id)], { encoding: 'utf8' }))
  // The desktop topology may change during earlier tests. Compare independent
  // fresh observations of the exact lease, never stale launch-time coordinates.
  assert.deepEqual(display.bounds, observed.bounds)
  env.BROWSER_SHELL_INITIAL_WINDOW_BOUNDS = [display.bounds.x + 40, display.bounds.y + 40, 1100, 760].join(',')
  await writeFile(join(dir, 'display.json'), JSON.stringify({ display, observed, leasePointAtLaunch: point, primary }, null, 2))
  const startedEpochMilliseconds = Date.now()
  let child = spawn(executable, [`--inspect=127.0.0.1:${inspectorPort}`, root, '--use-mock-keychain', '--disable-background-networking'],
    { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let mainLoaded = false, bootOutput = ''
  const observeBoot = chunk => {
    bootOutput = (bootOutput + chunk).slice(-8192)
    if (bootOutput.includes('"event":"main:module-loaded"')) mainLoaded = true
  }
  child.stdout.on('data', observeBoot); child.stderr.on('data', observeBoot)
  const log = createWriteStream(join(dir, 'electron.log'))
  child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false })
  let exited = new Promise((done, fail) => { child.once('exit', (code, signal) => done({ code, signal })); child.once('error', fail) })
  let inspector
  const report = { passed: false, hostHeld: false, executable, globalInput: false,
    mainSha256: createHash('sha256').update(await readFile(join(root, 'out/main/main.js'))).digest('hex') }
  async function until(check, label) {
    const end = Date.now() + 20000
    let lastError
    while (Date.now() < end) {
      assert(child.exitCode === null && child.signalCode === null, `Radius exited before ${label}`)
      try { const value = await check(); if (value) return value } catch (error) { lastError = error }
      await pause(50)
    }
    throw Error(`Timed out: ${label}; ${lastError?.message || ''}`)
  }
  async function exerciseMainSelection(label, closeSuccessor = true) {
    return inspector.evaluate(`(async () => {
      const e=process.mainModule.require('electron');
      const w=globalThis.__headlessRestart??globalThis.__headlessProduct.w;
      const p=e.BrowserWindow.getAllWindows().find(window=>window.isVisible());
      const probe=process.mainModule.require(${JSON.stringify(join(dir, 'input.node'))});
      const wait=async(check)=>{for(let i=0;i<300;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw Error('Main selection timeout');};
      const before=w.getBrowserTabModelSnapshot(),origin=${JSON.stringify(origin)};
      // This fixture's registry seeds profile-default. Creation must use its
      // content partition, not the unrelated host/default Electron session.
      const options={partition:'persist:profile-default',active:true,highlighted:true};
      const a=w.createBrowserTab({...options,url:origin+'/page/selection-a'});
      if(!a)throw Error('Selection fixture first tab failed');
      const b=w.createPlacedBrowserTab({...options,url:origin+'/page/selection-b',
        placement:{splitTabId:a.id,direction:'right'},expectedRevision:w.getBrowserTabModelSnapshot().revision});
      const c=w.createBrowserTab({...options,url:origin+'/page/selection-c'});
      if(!b||!c)throw Error('Selection fixture split/last tab failed');
      const ids=[a.id,b.id,c.id];
      if(ids.some(id=>!Number.isInteger(id)))throw Error('Selection fixture creation failed');
      const leaves=node=>node.kind==='leaf'?[node]:node.children.flatMap(leaves);
      const model=w.getBrowserTabModelSnapshot();
      const slotIndex=model.layout.slots.findIndex(slot=>leaves(slot.root).some(leaf=>leaf.tabId===b.id));
      if(slotIndex<0||slotIndex>7)throw Error('Selection fixture slot is outside numbered commands');
      const cell=leaves(model.layout.slots[slotIndex].root).find(leaf=>leaf.tabId===b.id);
      const run=id=>{
        const accepted=e.ipcMain._invokeHandlers.get('browser-shell:shortcut:run')({sender:w.webContents},{id,source:'menu'});
        if(!accepted)throw Error('Main shortcut was not accepted: '+id);
      };
      const menuItems=menu=>menu.items.flatMap(item=>[item,...(item.submenu?menuItems(item.submenu):[])]);
      const menu=label=>{
        const item=menuItems(e.Menu.getApplicationMenu()).find(item=>item.label===label);
        if(!item?.enabled)throw Error('Missing native selection menu: '+label);
        item.click(item,w,{});
      };
      try {
        await wait(()=>ids.every(id=>w.getBrowserTab(id)?.webContents&&!w.getBrowserTab(id).loading));
        // Remember a real editor in the survivor before the close; arbitrary
        // web pages need not autofocus an input when their view is reattached.
        await w.getBrowserTab(a.id).webContents.executeJavaScript('document.getElementById("probe").focus()');
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+b.id)).present);
        probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.tab.'+b.id);
        await wait(()=>w.getBrowserTabModelSnapshot().activeTabId===b.id);
        menu('Next Tab');await wait(()=>w.getBrowserTabModelSnapshot().activeTabId===c.id);
        await wait(async()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','')).canType
          &&await w.getBrowserTab(c.id).webContents.executeJavaScript('document.hasFocus()&&document.activeElement?.id==="probe"'));
        probe.run(p.getNativeWindowHandle(),'type','main selection input');
        await wait(()=>w.getBrowserTab(c.id).webContents.executeJavaScript('document.querySelector("#probe").value==="main selection input"'));
        menu('Previous Tab');await wait(()=>w.getBrowserTabModelSnapshot().activeTabId===b.id);
        if(w.getBrowserTabModelSnapshot().layout.focusedCellId!==cell.id)throw Error('Native traversal forgot the split pane');
        run('tabs.select-9');await wait(()=>w.getBrowserTabModelSnapshot().activeTabId===c.id);
        run('tabs.select-'+(slotIndex+1));await wait(()=>w.getBrowserTabModelSnapshot().activeTabId===b.id);
        if(w.getBrowserTabModelSnapshot().layout.focusedCellId!==cell.id)throw Error('Numbered traversal forgot the split pane');
        if(${JSON.stringify(closeSuccessor)}) {
        await wait(async()=>await w.getBrowserTab(b.id).webContents.executeJavaScript('document.hasFocus()'));
        // Exercise real AppKit close and input, including native two-to-one
        // viewport rebinding. Do not repair page focus after the close.
        probe.run(p.getNativeWindowHandle(),'menu-close-tab','radius.native-shell.tab.'+b.id);
        await wait(()=>!w.getBrowserTab(b.id));
        if(w.getBrowserTabModelSnapshot().activeTabId!==a.id)throw Error('Close lost native split successor');
        const survivor=w.getBrowserTab(a.id).webContents;
        await wait(async()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','')).canType
          &&await survivor.executeJavaScript('document.hasFocus()&&document.activeElement?.id==="probe"'));
        probe.run(p.getNativeWindowHandle(),'type','close successor input');
        await wait(()=>survivor.executeJavaScript('document.querySelector("#probe").value==="close successor input"'));
        }
        if(w.webContents.getURL()!==''||!w.webContents.isLoadingMainFrame())throw Error('Selection depended on the host');
        return {label:${JSON.stringify(label)},nativeMenu:true,numbered:true,paneMemory:true,typedInput:true,closeSuccessorInput:${JSON.stringify(closeSuccessor)},hostBlocked:true};
      } finally {
        w.selectBrowserTab({kind:'tab',tabId:before.activeTabId});
        const remaining=ids.filter(id=>w.getBrowserTab(id));
        if(remaining.length)await w.requestCloseBrowserTabsSession(remaining,{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
        await wait(()=>JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(before.ids));
      }
    })()`)
  }
  async function exerciseMainTabMoves(label) {
    return inspector.evaluate(`(async () => {
      const e=process.mainModule.require('electron'),w=globalThis.__headlessRestart??globalThis.__headlessProduct.w;
      const p=e.BrowserWindow.getAllWindows().find(window=>window.isVisible());
      const probe=process.mainModule.require(${JSON.stringify(join(dir, 'input.node'))});
      const wait=async(check)=>{for(let i=0;i<250;i++){const v=await check();if(v)return v;await new Promise(r=>setTimeout(r,20));}throw Error('Native sidebar move timeout');};
      const before=w.getBrowserTabModelSnapshot();
      const ids=[0,1,2].map(i=>w.createBrowserTab({url:${JSON.stringify(origin + '/page/native-move-')}+i,active:false,partition:'persist:profile-default'}).id);
      const [a,b,c]=ids,stages=[];
      let floating=false;
      const inspect=control=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',control));
      const progress=globalThis.__headlessMoveProgress={label:${JSON.stringify(label)},ids,phase:'ready'};
      const previousTrace=process.env.RADIUS_NATIVE_SHELL_TRACE;process.env.RADIUS_NATIVE_SHELL_TRACE='1';
      const settled=async order=>{
        let last;
        await wait(()=>{
          const rows=order.map(id=>inspect('radius.native-shell.tab.'+id));
          if(rows.some(row=>!row.present))return false;
          const frames=rows.map(row=>row.frameInWindow),key=JSON.stringify(frames),stable=key===last;last=key;
          return stable&&frames.every((frame,index)=>index===0||frame.y<frames[index-1].y);
        });
      };
      try {
        await wait(()=>ids.every(id=>!w.getBrowserTab(id).loading&&JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+id)).present));
        await settled(ids);
        w.selectBrowserTab({kind:'tab',tabId:a});
        for(const mode of ['docked','floating']){
          if(mode==='floating'){
            probe.run(p.getNativeWindowHandle(),'press','radius.toolbar.toggle-sidebar');floating=true;
            await wait(()=>inspect('radius.native-shell.sidebar-reveal-edge').present);
            probe.run(p.getNativeWindowHandle(),'hover','radius.native-shell.sidebar-reveal-edge');
            await wait(()=>ids.every(id=>{const row=inspect('radius.native-shell.tab.'+id);return row.present&&row.frameInWindow.x>=0&&row.visibleWidth>=row.frameInWindow.width-0.5;}));
          }
        for(const [operation,target,expected] of [['drag-to-after',c,[b,c,a]],['drag-to-before',b,[a,b,c]]]){
          progress.mode=mode;
          progress.phase=operation;progress.expected=expected;progress.before=w.getBrowserTabModelSnapshot();
          progress.begin=JSON.parse(probe.run(p.getNativeWindowHandle(),'drag-begin','radius.native-shell.tab.'+a));
          await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'drag-preview','')).visible);
          // An unrelated property publication must not invalidate the captured
          // placement. Force it during the held gesture, not before input.
          const propertyFence=w.getBrowserTabModelSnapshot();
          w.setBrowserTabMuted(c,!w.getBrowserTab(c).muted);
          await wait(()=>w.getBrowserTabModelSnapshot().revision>propertyFence.revision);
          if(w.getBrowserTabModelSnapshot().layoutRevision!==propertyFence.layoutRevision)throw Error('Property injection changed native layout');
          progress.concurrentPropertyRevision=w.getBrowserTabModelSnapshot().revision;
          progress.target=JSON.parse(probe.run(p.getNativeWindowHandle(),operation,'radius.native-shell.tab.'+target));
          progress.drop=JSON.parse(probe.run(p.getNativeWindowHandle(),'drag-drop',''));
          await wait(()=>{progress.after=w.getBrowserTabModelSnapshot();return JSON.stringify(progress.after.ids.filter(id=>ids.includes(id)))===JSON.stringify(expected);});
          const native=w.getBrowserTabModelSnapshot();
          if(native.activeTabId!==a||native.states.filter(tab=>ids.includes(tab.id)).some(tab=>tab.pinned||tab.groupId>0))throw Error('Native drag changed selection or membership');
          stages.push({mode,order:native.ids.filter(id=>ids.includes(id)),revision:native.revision,layoutRevision:native.layoutRevision});
          await wait(()=>!JSON.parse(probe.run(p.getNativeWindowHandle(),'drag-preview','')).visible);
          // The transient drawer follows pointer tracking after release. Its
          // process-local test pointer is not the physical mouse; do not wait
          // for a docked-row rest state after that transient gesture.
          if(mode==='docked')await settled(expected);
        }
        }
        if(w.webContents.getURL()!==''||!w.webContents.isLoadingMainFrame())throw Error('Sidebar drag depended on the host document');
        return {label:${JSON.stringify(label)},stages,hostBlocked:true,nativeInput:true};
      }finally{
        if(floating)probe.run(p.getNativeWindowHandle(),'press','radius.toolbar.toggle-sidebar');
        if(previousTrace===undefined)delete process.env.RADIUS_NATIVE_SHELL_TRACE;else process.env.RADIUS_NATIVE_SHELL_TRACE=previousTrace;
        w.selectBrowserTab({kind:'tab',tabId:before.activeTabId});
        await w.requestCloseBrowserTabsSession(ids,{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
        await wait(()=>JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(before.ids));
      }
    })()`)
  }
  async function exerciseMainGroupMoves(label) {
    return inspector.evaluate(`(async () => {
      const e=process.mainModule.require('electron'),w=globalThis.__headlessRestart??globalThis.__headlessProduct.w;
      const p=e.BrowserWindow.getAllWindows().find(window=>window.isVisible());
      const probe=process.mainModule.require(${JSON.stringify(join(dir, 'input.node'))});
      const before=w.getBrowserTabModelSnapshot(),stages=[];
      const progress=globalThis.__headlessGroupMoveProgress={label:${JSON.stringify(label)},phase:'creating'};
      const wait=async(check)=>{for(let i=0;i<250;i++){const v=await check();if(v)return v;await new Promise(r=>setTimeout(r,20));}throw Error('Native group move timeout: '+JSON.stringify(progress));};
      const ids=[0,1,2].map(i=>w.createBrowserTab({url:${JSON.stringify(origin + '/page/native-group-move-')}+i,active:false,partition:'persist:profile-default'}).id);
      const [a,b,c]=ids,group=w.groupBrowserTabs([a,b]),groupId='native-'+group.id;
      const empty=before.groups.find(group=>group.metadataJson?.includes('saved-empty-project'));
      const emptyId=JSON.parse(empty.metadataJson).radius.group.id;
      const previousTrace=process.env.RADIUS_NATIVE_SHELL_TRACE;process.env.RADIUS_NATIVE_SHELL_TRACE='1';
      const settled=async(header,target,above)=>{
        let last;
        await wait(()=>{
          const h=JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.group.'+header));
          const t=JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+target));
          if(!h.present||!t.present)return false;
          const key=JSON.stringify([h.frameInWindow,t.frameInWindow]),stable=key===last;last=key;
          return stable&&(above?h.frameInWindow.y>t.frameInWindow.y:h.frameInWindow.y<t.frameInWindow.y);
        });
      };
      try {
        await wait(()=>ids.every(id=>!w.getBrowserTab(id).loading)&&JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.group.'+groupId)).present);
        await settled(groupId,c,true);
        for(const [operation,expected] of [['drag-to-after',[c,a,b]],['drag-to-before',[a,b,c]]]){
          progress.phase=operation;progress.expected=expected;
          progress.plan=JSON.parse(probe.run(p.getNativeWindowHandle(),operation==='drag-to-after'?'drag-plan-after':'drag-plan-before','radius.native-shell.tab.'+c));
          progress.begin=JSON.parse(probe.run(p.getNativeWindowHandle(),'drag-begin','radius.native-shell.group.'+groupId));
          progress.target=JSON.parse(probe.run(p.getNativeWindowHandle(),'drag-to-planned','radius.native-shell.tab.'+c));
          progress.drop=JSON.parse(probe.run(p.getNativeWindowHandle(),'drag-drop',''));
          await wait(()=>{progress.after=w.getBrowserTabModelSnapshot();return JSON.stringify(progress.after.ids.filter(id=>ids.includes(id)))===JSON.stringify(expected);});
          const native=w.getBrowserTabModelSnapshot();
          if(native.states.filter(tab=>[a,b].includes(tab.id)).some(tab=>tab.pinned||tab.groupId!==group.id))throw Error('Group drag changed native membership');
          await settled(groupId,c,operation==='drag-to-before');
          stages.push({operation,order:native.ids.filter(id=>ids.includes(id)),revision:native.revision});
        }
        for(const [operation,target,index] of [['drag-to-after',c,before.ids.length+ids.length],['drag-to-before',before.ids[0],0]]){
          progress.phase='empty-'+operation;
          await settled(emptyId,target,operation==='drag-to-after');
          progress.plan=JSON.parse(probe.run(p.getNativeWindowHandle(),operation==='drag-to-after'?'drag-plan-after':'drag-plan-before','radius.native-shell.tab.'+target));
          progress.begin=JSON.parse(probe.run(p.getNativeWindowHandle(),'drag-begin','radius.native-shell.group.'+emptyId));
          progress.target=JSON.parse(probe.run(p.getNativeWindowHandle(),'drag-to-planned','radius.native-shell.tab.'+target));
          progress.drop=JSON.parse(probe.run(p.getNativeWindowHandle(),'drag-drop',''));
          await wait(()=>{progress.after=w.getBrowserTabModelSnapshot();return progress.after.groups.find(group=>group.id===empty.id)?.index===index;});
          await settled(emptyId,target,operation==='drag-to-before');
          stages.push({operation:progress.phase,index,revision:progress.after.revision});
        }
        if(w.webContents.getURL()!==''||!w.webContents.isLoadingMainFrame())throw Error('Group drag depended on host JavaScript');
        return {label:${JSON.stringify(label)},stages,hostBlocked:true,nativeInput:true};
      }finally{
        if(previousTrace===undefined)delete process.env.RADIUS_NATIVE_SHELL_TRACE;else process.env.RADIUS_NATIVE_SHELL_TRACE=previousTrace;
        w.selectBrowserTab({kind:'tab',tabId:before.activeTabId});
        await w.requestCloseBrowserTabsSession(ids,{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
        await wait(()=>JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(before.ids));
      }
    })()`)
  }
  async function exerciseGroupCollapse(label, populated = false) {
    return inspector.evaluate(`(async () => {
      const e=process.mainModule.require('electron');
      const w=globalThis.__headlessRestart??globalThis.__headlessProduct.w;
      const p=e.BrowserWindow.getAllWindows().find(window=>window.isVisible());
      const probe=process.mainModule.require(${JSON.stringify(join(dir, 'input.node'))});
      const wait=async(check)=>{for(let i=0;i<300;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw Error('Group collapse timeout');};
      const original=w.getBrowserTabModelSnapshot();
      let group=original.groups.find(group=>group.metadataJson?.includes('saved-empty-project'));
      if(!group)throw Error('Missing restored empty group');
      let groupId=JSON.parse(group.metadataJson).radius.group.id;
      const populated=${JSON.stringify(populated)};
      const memberIds=original.states.filter(tab=>tab.materialized).map(tab=>tab.id);
      if(populated){
        if(original.states.some(tab=>tab.groupId>0))throw Error('Expected ungrouped fixture tabs');
        if(memberIds.length!==2||!memberIds.includes(original.activeTabId))throw Error('Expected two already-materialized fixture tabs');
        // Grouping lazy tabs into a restored empty group is a separate native
        // migration lane. Exercise collapse without materializing the lazy tab.
        group=w.groupBrowserTabs(memberIds);
        if(!group)throw Error('Native group fixture creation failed');
        groupId='native-'+group.id;
      }
      const control='radius.native-shell.group.'+groupId+'.toggle';
      if(!populated){
        if(group.index!==0)throw Error('Restored empty-group fixture lost its native boundary');
        await wait(()=>{
          const header=JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',control));
          const first=JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+original.ids[0]));
          return header.present&&first.present&&header.frameInWindow.y>first.frameInWindow.y;
        });
      }
      const guest=w.getBrowserTab(original.activeTabId).webContents;
      await wait(()=>!guest.isLoading());
      await guest.executeJavaScript('document.getElementById("probe").value="";document.getElementById("probe").focus()');
      if(!w.focusBrowserTabViewport(original.activeTabId))throw Error('Group test did not own native page focus');
      const stages=[];
      for(let i=0;i<4;i++){
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',control)).present);
        const before=w.getBrowserTabModelSnapshot();
        const collapsed=!before.groups.find(value=>value.id===group.id).collapsed;
        probe.run(p.getNativeWindowHandle(),'press',control);
        await wait(()=>w.getBrowserTabModelSnapshot().groups.find(value=>value.id===group.id)?.collapsed===collapsed);
        const after=w.getBrowserTabModelSnapshot();
        if(JSON.stringify(after.ids)!==JSON.stringify(before.ids)||after.activeTabId!==before.activeTabId
          ||after.layoutRevision!==before.layoutRevision||JSON.stringify(after.layout)!==JSON.stringify(before.layout)
          ||JSON.stringify(after.states.map(tab=>[tab.id,tab.groupId,tab.pinned,tab.materialized]))!==JSON.stringify(before.states.map(tab=>[tab.id,tab.groupId,tab.pinned,tab.materialized])))throw Error('Collapse changed native browser topology');
        if(after.revision<=before.revision)throw Error('Collapse did not commit native revision');
        if(populated)await wait(()=>after.ids.every(tabId=>{
          const present=JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+tabId)).present;
          return present===(!memberIds.includes(tabId)||!collapsed||tabId===after.activeTabId);
        }));
        stages.push({collapsed,revision:after.revision,layoutRevision:after.layoutRevision,visibleRowsVerified:populated});
      }
      probe.run(p.getNativeWindowHandle(),'type','group focus preserved');
      await wait(async()=>await guest.executeJavaScript('document.getElementById("probe").value')==='group focus preserved');
      if(populated){
        w.ungroupBrowserTabs(memberIds);
        if(w.getBrowserTabGroups().some(value=>value.id===group.id)&&!w.deleteBrowserTabGroup(group.id))throw Error('Native group fixture removal failed');
        const cleaned=w.getBrowserTabModelSnapshot();
        if(JSON.stringify(cleaned.groups)!==JSON.stringify(original.groups)||JSON.stringify(cleaned.ids)!==JSON.stringify(original.ids)
          ||cleaned.activeTabId!==original.activeTabId||cleaned.states.some(tab=>tab.groupId>0)
          ||JSON.stringify(cleaned.states.map(tab=>[tab.id,tab.materialized]))!==JSON.stringify(original.states.map(tab=>[tab.id,tab.materialized])))throw Error('Native group fixture cleanup changed restored state');
      }
      return {label:${JSON.stringify(label)},groupId:group.id,populated,stages,typed:true,nativeEmptyPositionVerified:!populated,hostURL:w.webContents.getURL()};
    })()`)
  }
  async function exerciseTransfers(label) {
    return inspector.evaluate(`(async () => {
      const e=process.mainModule.require('electron'),w=globalThis.__headlessRestart??globalThis.__headlessProduct.w;
      const p=e.BrowserWindow.getAllWindows().find(window=>window.isVisible());
      const probe=process.mainModule.require(${JSON.stringify(join(dir, 'input.node'))});
      let stage='setup';
      const wait=async(check)=>{for(let i=0;i<300;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}
        throw Error('Native transfer timeout '+stage);};
      const original=w.getBrowserTabModelSnapshot(),anchor=original.activeTabId;
      const copy=w.duplicateBrowserTab(anchor,{active:false,index:original.ids.length});
      if(!copy||!w.materializeBrowserTab(copy.id))throw Error('Transfer companion creation failed');
      await wait(()=>!w.getBrowserTab(copy.id).webContents.isLoading());
      const control='radius.native-shell.tab.'+copy.id;
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',control)).present);
      stage='preview allocation';probe.run(p.getNativeWindowHandle(),'drag-begin',control);
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'drag-preview','')).visible);
      stage='outside pointer';probe.run(p.getNativeWindowHandle(),'drag-out','');
      await new Promise(r=>setImmediate(r));
      stage='native ownership commit';probe.run(p.getNativeWindowHandle(),'drag-end','');
      const target=await wait(()=>e.BrowserWindow.getAllWindows().find(candidate=>candidate.id!==w.id&&candidate.webContents.isLoadingMainFrame()
        &&candidate.getBrowserTabModelSnapshot?.().ids.includes(copy.id)));
      stage='destination presentation';
      globalThis.__headlessTransfer={copyId:copy.id,source:w.id,sourceHost:p.id,target:target.id};
      if(target.webContents.getURL()!==''||w.webContents.getURL()!=='')throw Error('Transfer required a loaded host document');
      const after=w.getBrowserTabModelSnapshot(),to=target.getBrowserTabModelSnapshot();
      if(JSON.stringify(after.ids)!==JSON.stringify(original.ids)||JSON.stringify(to.ids)!==JSON.stringify([copy.id]))throw Error('Transfer changed native identity or restored duplicate tabs');
      const targetHost=await wait(()=>e.BrowserWindow.getAllWindows().find(candidate=>candidate.id!==p.id&&candidate.isVisible()
        &&JSON.parse(probe.run(candidate.getNativeWindowHandle(),'inspect',control)).present));
      const guest=target.getBrowserTab(copy.id).webContents;
      await guest.executeJavaScript('document.getElementById("probe").value="";document.getElementById("probe").focus()');
      if(!target.focusBrowserTabViewport(copy.id))throw Error('Transferred page cannot accept native focus');
      stage='destination input readiness';
      await wait(()=>JSON.parse(probe.run(targetHost.getNativeWindowHandle(),'inspect','')).canType);
      probe.run(targetHost.getNativeWindowHandle(),'type','transferred input');
      await wait(async()=>await guest.executeJavaScript('document.getElementById("probe").value')==='transferred input');
      const receipt={label:${JSON.stringify(label)},source:after.ids,target:to.ids,sourceRevision:after.revision,
        targetRevision:to.revision,hostBlocked:true,nativeInput:true};
      target.destroy();
      if(!w.setBrowserTabHighlighted(anchor,true)?.focused)throw Error('Cannot restore native source activation');
      await wait(()=>w.getBrowserTabModelSnapshot().activeTabId===anchor);
      return receipt;
    })()`)
  }
  async function exerciseSplitCommands(label) {
    return inspector.evaluate(`(async () => {
      const e=process.mainModule.require('electron'),w=globalThis.__headlessRestart??globalThis.__headlessProduct.w;
      const p=e.BrowserWindow.getAllWindows().find(window=>window.isVisible());
      const probe=process.mainModule.require(${JSON.stringify(join(dir, 'input.node'))});
      let stage='setup';
      const wait=async(check)=>{for(let i=0;i<250;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}
        throw Error('Native split command timeout '+stage+': '+probe.run(p.getNativeWindowHandle(),'tree',''));};
      const leaves=node=>node.kind==='leaf'?[node]:node.children.flatMap(leaves);
      const original=w.getBrowserTabModelSnapshot(),anchor=original.activeTabId;
      const copy=w.duplicateBrowserTab(anchor,{active:false,index:original.ids.length});
      if(!copy||!w.materializeBrowserTab(copy.id))throw Error('Split companion creation failed');
      await wait(()=>!w.getBrowserTab(copy.id).webContents.isLoading());
      const title='Native split companion';
      await w.getBrowserTab(copy.id).webContents.executeJavaScript('document.title='+JSON.stringify(title));
      await wait(()=>w.getBrowserTabModelSnapshot().states.find(tab=>tab.id===copy.id)?.title===title);
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+copy.id)).label.includes(title));
      const controls=node=>node.hidden?[]:[node,...(node.children??[]).flatMap(controls)];
      const picker=()=>controls(JSON.parse(probe.run(p.getNativeWindowHandle(),'tree','')).tree)
        .find(node=>!node.hidden&&node.identifier==='radius.split-header.'+w.getBrowserTabModelSnapshot().layout.focusedCellId)?.identifier;
      const selectAnchor=async()=>{
        let changed;
        const publication=new Promise(resolve=>{changed=resolve;w.once('browser-tab-model-changed',changed);});
        const selected=w.selectBrowserTab({kind:'tab',tabId:anchor});
        if(!selected.success)throw Error(selected.error);
        if(selected.changed)await publication;else w.removeListener('browser-tab-model-changed',changed);
        await new Promise(resolve=>setImmediate(resolve));
      };
      const select=async(label)=>{
        console.info('[headless-split-step]',stage,label);
        const control=await wait(picker);
        probe.run(p.getNativeWindowHandle(),'split-pick',JSON.stringify({control,label}));
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'menu-result','')).menu?.selected===label);
      };
      const acceptBlank=async(id)=>{
        const control='radius.omnibar.suggestion.window:action:new-chat';
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',control)).present);
        if(w.getBrowserTab(id)?.url!=='about:blank')throw Error('Split picker did not create a blank companion');
        const ids=w.getBrowserTabModelSnapshot().ids;
        probe.run(p.getNativeWindowHandle(),'click',control);
        await wait(()=>w.getBrowserTab(id)?.url.startsWith('radius://chat/'));
        if(JSON.stringify(w.getBrowserTabModelSnapshot().ids)!==JSON.stringify(ids))throw Error('Split choice created another tab');
      };
      const dragSplits=[];
      const bounds=p.getBounds(),middleX=(226+bounds.width)/2;
      for(const [zone,point,axis,sourceFirst] of [
        ['left',{x:300,y:bounds.height/2},'horizontal',true],
        ['right',{x:bounds.width-80,y:bounds.height/2},'horizontal',false],
        ['top',{x:middleX,y:bounds.height-80},'vertical',true],
        ['bottom',{x:middleX,y:80},'vertical',false],
      ]){
        stage='drag-split-'+zone;
        const before=w.getBrowserTabModelSnapshot();
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+anchor)).present);
        probe.run(p.getNativeWindowHandle(),'drag-begin','radius.native-shell.tab.'+anchor);
        probe.run(p.getNativeWindowHandle(),'drag-out','');
        // Exercise the asynchronous floating-preview handoff, then return to
        // the window. This delay belongs to the test gesture, never input handling.
        await new Promise(resolve=>setTimeout(resolve,100));
        probe.run(p.getNativeWindowHandle(),'drag-to-point',JSON.stringify(point));
        await wait(()=>controls(JSON.parse(probe.run(p.getNativeWindowHandle(),'tree','')).tree)
          .some(node=>node.identifier==='radius.singleton-split-preview'));
        probe.run(p.getNativeWindowHandle(),'drag-drop','');
        const blank=await wait(()=>w.getBrowserTabs().find(tab=>!before.ids.includes(tab.id)));
        const current=w.getBrowserTabModelSnapshot(),slot=current.layout.slots.find(slot=>leaves(slot.root).some(leaf=>leaf.tabId===anchor));
        if(blank.url!=='about:blank'||current.ids.length!==before.ids.length+1||slot.root.axis!==axis
          ||JSON.stringify(leaves(slot.root).map(leaf=>leaf.tabId))!==JSON.stringify(sourceFirst?[anchor,blank.id]:[blank.id,anchor]))throw Error('Drag split did not match its preview');
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.omnibar.input')).present);
        probe.run(p.getNativeWindowHandle(),'escape','');
        await wait(()=>JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(before.ids));
        if(w.getBrowserTabModelSnapshot().activeTabId!==anchor)throw Error('Split cancellation lost source focus');
        await wait(()=>!controls(JSON.parse(probe.run(p.getNativeWindowHandle(),'tree','')).tree)
          .some(node=>node.identifier==='radius.singleton-split-preview'));
        await new Promise(resolve=>setTimeout(resolve,100));
        dragSplits.push({zone,cancelled:true,previewMatched:true});
      }
      stage='replace-split-picker';
      const beforeReplacement=w.getBrowserTabModelSnapshot();
      probe.run(p.getNativeWindowHandle(),'drag-begin','radius.native-shell.tab.'+anchor);
      probe.run(p.getNativeWindowHandle(),'drag-to-point',JSON.stringify({x:bounds.width-80,y:bounds.height/2}));
      probe.run(p.getNativeWindowHandle(),'drag-drop','');
      await wait(()=>w.getBrowserTabs().length===beforeReplacement.ids.length+1
        &&JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.omnibar.input')).present);
      probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.new-tab');
      await wait(()=>JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(beforeReplacement.ids));
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.omnibar.input')).present);
      probe.run(p.getNativeWindowHandle(),'escape','');
      await wait(()=>!JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.omnibar.input')).present);
      if(w.getBrowserTabModelSnapshot().activeTabId!==anchor)throw Error('Replacing the split picker lost the original tab');
      await new Promise(resolve=>setTimeout(resolve,100));
      stage='drag-existing-tab';
      probe.run(p.getNativeWindowHandle(),'drag-begin','radius.native-shell.tab.'+copy.id);
      await wait(()=>w.getBrowserTabModelSnapshot().activeTabId===copy.id);
      probe.run(p.getNativeWindowHandle(),'drag-to-point',JSON.stringify({x:bounds.width-80,y:bounds.height/2}));
      await wait(()=>w.getBrowserTabModelSnapshot().activeTabId===anchor);
      await new Promise(resolve=>setTimeout(resolve,100));
      probe.run(p.getNativeWindowHandle(),'drag-drop','');
      await wait(()=>w.getBrowserTabModelSnapshot().layout.slots.some(slot=>{
        const ids=leaves(slot.root).map(leaf=>leaf.tabId);return ids.includes(anchor)&&ids.includes(copy.id);
      }));
      const dragged=w.getBrowserTabModelSnapshot();
      if(dragged.ids.length!==original.ids.length+1||JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.omnibar.input')).present)
        throw Error('Dragging an existing tab created an extra companion or picker');
      const separated=w.applyBrowserTabSplitCommand({type:'separate',tabId:copy.id,wholeSplit:true,
        expectedRevision:dragged.revision,expectedLayoutRevision:dragged.layoutRevision});
      if(!separated.success)throw Error(separated.error);
      await selectAnchor();
      await new Promise(resolve=>setTimeout(resolve,100));
      stage='sidebar-new-pane';
      probe.run(p.getNativeWindowHandle(),'press','radius.toolbar.site-settings');
      await wait(()=>{try{probe.run(p.getNativeWindowHandle(),'page-split','');return true;}catch{return false;}});
      const seeded=await wait(()=>w.getBrowserTabs().find(tab=>!original.ids.includes(tab.id)&&tab.id!==copy.id));
      await wait(()=>w.getBrowserTabModelSnapshot().layout.slots.some(slot=>leaves(slot.root).length===2));
      await acceptBlank(seeded.id);
      await selectAnchor();
      await wait(picker);
      stage='split-existing';await select(title);
      await wait(()=>w.getBrowserTabModelSnapshot().layout.slots.some(slot=>leaves(slot.root).length===3));
      let model=w.getBrowserTabModelSnapshot(),slot=model.layout.slots.find(slot=>leaves(slot.root).some(leaf=>leaf.tabId===anchor));
      if(JSON.stringify(leaves(slot.root).map(leaf=>leaf.tabId))!==JSON.stringify([anchor,copy.id,seeded.id])||model.activeTabId!==copy.id)throw Error('Split selection did not commit native order and focus');
      stage='move';await select('Move Left');
      await wait(()=>{
        const current=w.getBrowserTabModelSnapshot(),slot=current.layout.slots.find(slot=>leaves(slot.root).some(leaf=>leaf.tabId===copy.id));
        return JSON.stringify(leaves(slot.root).map(leaf=>leaf.tabId))===JSON.stringify([copy.id,anchor,seeded.id]);
      });
      stage='separate';await select('Separate Tab from Split');
      await wait(()=>w.getBrowserTabModelSnapshot().layout.slots.some(slot=>slot.root.kind==='leaf'&&slot.root.tabId===copy.id));
      await selectAnchor();
      await wait(picker);
      stage='new-pane';await select('Add Right Split');
      const created=await wait(()=>w.getBrowserTabs().find(tab=>!original.ids.includes(tab.id)&&tab.id!==copy.id&&tab.id!==seeded.id));
      await wait(()=>w.getBrowserTabModelSnapshot().layout.slots.some(slot=>leaves(slot.root).some(leaf=>leaf.tabId===created.id)&&leaves(slot.root).length===3));
      if(w.getBrowserTabModelSnapshot().activeTabId!==created.id)throw Error('New split did not focus its native pane');
      await acceptBlank(created.id);
      stage='url-split-policy';
      const urlCreated=[];
      for(const action of ['new-chat','new-terminal']){
        stage='url-split-policy:'+action;
        // Wait for the programmatic fixture activation to reach the native UI
        // before submitting an intent carrying its displayed layout fence.
        await selectAnchor();
        probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.new-tab');
        const control='radius.omnibar.suggestion.window:action:'+action;
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',control)).present);
        const before=w.getBrowserTabModelSnapshot();
        probe.run(p.getNativeWindowHandle(),'command-click',control);
        const added=await wait(()=>w.getBrowserTabs().find(tab=>!before.ids.includes(tab.id)));
        urlCreated.push(added.id);
        await wait(()=>w.getBrowserTabModelSnapshot().layout.slots.some(slot=>{
          const ids=leaves(slot.root).map(leaf=>leaf.tabId);return ids.includes(anchor)&&ids.includes(added.id);
        }));
        const born=w.getBrowserTabModelSnapshot().states.find(tab=>tab.id===added.id);
        if(born.metadata?.radius?.tabExtras?.chatPageContext||born.metadata?.radius?.tabExtras?.activeConversationId)
          throw Error('New URL split inherited a source conversation attachment');
        if(action==='new-chat'&&!new URL(born.url).searchParams.has('radiusChatCreation'))throw Error('Main chat creation policy did not seed the destination');
        if(action==='new-terminal'&&!new URL(born.url).searchParams.get('terminalInstanceId')?.startsWith('terminal-'))throw Error('Main terminal creation policy did not mint a fresh instance');
        const leaf=w.getBrowserTabModelSnapshot().layout.slots.flatMap(slot=>leaves(slot.root)).find(leaf=>leaf.tabId===added.id);
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.split-header.'+leaf.id)).present);
      }
      stage='cleanup';await selectAnchor();
      await w.requestCloseBrowserTabsSession([copy.id,seeded.id,created.id,...urlCreated],{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
      await wait(()=>JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(original.ids));
      return {label:${JSON.stringify(label)},hostBlocked:w.webContents.getURL()===''&&w.webContents.isLoadingMainFrame(),
        nativePicker:true,dragSplits,replacePicker:true,dragExisting:true,splitExisting:true,moved:true,separated:true,created:true,urlChat:true,urlTerminal:true};
    })()`, 30000)
  }
  async function exerciseSplitResize(label) {
    return inspector.evaluate(`(async () => {
      const e=process.mainModule.require('electron'),w=globalThis.__headlessRestart??globalThis.__headlessProduct.w;
      const p=e.BrowserWindow.getAllWindows().find(window=>window.isVisible());
      const probe=process.mainModule.require(${JSON.stringify(join(dir, 'input.node'))});
      const addon=process.mainModule.require(${JSON.stringify(join(root, 'native/macos-native-browser-shell/build/Release/native_browser_shell_bridge.node'))});
      const wait=async(check)=>{for(let i=0;i<250;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw Error('Native resize timeout');};
      const progress=globalThis.__headlessResizeProgress={label:${JSON.stringify(label)},phase:'create'};
      const original=w.getBrowserTabModelSnapshot(),anchor=original.activeTabId;
      const copy=w.duplicateBrowserTab(anchor,{active:false,index:original.ids.length});
      if(!copy||!w.materializeBrowserTab(copy.id))throw Error('Resize fixture did not create its companion');
      await wait(()=>!w.getBrowserTab(copy.id).webContents.isLoading());
      const model=w.getBrowserTabModelSnapshot();
      const source=model.layout.slots.find(slot=>slot.root.kind==='leaf'&&slot.root.tabId===anchor);
      const target=model.layout.slots.find(slot=>slot.root.kind==='leaf'&&slot.root.tabId===copy.id);
      if(!source||!target)throw Error('Resize fixture requires two native leaves');
      const split={id:'headless-resize-slot',root:{kind:'split',id:'headless-resize',axis:'horizontal',
        children:[source.root,target.root],sizes:[0.5,0.5],metadata:{opaque:'resize-keep'}}};
      const layout={slots:[...model.layout.slots.filter(slot=>slot!==source&&slot!==target),split],
        activeSlotId:split.id,focusedCellId:source.root.id};
      if(!w.applyBrowserTabModelTransaction({expectedRevision:model.revision,operations:[
        {type:'setLayout',anchorWcId:anchor,layoutJson:JSON.stringify(layout)}
      ]}).success)throw Error('Native resize fixture layout rejected');
      const findHandle=node=>node&&!node.hidden&&(node.class.includes('RadiusNativeSplitResizeHandleView')||node.children.some(findHandle));
      // A previous scenario's divider can still be visible while its queued
      // presentation is being replaced. Require this fixture's two unique
      // pane identities before asking the exact split to accept a drag.
      await wait(()=>findHandle(JSON.parse(probe.run(p.getNativeWindowHandle(),'tree','')).tree)
        &&[source.root.id,target.root.id].every(id=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.split-header.'+id)).present));
      const guest=w.getBrowserTab(anchor).webContents;
      progress.keyWindow=JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',''));
      await guest.executeJavaScript('document.getElementById("probe").value="";document.getElementById("probe").focus()');
      if(!w.focusBrowserTabViewport(anchor))throw Error('Resize fixture did not establish native input focus');
      const inputState=async()=>({window:JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','')),
        panes:await Promise.all([anchor,copy.id].map(async id=>({id,...await w.getBrowserTab(id).webContents.executeJavaScript(
          '({focused:document.hasFocus(),active:document.activeElement?.id,value:document.getElementById("probe")?.value})')})))});
      progress.beforeDrag=await inputState();
      const stages=[];
      for(const delta of [90,-45,30]){
        progress.phase='drag';progress.delta=delta;
        let before=w.getBrowserTabModelSnapshot();
        if(!addon.performNativeBrowserShellSplitResizeForTest('browser-window:'+w.id,'headless-resize',0,delta)){
          progress.failedTree=JSON.parse(probe.run(p.getNativeWindowHandle(),'tree',''));
          progress.failedTrace=addon.getNativeBrowserShellPerformanceTraceForTest('browser-window:'+w.id);
          throw Error('Native divider drag was not dispatched');
        }
        if(${JSON.stringify(label)}==='after-renderer-crash'){
          // AppKit intent delivery is queued. Force an unrelated native metadata
          // publication ahead of that queue, without changing its layout fence.
          const metadata={...w.getBrowserTab(copy.id).metadata,resizeInterleave:delta};
          const changed=w.applyBrowserTabModelTransaction({expectedRevision:before.revision,operations:[
            {type:'setTabMetadata',wcId:copy.id,metadata}
          ]});
          if(!changed.success)throw Error('Resize interleave fixture failed');
          const interleaved=w.getBrowserTabModelSnapshot();
          if(interleaved.revision<=before.revision||interleaved.layoutRevision!==before.layoutRevision
            ||JSON.stringify(interleaved.layout)!==JSON.stringify(before.layout))throw Error('Metadata interleave changed layout');
          progress.interleave={sourceRevision:before.revision,currentRevision:interleaved.revision,layoutRevision:before.layoutRevision};
          before=interleaved;
        }
        await wait(()=>w.getBrowserTabModelSnapshot().layoutRevision>before.layoutRevision);
        const after=w.getBrowserTabModelSnapshot();
        const beforeRoot=before.layout.slots.find(slot=>slot.id===split.id).root;
        const afterRoot=after.layout.slots.find(slot=>slot.id===split.id).root;
        const expected=structuredClone(before.layout);
        expected.slots.find(slot=>slot.id===split.id).root.sizes=afterRoot.sizes;
        if(after.revision!==before.revision+1||after.layoutRevision!==before.layoutRevision+1
          ||JSON.stringify(after.layout)!==JSON.stringify(expected)||after.activeTabId!==before.activeTabId
          ||JSON.stringify(after.ids)!==JSON.stringify(before.ids)
          ||JSON.stringify(afterRoot.sizes)===JSON.stringify(beforeRoot.sizes))throw Error('Resize changed topology/focus or did not commit exactly once');
        if((delta>0)!==(afterRoot.sizes[0]>beforeRoot.sizes[0]))throw Error('Native drag weights moved in the wrong direction');
        if(${JSON.stringify(label)}==='after-renderer-crash'&&w.getBrowserTab(copy.id).metadata.resizeInterleave!==delta)throw Error('Resize overwrote unrelated metadata');
        stages.push({delta,revision:after.revision,layoutRevision:after.layoutRevision,sizes:afterRoot.sizes});
      }
      progress.beforeType=await inputState();
      progress.typeReceipt=JSON.parse(probe.run(p.getNativeWindowHandle(),'type','resize focus preserved'));
      await wait(async()=>{progress.afterType=await inputState();return progress.afterType.panes.find(pane=>pane.id===anchor).value==='resize focus preserved';});
      progress.phase='cleanup';
      const current=w.getBrowserTabModelSnapshot();
      const flat={...model.layout,activeSlotId:source.id,focusedCellId:source.root.id};
      if(!w.applyBrowserTabModelTransaction({expectedRevision:current.revision,operations:[
        {type:'setLayout',anchorWcId:anchor,layoutJson:JSON.stringify(flat)}
      ]}).success)throw Error('Native resize cleanup layout rejected');
      await w.requestCloseBrowserTabsSession([copy.id],{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
      const cleaned=w.getBrowserTabModelSnapshot();
      if(JSON.stringify(cleaned.ids)!==JSON.stringify(original.ids)||cleaned.activeTabId!==original.activeTabId
        ||JSON.stringify(cleaned.layout)!==JSON.stringify(original.layout))throw Error('Resize fixture cleanup changed original state');
      progress.phase='complete';
      return {label:${JSON.stringify(label)},hostURL:w.webContents.getURL(),stages,nativeDrag:true,focusPreserved:true,typed:true};
    })()`)
  }
  try {
    // Requiring Electron through the inspector during Electron's own lazy
    // module initialization can cache a partial BrowserWindow export. Observe
    // the product's completed main imports before injecting any evaluation.
    await until(() => mainLoaded, 'product main imports')
    const target = await until(async () => (await (await globalThis.fetch(`http://127.0.0.1:${inspectorPort}/json/list`)).json())[0], 'main inspector')
    inspector = new Inspector(target.webSocketDebuggerUrl)
    report.requiredApis = await until(() => inspector.evaluate(`(() => {
      const e = process.mainModule.require('electron');
      const w = e.BrowserWindow.getAllWindows().find(w => w.getBrowserTabs?.().some(t => t.url.startsWith(${JSON.stringify(origin)})));
      if (!w) return null;
      return Object.fromEntries(['getBrowserTabModelSnapshot', 'requestCloseBrowserTab', 'activateBrowserTabSession',
        'requestCloseBrowserTabSession', 'requestCloseBrowserTabsSession', 'getBrowserTabClosePlan', 'getBrowserTabGroupClosePlan', 'getBrowserTabCellClosePlan', 'restoreBrowserTabSession',
        'beginWindowCloseTransaction', 'cancelWindowCloseTransaction'].map(name => [name, typeof w[name] === 'function']));
    })()`), 'restored native window API contract')
    assert.deepEqual(Object.entries(report.requiredApis).filter(([, available]) => !available), [],
      'The selected fork binary is older than the APIs required by this Radius revision; build the clean companion PR')
    await until(() => inspector.evaluate(`(() => {
      const e = process.mainModule.require('electron');
      const w = e.BrowserWindow.getAllWindows().find(w => w.getBrowserTabs?.().some(t => t.url.startsWith(${JSON.stringify(origin)})));
      const p = e.BrowserWindow.getAllWindows().find(w => w.isVisible());
      if (!w || !p) return false;
      globalThis.__headlessProduct = { e, w, p, probe: process.mainModule.require(${JSON.stringify(join(dir, 'input.node'))}) };
      return true;
    })()`), 'visible restored Radius window')
    await until(() => held.includes('/'), 'held host request')
    report.hostHeld = true
    if (chatHandoffOnly) {
      const html = await readFile(join(root, 'out/internal-pages/chat/index.html'), 'utf8')
      const mainChunk = html.match(/rel="modulepreload"[^>]*href="\.\/(assets\/[^"]+)"/)?.[1]
      assert(mainChunk, 'built chat has a preloadable main chunk')
      report.chatHandoff = await inspector.evaluate(`(${exerciseChatHandoff.toString()})(${JSON.stringify({ origin, mainChunk })})`, 45000)
      assert.equal(report.chatHandoff.cases.length, 3)
      report.passed = true
      return
    }
    if (terminalShortcutOnly) {
      await inspector.evaluate(`globalThis.__headlessProduct.w.loadURL(${JSON.stringify(origin + '/?headless-ready=1')})`)
      await until(() => inspector.evaluate('globalThis.__headlessProduct.w.webContents.executeJavaScript(\'Boolean(window.__browserShellBenchmark)\')'), 'shortcut UI adapter')
      report.terminalShortcut = await inspector.evaluate(`(${exerciseTerminalShortcut.toString()})(${JSON.stringify({ origin })})`, 45000)
      assert.deepEqual(report.terminalShortcut.failures, [])
      assert.equal(report.terminalShortcut.cases.length, 3)
      report.passed = true
      return
    }
    if (composerSpaceOnly) {
      await inspector.evaluate(`globalThis.__headlessProduct.nativeShell = process.mainModule.require(${JSON.stringify(join(root, 'native/macos-native-browser-shell/build/Release/native_browser_shell_bridge.node'))}); true`)
      report.composerSpace = await inspector.evaluate(`(${exerciseHeadlessComposerSpace.toString()})(${JSON.stringify({ origin })})`, 30000)
      assert.deepEqual(report.composerSpace.failures, [])
      report.passed = true
      return
    }
    if (recoveryOnly) {
      report.contentRecovery = await inspector.evaluate(`(${exerciseHeadlessContentRecovery.toString()})(${JSON.stringify({ origin })})`, 20000)
      report.passed = true
      return
    }
    if (resilienceOnly) {
      report.quitFixture = { restoreResponseDelayMs: restoreDelayMs, quitDelayMs,
        waitForRestoredSelection: process.env.RADIUS_HEADLESS_QUIT_UNSETTLED !== '1' }
      // Keep blocked-host terminal readiness a separate, explicit gate. The
      // normal-user lifecycle matrix includes the production UI adapter.
      if (process.env.RADIUS_HEADLESS_RESILIENCE_BLOCK_HOST !== '1') {
        await inspector.evaluate(`globalThis.__headlessProduct.w.loadURL(${JSON.stringify(origin + '/?headless-ready=1')})`)
        await until(() => inspector.evaluate('globalThis.__headlessProduct.w.webContents.executeJavaScript(\'Boolean(window.__browserShellBenchmark)\')'), 'resilience UI adapter')
        report.hostReleasedForResilience = true
      }
      await inspector.evaluate(`globalThis.__headlessProduct.nativeShell = process.mainModule.require(${JSON.stringify(join(root, 'native/macos-native-browser-shell/build/Release/native_browser_shell_bridge.node'))}); true`)
      await inspector.evaluate(`globalThis.__headlessQuitTrace = (${observeHeadlessQuit.toString()})(${JSON.stringify({ path: join(dir, 'quit-document-trace.json') })}); true`)
      report.resilience = await inspector.evaluate(`(${exerciseHeadlessResilience.toString()})(${JSON.stringify({ origin,
        nativeTransferOnly: desktopOnly || process.env.RADIUS_RESILIENCE_NATIVE_TRANSFER === '1',
        ...(desktopOnly ? { cycles: 3, desktopTransitions: true,
          desktopIncludeRawTransfers: process.env.RADIUS_DESKTOP_INCLUDE_RAW_TRANSFERS === '1',
          desktopCheckpoint: desktopCheckpoint || null } : {}) })})`, desktopCheckpoint ? 240000 : 60000)
      if (process.env.RADIUS_HEADLESS_QUIT_UNSETTLED !== '1') {
        report.resilience.restoredSelectionReady = await inspector.evaluate(`(${settleHeadlessQuit.toString()})()`)
      }
      if (quitDelayMs) await pause(quitDelayMs)
      await inspector.evaluate("setImmediate(() => process.mainModule.require('electron').app.quit()); true")
      inspector.close(); inspector = null
      assert.deepEqual(await Promise.race([exited, pause(15000, undefined, { ref: false }).then(() => { throw Error('Resilience quit timed out') })]), { code: 0, signal: null })
      report.passed = true
      return
    }
    if (warmOnly) {
      report.warm = await inspector.evaluate(`(async () => {
        const {e,w,p,probe}=globalThis.__headlessProduct;
        const created=[],acks=new Set(),promoted=[],cold=[];
        const create=w.createDetachedBrowserSurface,promote=w.promoteDetachedWebContents,plain=w.createBrowserTab;
        w.createDetachedBrowserSurface=options=>{const surface=create.call(w,options);if(surface)created.push({...surface,url:options.url});return surface;};
        w.promoteDetachedWebContents=(id,options)=>{promoted.push(id);return promote.call(w,id,options);};
        w.createBrowserTab=options=>{const result=plain.call(w,options);cold.push(result);return result;};
        w.on('browser-surface-message',(_event,value)=>{if(value.message?.channel==='newtab:adopt-ack')acks.add(value.webContentsHandleId);});
        globalThis.__headlessWarm={created,acks,promoted,cold};
        const setting=e.ipcMain._invokeHandlers.get('browser-shell:settings:set-default-chat-effort');
        const preferences=e.ipcMain._invokeHandlers.get('browser-shell:settings:get-preferences')({sender:w.webContents});
        const effort=preferences.radiusChatDefaults?.intelligenceLevel==='high'?'medium':'high';
        setting({sender:w.webContents},effort);
        return {effort};
      })()`)
      const ready = async () => inspector.evaluate(`(() => {
        const {created,acks}=globalThis.__headlessWarm;
        return created.find(surface=>!surface.webContents.isDestroyed()&&acks.has(surface.webContentsHandleId)
          &&!globalThis.__headlessProduct.w.getBrowserTabModelSnapshot().ids.includes(surface.webContentsHandleId))?.webContentsHandleId||false;
      })()`)
      const warmId = await until(ready, 'real hidden page reset acknowledgement without React host')
      report.warm.promotion = await inspector.evaluate(`(async () => {
        const {w,p,probe}=globalThis.__headlessProduct,{created,cold,promoted}=globalThis.__headlessWarm;
        const surface=created.find(value=>value.webContentsHandleId===${warmId});
        const seed=JSON.parse(new URL(surface.url).searchParams.get('radiusPresentationSeed'));
        if(!seed||seed.profile.id!=='default'||seed.runtime.selection.intelligenceLevel!==${JSON.stringify(report.warm.effort)})throw Error('Hidden page did not use main defaults');
        if(await surface.webContents.executeJavaScript('document.visibilityState')!=='hidden')throw Error('Prewarm was visible');
        if(await surface.webContents.executeJavaScript('document.title')!=='New Chat')throw Error('Hidden chat has the wrong initial title');
        const wait=async(check)=>{for(let i=0;i<200;i++){if(await check())return;await new Promise(r=>setTimeout(r,20));}throw Error('Warm native input timed out');};
        const fs=process.mainModule.require('node:fs'),path=process.mainModule.require('node:path');
        const frames=path.join(${JSON.stringify(dir)},'warm-promotion-frames');
        const address=JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.toolbar.address'));
        const capture=process.mainModule.require('node:child_process').spawn(${JSON.stringify(join(dir, 'capture'))},
          [String(process.pid),process.env.CODEX_VIRTUAL_DISPLAY_ID,frames,String(address.windowNumber)],
          {stdio:['pipe','ignore','pipe'],env:{...process.env,RADIUS_CAPTURE_INCLUDE_CHILD_WINDOWS:'1',RADIUS_CAPTURE_STATIC_FRAME:'1'}});
        let captureError='';capture.stderr.on('data',chunk=>{captureError+=chunk;});
        const stopped=new Promise((resolve,reject)=>{capture.once('exit',code=>code===0?resolve():reject(Error(captureError)));capture.once('error',reject);});
        try {
        await wait(()=>fs.existsSync(path.join(frames,'progress')));
        await surface.webContents.executeJavaScript(\`window.__warmVisibleFrames=[];document.addEventListener('visibilitychange',()=>{
          if(document.visibilityState!=='visible')return;
          const sample=()=>{window.__warmVisibleFrames.push({at:Date.now(),title:document.title,seed:window.__radiusNewtabPresentationSeed,
            text:document.body.innerText.slice(0,3000)});if(window.__warmVisibleFrames.length<3)requestAnimationFrame(sample);};
          requestAnimationFrame(sample);
        },{once:true});\`);
        const before=w.getBrowserTabModelSnapshot().ids;
        probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.new-tab');
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.omnibar.suggestion.window:action:new-chat')).present);
        probe.run(p.getNativeWindowHandle(),'click','radius.omnibar.suggestion.window:action:new-chat');
        await wait(()=>w.getBrowserTabModelSnapshot().activeTabId===${warmId});
        if(cold.length!==0||promoted.length!==1||w.getBrowserTabModelSnapshot().ids.length!==before.length+1)throw Error('Warm adoption created a second tab');
        await wait(async()=>await surface.webContents.executeJavaScript('Boolean(document.querySelector("[contenteditable=true]"))'));
        await surface.webContents.executeJavaScript('document.querySelector("[contenteditable=true]").focus()');
        if(!w.focusBrowserTabViewport(${warmId}))throw Error('Warm page focus refused');
        probe.run(p.getNativeWindowHandle(),'type','native warm input');
        await wait(async()=>await surface.webContents.executeJavaScript('document.querySelector("[contenteditable=true]").textContent.includes("native warm input")'));
        if(w.webContents.getURL()!==''||!w.webContents.isLoadingMainFrame())throw Error('Host was released');
        await wait(async()=>await surface.webContents.executeJavaScript('window.__warmVisibleFrames.length>=3'));
        const visible=await surface.webContents.executeJavaScript('window.__warmVisibleFrames');
        if(visible.some(frame=>frame.title!=='New Chat')||w.getBrowserTab(${warmId}).title!=='New Chat')
          throw Error('Warm promotion changed the fresh chat title');
        if(visible.some(frame=>frame.seed?.generation!==seed.generation))throw Error('Visible warm frame used stale defaults');
        if(visible.some(frame=>!frame.text.includes(seed.runtime.modelLabel)
          ||seed.runtime.showIntelligence&&!frame.text.includes(seed.runtime.intelligenceLabel)))
          throw Error('Visible warm controls disagreed with the main presentation seed');
        return {id:${warmId},seed,frames,visible,oneNativePromotion:true,typed:true,hostBlocked:true};
        } finally {
          capture.stdin.end('\\n');await stopped;
          if(!JSON.parse(fs.readFileSync(path.join(frames,'frames.json'),'utf8')).length)throw Error('Warm promotion had no captured frame');
        }
      })()`)
      const replacementId = await until(ready, 'warm replacement after quiet period')
      report.warm.rejection = await inspector.evaluate(`(async () => {
        const {w,p,probe}=globalThis.__headlessProduct,{created,cold}=globalThis.__headlessWarm;
        const before=w.getBrowserTabModelSnapshot().ids,coldBefore=cold.length;
        const method=w.promoteDetachedWebContents;let attempts=0;
        w.promoteDetachedWebContents=()=>{attempts++;return {promoted:false,reason:'injected rejection'};};
        const wait=async(check)=>{for(let i=0;i<200;i++){if(await check())return;await new Promise(r=>setTimeout(r,20));}throw Error('Warm fallback timed out');};
        try {
          probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.new-tab');
          await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.omnibar.suggestion.window:action:new-chat')).present);
          probe.run(p.getNativeWindowHandle(),'click','radius.omnibar.suggestion.window:action:new-chat');
          await wait(()=>w.getBrowserTabModelSnapshot().ids.length===before.length+1);
          // Native retirement removes the holder immediately but deliberately
          // defers guest destruction until the initiating callback unwinds.
          await wait(()=>created.find(value=>value.webContentsHandleId===${replacementId}).webContents.isDestroyed());
          if(attempts!==1||cold.length!==coldBefore+1||!created.find(value=>value.webContentsHandleId===${replacementId}).webContents.isDestroyed())
            throw Error('Rejected warm surface was leaked or cold creation replayed');
          const coldId=w.getBrowserTabModelSnapshot().ids.find(id=>!before.includes(id));
          const guest=w.getBrowserTab(coldId)?.webContents;
          // The safe quit protocol rejects a document changing during its
          // vote. Finish the fallback navigation before testing graceful quit.
          await wait(async()=>guest&&!guest.isLoading()&&await guest.executeJavaScript(
            'document.readyState==="complete"&&Boolean(document.querySelector("[contenteditable=true]"))'));
          const title=await guest.executeJavaScript('document.title');
          if(title!=='New Chat'||w.getBrowserTab(coldId).title!=='New Chat')throw Error('Cold chat has the wrong title');
          return {attempts,oneColdCreate:true,hiddenDestroyed:true,coldReady:true,title};
        } finally {w.promoteDetachedWebContents=method;}
      })()`)
      await inspector.evaluate("setImmediate(() => process.mainModule.require('electron').app.quit()); true")
      inspector.close(); inspector = null
      assert.deepEqual(await Promise.race([exited, pause(15000, undefined, { ref: false }).then(() => { throw Error('Warm acceptance quit timed out') })]), { code: 0, signal: null })
      report.passed = true
      return
    }
    if (process.env.RADIUS_HEADLESS_TRANSFERS_ONLY === '1') {
      report.transfersOnly = true
      report.transfers = [await exerciseTransfers('host-blocked')]
      report.passed = true
      return
    }
    if (process.env.RADIUS_HEADLESS_SPLITS_ONLY === '1') {
      report.splitsOnly = true
      report.splitCommands = [await exerciseSplitCommands('host-blocked')]
      assert.equal(report.splitCommands[0].hostBlocked,true)
      report.passed = true
      return
    }
    if (startupBenchmark) {
      report.benchmarkOnly = true
      report.startup = { nativeWindowObservedMs: Date.now() - startedEpochMilliseconds }
      const capture = inspector.evaluate(`(async () => {
        const {e,w,p,probe}=globalThis.__headlessProduct;
        const fs=process.mainModule.require('node:fs'),path=process.mainModule.require('node:path');
        const frames=${JSON.stringify(join(dir, 'startup-frames'))};
        const address=JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.toolbar.address'));
        const child=process.mainModule.require('node:child_process').spawn(${JSON.stringify(join(dir, 'capture'))},
          [String(process.pid),process.env.CODEX_VIRTUAL_DISPLAY_ID,frames,String(address.windowNumber)],
          {stdio:['pipe','ignore','pipe'],env:{...process.env,RADIUS_CAPTURE_INCLUDE_CHILD_WINDOWS:'1',RADIUS_CAPTURE_STATIC_FRAME:'1',RADIUS_CAPTURE_UNTIL_GREEN:'1'}});
        let error='';child.stderr.on('data',value=>{error+=value});
        const exited=new Promise((resolve,reject)=>{child.once('exit',code=>code===0?resolve():reject(Error(error)));child.once('error',reject)});
        try {for(let i=0;!fs.existsSync(path.join(frames,'progress'));i++){if(i>=1000)throw Error('Startup capture timed out');await new Promise(r=>setTimeout(r,5))}}
        finally {child.stdin.end('\\n');await exited;}
        const manifest=JSON.parse(fs.readFileSync(path.join(frames,'frames.json'),'utf8'));
        if(!manifest[0]?.receivedEpochMilliseconds)throw Error('Startup capture has no timestamped frame');
        const content=manifest.find(frame=>frame.contentPixels>=5000);
        if(!content)throw Error('Active content never appeared in a captured frame');
        return {frames,firstCapturedEpochMilliseconds:manifest[0].receivedEpochMilliseconds,
          firstContentEpochMilliseconds:content.receivedEpochMilliseconds,contentPixels:content.contentPixels,capturedFrames:manifest.length};
      })()`)
      void capture.catch(() => {}) // Preserve cleanup if another startup assertion fails first.
      // Native row input goes directly to AppKit/Chromium while the whole host
      // document is held. No Debugger/script-parsing probe runs in timing mode.
      await inspector.evaluate(`(async () => {
        const {w,p,probe}=globalThis.__headlessProduct;
        const tab=w.getBrowserTabs().find(tab=>tab.url.endsWith('/page/two'));
        if(!tab)throw Error('Missing benchmark tab');
        for(let i=0;!JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+tab.id)).present;i++){
          if(i>=1000)throw Error('Native startup row not ready');await new Promise(r=>setTimeout(r,5));
        }
        probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.tab.'+tab.id);
        for(let i=0;w.getBrowserTabModelSnapshot().activeTabId!==tab.id;i++){
          if(i>=1000)throw Error('Native startup input not accepted');await new Promise(r=>setTimeout(r,5));
        }
        globalThis.__headlessBenchmarkTab=tab.id;
      })()`)
      report.startup.nativeInputAcceptedMs = Date.now() - startedEpochMilliseconds
      await until(() => inspector.evaluate(`(() => {
        const {w}=globalThis.__headlessProduct;
        const tab=w.getBrowserTab(globalThis.__headlessBenchmarkTab);
        return tab?.webContents&&!tab.webContents.isLoading()&&tab.webContents.getTitle().includes('/page/two');
      })()`), 'benchmark active content readiness')
      report.startup.activeContentLoadedMs = Date.now() - startedEpochMilliseconds
      await inspector.evaluate(`(async () => {
        const {w,p,probe}=globalThis.__headlessProduct;
        const tab=w.getBrowserTab(globalThis.__headlessBenchmarkTab);
        await tab.webContents.executeJavaScript('document.getElementById("probe").focus()');
        if(!w.focusBrowserTabViewport(tab.id))throw Error('Startup content viewport did not focus');
        probe.run(p.getNativeWindowHandle(),'type','benchmark input');
        for(let i=0;await tab.webContents.executeJavaScript('document.getElementById("probe").value')!=='benchmark input';i++){
          if(i>=1000)throw Error('Startup content did not accept input');await new Promise(r=>setTimeout(r,5));
        }
      })()`)
      report.startup.activeContentInputAcceptedMs = Date.now() - startedEpochMilliseconds
      Object.assign(report.startup, await capture)
      report.startup.firstCapturedFrameMs = report.startup.firstCapturedEpochMilliseconds - startedEpochMilliseconds
      report.startup.firstContentFrameMs = report.startup.firstContentEpochMilliseconds - startedEpochMilliseconds
      report.startup.activeContentReadyMs = Math.max(report.startup.activeContentInputAcceptedMs, report.startup.firstContentFrameMs)
      assert.equal(await inspector.evaluate('globalThis.__headlessProduct.w.webContents.getURL()'), '')
      await inspector.evaluate("setImmediate(() => process.mainModule.require('electron').app.quit()); true")
      inspector.close(); inspector = null
      assert.deepEqual(await Promise.race([exited, pause(15000, undefined, { ref: false }).then(() => { throw Error('Benchmark quit timed out') })]), {code:0,signal:null})
      report.passed = true
      return
    }
    const chatChunk = /\/chat-turn-service-[^/]+\.js$/
    report.chatRuntime = { loadedAtNativeReady: (await inspector.scriptURLs()).some(url => chatChunk.test(url)) }
    assert.equal(report.chatRuntime.loadedAtNativeReady, false, 'Chat-turn implementation must not be evaluated to create a browser window')
    const settingsChunk = /\/settings-router-[^/]+\.js$/
    report.settingsRuntime = { loadedAtNativeReady: (await inspector.scriptURLs()).some(url => settingsChunk.test(url)) }
    assert.equal(report.settingsRuntime.loadedAtNativeReady, false, 'Native startup must not evaluate Settings UI')
    const contentChunk = /\/content-fetch-integrations-[^/]+\.js$/
    report.contentRuntime = { loadedAtNativeReady: (await inspector.scriptURLs()).some(url => contentChunk.test(url)) }
    assert.equal(report.contentRuntime.loadedAtNativeReady, false, 'Native startup must not evaluate optional content extraction integrations')
    const claudeSdk = /claude-agent-sdk\//
    const piProviders = /\/pi-ai\/dist\/(?:index\.js|oauth\.js|providers\/)/
    const loadedAgentSDKs = async () => {
      const urls = await inspector.scriptURLs()
      return { claude: urls.some(url => claudeSdk.test(url)), pi: urls.some(url => piProviders.test(url)) }
    }
    report.agentRuntime = { loadedAtNativeReady: await loadedAgentSDKs() }
    assert.deepEqual(report.agentRuntime.loadedAtNativeReady, { claude: false, pi: false })
    const bootScripts = await inspector.scriptURLs()
    report.optionalBootImplementations = {
      piRunner: bootScripts.some(url => /\/pi-runner-[^/]+\.js$/.test(url)),
      codexRunner: bootScripts.some(url => /\/codex-bridge-runner-[^/]+\.js$/.test(url)),
      harnessRpc: bootScripts.some(url => /\/browser-harness-rpc-server-[^/]+\.js$/.test(url)),
      piCatalog: bootScripts.some(url => /\/pi-ai\/dist\/models(?:\.generated)?\.js$/.test(url)),
      git: bootScripts.some(url => url.includes('/isomorphic-git/')),
      projectGit: bootScripts.some(url => /\/project-git-ipc-[^/]+\.js$/.test(url)),
      browserImport: bootScripts.some(url => /\/(?:browser-import-dialog|browser-import-orchestrator|browser-secret-import)-[^/]+\.js$/.test(url)),
      importDiscoveryProcess: await inspector.evaluate('process.mainModule.require("electron").app.getAppMetrics().some(metric=>metric.serviceName==="browser-import-discovery"||metric.name==="browser-import-discovery")'),
    }
    assert.deepEqual(report.optionalBootImplementations, { piRunner: false, codexRunner: false, harnessRpc: false, piCatalog: false, git: false, projectGit: false, browserImport: false, importDiscoveryProcess: false },
      'Native window readiness must not evaluate optional agent/model/Git implementations')
    const cloudVmChunk = /\/cloud-vm-controller-[^/]+\.js$/
    assert(!bootScripts.some(url => cloudVmChunk.test(url)), 'Unused Cloud VM capabilities cannot evaluate their implementation at native readiness')
    report.spaceCreationScrollbar = await inspector.evaluate(`(async () => {
      const {w,p,probe}=globalThis.__headlessProduct;
      const bounds=p.getBounds(),minimum=p.getMinimumSize();
      const control='radius.native-shell.space-creation';
      const inspect=id=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',id));
      const wait=async(check)=>{for(let i=0;i<200;i++){if(check())return;await new Promise(r=>setTimeout(r,10));}throw Error('Space form scrollbar timeout');};
      try {
        p.setMinimumSize(minimum[0],400);p.setBounds({...bounds,height:420});
        await wait(()=>inspect('radius.native-shell.add-space').present);
        probe.run(p.getNativeWindowHandle(),'press','radius.native-shell.add-space');
        // The native pager focuses the name field only when the incoming
        // form owns input. Presence alone is true during its entrance motion.
        await wait(()=>inspect(control).present&&inspect('radius.native-shell.space-name').editing);
        const result=JSON.parse(probe.run(p.getNativeWindowHandle(),'scrollbar-input',control));
        if(result.knobWidth<=0||result.knobHeight<=0||result.inputOwners.some(owned=>!owned)||result.scrollOffset<=0)
          throw Error('Space form scrollbar input is obstructed: '+JSON.stringify(result));
        if(!w.webContents.isLoadingMainFrame()||w.webContents.getURL()!=='')throw Error('Space form required the host document');
        return {...result,hostBlocked:true};
      } finally {
        if(inspect(control).present)probe.run(p.getNativeWindowHandle(),'press','radius.native-shell.cancel-space');
        p.setMinimumSize(...minimum);p.setBounds(bounds);
        await wait(()=>!inspect(control).present);
      }
    })()`)
    assert.deepEqual(report.spaceCreationScrollbar.inputOwners,[true,true,true])
    report.lazyCloudRuntime = await inspector.evaluate(`(async () => {
      const {e,w}=globalThis.__headlessProduct;
      const getMachine=e.ipcMain._invokeHandlers.get('browser-shell:cloud-vm:get-machine');
      if(!getMachine)throw Error('Cloud command description missing during boot');
      const result=await getMachine({sender:w.webContents,senderFrame:w.webContents.mainFrame},'headless-local-conversation');
      if(result.kind!=='local'||result.conversationId!=='headless-local-conversation')throw Error('Lazy cloud first-use lost local conversation state');
      return {firstUse:true,localConversation:true};
    })()`)
    assert.deepEqual(report.lazyCloudRuntime,{firstUse:true,localConversation:true})
    assert((await inspector.scriptURLs()).some(url => cloudVmChunk.test(url)), 'First cloud request must evaluate its production implementation')
    const addProjectChunk = /\/add-project-ipc-[^/]+\.js$/
    assert(!bootScripts.some(url => addProjectChunk.test(url)), 'Unused project UI cannot import folder/dialog code at native readiness')
    report.lazyProjectPicker = await inspector.evaluate(`(async () => {
      const {e,w}=globalThis.__headlessProduct,original=e.dialog.showOpenDialog,setting=process.env.RADIUS_ADD_PROJECT_DIALOG;
      let calls=0;
      e.dialog.showOpenDialog=async()=>{calls++;return {canceled:true,filePaths:[]};};
      process.env.RADIUS_ADD_PROJECT_DIALOG='0';
      const invoke=channel=>e.ipcMain._invokeHandlers.get(channel)({sender:w.webContents,senderFrame:w.webContents.mainFrame});
      try {
        const results=await Promise.all([invoke('browser-shell:workspaces:choose-project'),invoke('browser-shell:agent-chat:pick-project-directory')]);
        if(calls!==2||results.some(result=>result.success!==false||result.path!==null))throw Error('Lazy project picker changed cancellation or first-use delivery');
        return {chooser:true,directory:true,cancelled:true};
      } finally {
        e.dialog.showOpenDialog=original;
        if(setting===undefined)delete process.env.RADIUS_ADD_PROJECT_DIALOG;else process.env.RADIUS_ADD_PROJECT_DIALOG=setting;
      }
    })()`)
    assert.deepEqual(report.lazyProjectPicker,{chooser:true,directory:true,cancelled:true})
    assert((await inspector.scriptURLs()).some(url => addProjectChunk.test(url)), 'First project request must evaluate its production implementation')
    report.optionalBootImplementations.projectGitSubframeRejected = await inspector.evaluate(`(async () => {
      const {e,w}=globalThis.__headlessProduct;
      try{await e.ipcMain._invokeHandlers.get('browser-shell:project-git:status')({sender:w.webContents,senderFrame:{}},
        {projectPath:${JSON.stringify(actionWorkspace)}});}catch{return true;}
      return false;
    })()`)
    assert.equal(report.optionalBootImplementations.projectGitSubframeRejected, true)
    assert(!(await inspector.scriptURLs()).some(url => /\/project-git-ipc-[^/]+\.js$/.test(url)),
      'A rejected subframe cannot initialize Project Git')
    report.optionalBootImplementations.projectGitFirstUse = await inspector.evaluate(`(async () => {
      const {e,w}=globalThis.__headlessProduct;
      const result=await e.ipcMain._invokeHandlers.get('browser-shell:project-git:status')(
        {sender:w.webContents,senderFrame:w.webContents.mainFrame},{projectPath:${JSON.stringify(actionWorkspace)}});
      if(result.success!==true||result.isGitRepository!==false||result.projectPath!==${JSON.stringify(actionWorkspace)}
        ||result.branches.length||result.dirtyFileCount!==0)throw Error('Project Git first-use status contract changed');
      return {readOnlyStatus:true,hostBlocked:w.webContents.getURL()===''&&w.webContents.isLoadingMainFrame()};
    })()`)
    assert.deepEqual(report.optionalBootImplementations.projectGitFirstUse, { readOnlyStatus: true, hostBlocked: true })
    assert((await inspector.scriptURLs()).some(url => /\/project-git-ipc-[^/]+\.js$/.test(url)),
      'The first valid Git request must evaluate the real implementation')
    report.agentRuntime.unusedPolling = await inspector.evaluate(`(async () => {
      const {e,w}=globalThis.__headlessProduct;
      const invoke=(channel,request)=>e.ipcMain._invokeHandlers.get(channel)({sender:w.webContents},request);
      const tasks=await invoke('browser-shell:chat.background-tasks.get',{conversationId:'unused-runtime'});
      const stopped=await invoke('browser-shell:chat.background-task.stop',{conversationId:'unused-runtime',taskId:'unused'});
      const permissions=await invoke('browser-shell:agent-chat:set-permission-mode',{conversationId:'unused-runtime',permissionMode:'default'});
      return {tasks:tasks.tasks,stopped:stopped.status,permissions};
    })()`)
    assert.deepEqual(report.agentRuntime.unusedPolling, { tasks: [], stopped: 'unreachable', permissions: false })
    report.agentRuntime.loadedAfterPolling = await loadedAgentSDKs()
    assert.deepEqual(report.agentRuntime.loadedAfterPolling, { claude: false, pi: false })
    report.authRuntime = { loadedAtNativeReady: (await inspector.scriptURLs()).some(url => url.includes('/@workos-inc/node/')) }
    assert.equal(report.authRuntime.loadedAtNativeReady, false, 'A valid cached session and native window must not load the WorkOS SDK')
    report.telemetryRuntime = { loadedAtNativeReady: (await inspector.scriptURLs()).some(url => url.includes('/@sentry/electron/main/')) }
    assert.equal(report.telemetryRuntime.loadedAtNativeReady, false, 'Disabled telemetry must not evaluate the Sentry main SDK')
    report.updateRuntime = { loadedAfterNativeRestore: (await inspector.scriptURLs()).some(url => url.includes('/electron-updater/')) }
    assert.equal(report.updateRuntime.loadedAfterNativeRestore, true, 'Updater startup and disabled-build cleanup must still run with the host held')
    report.settingsRuntime.synchronousDefaults = await inspector.evaluate(`(() => {
      const {e,w}=globalThis.__headlessProduct;
      const event={sender:w.webContents};
      const result=e.ipcMain._invokeHandlers.get('browser-shell:settings:set-default-chat-effort')(event,'high');
      if(result?.then)throw Error('Preference writes must remain synchronous');
      const next=e.ipcMain._invokeHandlers.get('browser-shell:settings:get-preferences')(event);
      if(next.radiusChatDefaults?.intelligenceLevel!=='high')throw Error('Next preference read missed the persisted effort');
      return true;
    })()`)
    report.settingsRuntime.loadedAfterDefaults = (await inspector.scriptURLs()).some(url => settingsChunk.test(url))
    assert.equal(report.settingsRuntime.loadedAfterDefaults, false)
    report.groupCollapse = [await exerciseGroupCollapse('host-blocked')]
    report.splitResize = [await exerciseSplitResize('host-blocked')]
    report.input = await inspector.evaluate(`(async () => {
      const {w, p, probe} = globalThis.__headlessProduct;
      const stages=[];
      const wait = async (check) => { for(let i=0;i<200;i++) { if(await check()) return; await new Promise(r=>setTimeout(r,25)); }
        throw Error('Native input timeout: '+JSON.stringify({lastStage:stages.at(-1),popupPending:globalThis.__headlessProduct.popupPending,
          model:w.getBrowserTabModelSnapshot()})); };
      const record=phase=>{const model=w.getBrowserTabModelSnapshot(); stages.push({phase,activeTabId:model.activeTabId,
        states:model.states.map(t=>({id:t.id,materialized:t.materialized,url:t.url}))});};
      record('before-input');
      const before = w.getBrowserTabs();
      if(before.length !== 3) throw Error('Expected all three restored native tabs');
      const tab = before.find(t=>t.url.endsWith('/two'));
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+tab.webContentsHandleId)).present);
      probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.tab.'+tab.webContentsHandleId);
      await wait(()=>w.getBrowserTab(tab.id)?.focused);
      await wait(()=>w.getBrowserTab(tab.id)?.webContents?.getTitle().includes('/page/two'));
      record('selected-two');
      const guest=w.getBrowserTab(tab.id).webContents;
      await guest.executeJavaScript('document.getElementById("probe").focus()');
      if(!w.focusBrowserTabViewport(tab.webContentsHandleId)) throw Error('Page input ownership rejected');
      probe.run(p.getNativeWindowHandle(),'type','product without host');
      await wait(async()=>await guest.executeJavaScript('document.getElementById("probe").value')==='product without host');
      probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.new-tab');
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.omnibar.input')).present);
      if(w.getBrowserTabs().length!==3)throw Error('Opening the native picker created a tab before submission');
      probe.run(p.getNativeWindowHandle(),'local-key','escape');
      await wait(()=>!JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.omnibar.input')).present);
      if(w.getBrowserTabs().length!==3)throw Error('Dismissing the native picker created a tab');
      probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.new-tab');
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.omnibar.suggestion.window:action:new-chat')).present);
      probe.run(p.getNativeWindowHandle(),'click','radius.omnibar.suggestion.window:action:new-chat');
      await wait(()=>w.getBrowserTabs().length===4);
      record('created-tab');
      const created=w.getBrowserTabs().find(t=>!before.some(b=>b.id===t.id));
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+created.webContentsHandleId)).present);
      probe.run(p.getNativeWindowHandle(),'close','radius.native-shell.tab.'+created.webContentsHandleId);
      await wait(()=>w.getBrowserTabs().length===3);
      record('closed-created-tab');
      probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.tab.'+tab.webContentsHandleId);
      await wait(()=>w.getBrowserTab(tab.id)?.focused);
      const link = await guest.executeJavaScript('(()=>{const r=document.getElementById("next").getBoundingClientRect();return {x:r.x+5,y:r.y+5}})()');
      guest.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...link});
      guest.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...link});
      await wait(()=>guest.getURL().endsWith('/page/navigated') && !guest.isLoading() && guest.getTitle().includes('/page/navigated'));
      const popupStages=[];
      globalThis.__headlessProduct.popupStages=popupStages;
      let opener=guest;
      for (const profileState of ['restored-source','fresh-popup-source']) {
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+opener.id)).present);
        await wait(()=>w.focusBrowserTabViewport(opener.id));
        const ids=w.getBrowserTabModelSnapshot().ids;
        // Navigation/viewport publication can precede the next renderer frame.
        // Measure the exact link after layout has reached a frame boundary and
        // verify the hit target before dispatching one trusted native click.
        const point=await opener.executeJavaScript('new Promise((resolve,reject)=>requestAnimationFrame(()=>requestAnimationFrame(()=>{const link=document.getElementById("popup");if(!link){reject(Error("Popup target is missing"));return}const r=link.getBoundingClientRect(),point={x:r.x+r.width/2,y:r.y+r.height/2};if(document.elementFromPoint(point.x,point.y)!==link){reject(Error("Popup target is obscured"));return}document.addEventListener("mouseup",e=>{window.__headlessPopupPointer={target:e.target.id,x:e.clientX,y:e.clientY,trusted:e.isTrusted}}, {once:true,capture:true});resolve(point)})))');
        globalThis.__headlessProduct.popupPending={profileState,sourceId:opener.id,ids,point};
        opener.sendInputEvent({type:'mouseMove',...point});
        opener.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});
        opener.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});
        try { await wait(()=>w.getBrowserTabs().length===ids.length+1); }
        catch(error){globalThis.__headlessProduct.popupPending.pointer=await opener.executeJavaScript('window.__headlessPopupPointer??null');throw error;}
        const child=w.getBrowserTabs().find(t=>!ids.includes(t.id));
        await wait(()=>child.webContents.getTitle().includes('/page/popup') && !child.webContents.isLoading());
        if(w.getBrowserTabModelSnapshot().activeTabId!==child.id) throw Error('Native popup lost foreground disposition');
        if(child.openerTabId!==opener.id) throw Error('Native popup lost opener identity');
        if(!await opener.executeJavaScript('window.popupTrusted===true')) throw Error('Popup input was not trusted');
        popupStages.push({profileState,sourceId:opener.id,childId:child.id,trustedInput:true});
        opener=child.webContents;
      }
      for (const popup of [...popupStages].reverse()) {
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+popup.childId)).present);
        // Script-opened tabs must close through the main session while the
        // complete React host response is still held by the test server.
        const closing=w.getBrowserTab(popup.childId).webContents;
        await closing.executeJavaScript('setTimeout(()=>window.close(),0);true');
        await wait(()=>!w.getBrowserTab(popup.childId));
        popup.pageClosedWhileHostBlocked=w.webContents.isLoadingMainFrame();
        if(!popup.pageClosedWhileHostBlocked)throw Error('Page-close probe lost its blocked-host boundary');
      }
      probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.tab.'+tab.webContentsHandleId);
      await wait(()=>w.getBrowserTab(tab.id)?.focused);
      const lazy = w.getBrowserTabs().find(t=>t.url.endsWith('/page/lazy'));
      return { restoredIds:before.map(t=>t.id), activeId:tab.id, typed:true, nativeCreateClose:true,
        popupStages,
        navigationHistory:{activeIndex:guest.navigationHistory.getActiveIndex(), entries:guest.navigationHistory.getAllEntries().map(({url,title})=>({url,title}))},
        lazyId:lazy.id, lazyMaterialized:lazy.materialized,
        stages,
        hostUrl:w.webContents.getURL(), hostLoading:w.webContents.isLoadingMainFrame(), windowVisible:p.isVisible() };
    })()`)
    assert.equal(report.input.hostLoading, true)
    assert.equal(report.input.typed, true)
    assert.equal(report.input.popupStages.every(stage => stage.pageClosedWhileHostBlocked), true)
    report.groupCollapse.push(await exerciseGroupCollapse('populated-host-blocked', true))
    report.mainSelection = [await exerciseMainSelection('populated-host-blocked')]
    report.mainTabMoves = [await exerciseMainTabMoves('populated-host-blocked')]
    report.mainGroupMoves = [await exerciseMainGroupMoves('populated-host-blocked')]
    report.newWindow = await inspector.evaluate(`(async () => {
      const {e,w,probe}=globalThis.__headlessProduct;
      const openNativeWindow=async(owner,guest,compact=false,lateHost=false)=>{
        const wait=async(check)=>{for(let i=0;i<200;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,25));}throw Error('Native destination timeout');};
        const before=owner.getBrowserTabModelSnapshot().ids;
        let event;
        guest.once('new-window',(_event,url,gesture,id,details)=>{event={url,gesture,id,details};});
        await wait(()=>owner.focusBrowserTabViewport(guest.id));
        const point=await guest.executeJavaScript('(()=>{const r=document.getElementById('+JSON.stringify(compact?'feature-popup':'popup')+').getBoundingClientRect();return {x:r.x+5,y:r.y+5}})()');
        guest.sendInputEvent({type:'mouseMove',...point});
        guest.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,modifiers:compact?[]:['shift'],...point});
        guest.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,modifiers:compact?[]:['shift'],...point});
        await wait(()=>event);
        if(event.details?.disposition!==(compact?'popup':'new-window')) throw Error('Wrong destination disposition: '+JSON.stringify(event));
        const destination=await wait(()=>e.BrowserWindow.getAllWindows().find(candidate=>candidate.getBrowserTab(event.id)));
        if(destination===owner) throw Error('New-window target was inserted into its opener model');
        const target=destination.getBrowserTab(event.id);
        globalThis.__headlessProduct.destination=destination;
        await wait(()=>!target.webContents.isLoading() && target.webContents.getTitle().includes(compact?'/page/feature-popup':'/page/popup'));
        const surface=await wait(()=>compact
          ? destination.isVisible() && JSON.parse(probe.run(destination.getNativeWindowHandle(),'inspect','radius.toolbar.address')).present && destination
          : e.BrowserWindow.getAllWindows().find(candidate=>candidate.isVisible()
            && JSON.parse(probe.run(candidate.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+event.id)).present));
        if(e.BrowserWindow.getAllWindows().filter(candidate=>candidate.getBrowserTab(event.id)).length!==1) throw Error('Duplicate native destination owner');
        if(target.webContents.session!==guest.session) throw Error('Destination changed the native profile');
        if(!await guest.executeJavaScript('window.popupTrusted===true')) throw Error('New-window input was not trusted');
        await target.webContents.executeJavaScript('document.getElementById("probe").focus()');
        await wait(()=>destination.focusBrowserTabViewport(event.id));
        probe.run(surface.getNativeWindowHandle(),'type','native destination');
        await wait(async()=>await target.webContents.executeJavaScript('document.getElementById("probe").value')==='native destination');
        const receipt={id:event.id,sourceId:guest.id,disposition:event.details.disposition,exactNativeOwner:true,
          sameProfile:true,trustedInput:true,typed:true,hostURL:destination.webContents.getURL(),hostLoading:destination.webContents.isLoadingMainFrame()};
        if(compact){
          const inspect=id=>JSON.parse(probe.run(surface.getNativeWindowHandle(),'inspect',id));
          if(!inspect('radius.toolbar.address').value.includes('127.0.0.1')) throw Error('Native popup origin is missing');
          if(inspect('radius.native-shell.tab.'+event.id).present || inspect('radius.toolbar.toggle-sidebar').present) throw Error('Compact popup exposed browser sidebar');
          for(const control of ['navigate-back','navigate-forward','reload','bookmark','split']){
            if(inspect('radius.toolbar.'+control).present)throw Error('Compact popup exposed browser-only control: '+control);
          }
          if(!inspect('radius.toolbar.site-settings').present)throw Error('Compact popup missing site information');
          const nativeShortcut=async id=>{
            // The isolated app is inactive: application-menu callbacks infer the
            // OS-focused window and cannot target this popup deterministically.
            // Exercise the same main-process command with its explicit owner.
            const handler=e.ipcMain._invokeHandlers.get('browser-shell:shortcut:run');
            if(!handler || !await handler({sender:destination.webContents},{id,source:'menu',targetTabId:event.id})){
              throw Error('Native popup shortcut was not accepted: '+id);
            }
          };
          const bounds=destination.getBounds();
          if(bounds.width>500 || bounds.height>650) throw Error('Compact window features ignored: '+JSON.stringify(bounds));
          const link=await target.webContents.executeJavaScript('(()=>{const r=document.getElementById("next").getBoundingClientRect();return {x:r.x+5,y:r.y+5}})()');
          target.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...link});
          target.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...link});
          await wait(()=>target.webContents.getURL().endsWith('/page/navigated')&&!target.webContents.isLoading());
          await nativeShortcut('nav.back');
          await wait(()=>target.webContents.getURL().endsWith('/page/feature-popup')&&!target.webContents.isLoading());
          let reloaded=false;
          target.webContents.once('did-finish-load',()=>{reloaded=true;});
          await nativeShortcut('tabs.reload');
          await wait(()=>reloaded&&!target.webContents.isLoading());
          const fs=process.mainModule.require('node:fs'), path=process.mainModule.require('node:path');
          const captureVisiblePage=async(label)=>{
          const frames=path.join(${JSON.stringify(dir)},'compact-'+event.id+'-'+label);
          const capture=process.mainModule.require('node:child_process').spawn(${JSON.stringify(join(dir, 'capture'))},
            [String(process.pid),process.env.CODEX_VIRTUAL_DISPLAY_ID,frames,String(inspect('radius.toolbar.address').windowNumber)],
            {stdio:['pipe','ignore','pipe'],env:{...process.env,RADIUS_CAPTURE_INCLUDE_CHILD_WINDOWS:'1',RADIUS_CAPTURE_STATIC_FRAME:'1'}});
          let captureError=''; capture.stderr.on('data',chunk=>{captureError+=chunk;});
          const stopped=new Promise((resolve,reject)=>{capture.once('exit',code=>code===0?resolve():reject(Error('Capture failed: '+captureError)));capture.once('error',reject);});
          try { await wait(()=>fs.existsSync(path.join(frames,'progress'))); }
          finally { capture.stdin.end('\\n'); await stopped; }
          const manifest=JSON.parse(fs.readFileSync(path.join(frames,'frames.json'),'utf8'));
          if(!manifest.length) throw Error('No captured compact popup frame');
          let contentPixels=0;
          for(const frame of manifest){
            const bitmap=e.nativeImage.createFromPath(path.join(frames,frame.image)).toBitmap();
            let green=0;for(let i=0;i<bitmap.length;i+=4)if(bitmap[i+1]>130&&bitmap[i]<150&&bitmap[i+2]<80)green++;
            contentPixels=Math.max(contentPixels,green);
          }
          if(contentPixels<5000) {
            fs.writeFileSync(path.join(frames,'native-tree.json'),probe.run(surface.getNativeWindowHandle(),'tree',''));
            fs.writeFileSync(path.join(frames,'guest.png'),(await target.webContents.capturePage()).toPNG());
            throw Error('Captured popup has no visible page: '+contentPixels+' green pixels');
          }
          return {frames,capturedFrames:manifest.length,contentPixels};
          };
          Object.assign(receipt,{compact:true,bounds,nativeBack:true,nativeReload:true,nativeOrigin:true,
            compactOriginOnly:true,navigationViaMainShortcut:true,...await captureVisiblePage('blocked')});
          if(lateHost){
            await destination.loadURL(${JSON.stringify(origin + '/?headless-ready=1')});
            await wait(async()=>await destination.webContents.executeJavaScript('Boolean(document.querySelector("[data-native-browser-content-host][data-app-mode=page-popup]"))'));
            if(JSON.stringify(destination.getBrowserTabModelSnapshot().ids)!==JSON.stringify([event.id])) throw Error('Late React changed compact target membership');
            if(!inspect('radius.toolbar.address').present || inspect('radius.native-shell.tab.'+event.id).present) throw Error('Late React replaced compact chrome');
            if(inspect('radius.toolbar.navigate-back').present || inspect('radius.toolbar.bookmark').present)throw Error('Late React restored browser toolbar in popup');
            await target.webContents.executeJavaScript('document.getElementById("probe").value="";document.getElementById("probe").focus()');
            await wait(()=>destination.focusBrowserTabViewport(event.id));
            probe.run(surface.getNativeWindowHandle(),'type','after React');
            await wait(async()=>await target.webContents.executeJavaScript('document.getElementById("probe").value')==='after React');
            Object.assign(receipt,{lateReactAttached:true,lateReactSameTarget:true,lateReactTyped:true,
              lateReactCapture:await captureVisiblePage('react')});
          }
        }
        destination.close();
        await wait(()=>destination.isDestroyed());
        if(JSON.stringify(owner.getBrowserTabModelSnapshot().ids)!==JSON.stringify(before)) throw Error('Destination handoff changed source membership');
        return {...receipt,closed:true};
      };
      globalThis.__headlessProduct.openNativeWindow=openNativeWindow;
      return openNativeWindow(w,w.getBrowserTab(w.getBrowserTabModelSnapshot().activeTabId).webContents);
    })()`)
    assert.equal(report.newWindow.hostURL, '')
    assert.equal(report.newWindow.hostLoading, true)
    report.compactPopup = await inspector.evaluate(`globalThis.__headlessProduct.openNativeWindow(globalThis.__headlessProduct.w,
      globalThis.__headlessProduct.w.getBrowserTab(globalThis.__headlessProduct.w.getBrowserTabModelSnapshot().activeTabId).webContents,true,true)`)
    assert.equal(report.compactPopup.hostURL, '')
    assert.equal(report.compactPopup.hostLoading, true)
    report.privateWindow = await inspector.evaluate(`(async () => {
      const {e,w,probe}=globalThis.__headlessProduct;
      const open=e.ipcMain._invokeHandlers.get('browser-shell:private-browsing:open-window');
      if(!open) throw Error('Missing private-window application handler');
      const result=await open({sender:w.webContents},{url:${JSON.stringify(origin + '/page/private')},show:true});
      if(!result.opened) throw Error(result.error || 'Private window was rejected');
      const privateWindow=e.BrowserWindow.fromId(result.windowId);
      const wait=async(check)=>{for(let i=0;i<200;i++){if(await check())return;await new Promise(r=>setTimeout(r,25));}throw Error('Private native runtime timeout');};
      await wait(()=>privateWindow.isVisible() && privateWindow.getBrowserTabs().some(tab=>tab.url.endsWith('/page/private')));
      const target=privateWindow.getBrowserTabs().find(tab=>tab.url.endsWith('/page/private'));
      if(privateWindow.getBrowserTabs().length!==1) throw Error('Incoming private URL created an extra startup tab');
      await wait(()=>target.webContents.getTitle().includes('/page/private') && !target.webContents.isLoading());
      await target.webContents.executeJavaScript('document.getElementById("probe").focus()');
      await wait(()=>privateWindow.focusBrowserTabViewport(target.id));
      probe.run(privateWindow.getNativeWindowHandle(),'type','private without host');
      await wait(async()=>await target.webContents.executeJavaScript('document.getElementById("probe").value')==='private without host');
      const newWindow=await globalThis.__headlessProduct.openNativeWindow(privateWindow,target.webContents);
      const compactPopup=await globalThis.__headlessProduct.openNativeWindow(privateWindow,target.webContents,true);
      let capture;
      await wait(async()=>{try{capture=await privateWindow.captureBrowserTabSession();return true;}catch(error){if(!String(error).includes('changed during capture'))throw error;return false;}});
      const save=e.ipcMain._invokeHandlers.get('browser-shell:tabs:session:save');
      if(!save) throw Error('Missing session persistence application handler');
      const saved=await save({sender:privateWindow.webContents},{version:3,tabs:[{id:'private',url:${JSON.stringify(origin + '/page/private')}}],groups:[],activeTabId:'private'});
      const receipt={hostURL:privateWindow.webContents.getURL(),hostLoading:privateWindow.webContents.isLoadingMainFrame(),
        flags:capture.flags,typed:true,saveRejected:saved===false,newWindow,compactPopup};
      const privateSession=target.webContents.session;
      await wait(()=>JSON.parse(probe.run(privateWindow.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+target.id)).present);
      probe.run(privateWindow.getNativeWindowHandle(),'close','radius.native-shell.tab.'+target.id);
      // Normal windows, including private windows, now keep the last close
      // empty. A replacement tab would regress the explicit last-tab policy.
      await wait(()=>privateWindow.getBrowserTabModelSnapshot().ids.length===0 && privateWindow.getBrowserTabs().length===0);
      if(privateWindow.isDestroyed())throw Error('Last private tab unexpectedly closed the normal window');
      const recent=privateSession.getBrowserRecentlyClosedEntries();
      if(recent.tabs.length || recent.tabGroups.length || recent.windows.length)throw Error('Private native close leaked undo history');
      privateWindow.close();
      await wait(()=>privateWindow.isDestroyed());
      return {...receipt,closed:true,privateUndoEmpty:true};
    })()`)
    assert.equal(report.privateWindow.hostURL, '')
    assert.equal(report.privateWindow.hostLoading, true)
    assert.equal(report.privateWindow.flags & 1, 1)
    assert.equal(report.privateWindow.saveRejected, true)
    assert.equal(report.privateWindow.privateUndoEmpty, true)
    assert.equal(report.privateWindow.newWindow.hostURL, '')
    assert.equal(report.privateWindow.newWindow.hostLoading, true)
    assert.equal(report.privateWindow.compactPopup.hostURL, '')
    assert.equal(report.privateWindow.compactPopup.hostLoading, true)
    report.duplication = await inspector.evaluate(`(async () => {
      const {w,p,probe}=globalThis.__headlessProduct;
      const wait=async(check)=>{for(let i=0;i<200;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,25));}throw Error('Native duplication timeout');};
      const before=w.getBrowserTabModelSnapshot();
      const source=w.getBrowserTab(before.activeTabId);
      if(!source?.webContents)throw Error('Selected duplication source is unavailable');
      const dormant=w.getBrowserTabs().filter(tab=>!tab.materialized).map(tab=>tab.id);
      const menuStages=[];
      const checkDormant=phase=>{
        menuStages.push({phase,ids:w.getBrowserTabModelSnapshot().ids,activeId:w.getBrowserTabModelSnapshot().activeTabId});
        if(dormant.some(id=>w.getBrowserTab(id)?.materialized))throw Error('Menu materialized an unrelated tab at '+phase);
      };
      const history=source.webContents.navigationHistory.getAllEntries().map(entry=>entry.url);
      const activeIndex=source.webContents.navigationHistory.getActiveIndex();
      const sourceValueBefore=await source.webContents.executeJavaScript('document.getElementById("probe").value');
      probe.run(p.getNativeWindowHandle(),'menu-duplicate-tab','radius.native-shell.tab.'+source.id);
      const duplicated=await wait(()=>w.getBrowserTabs().find(tab=>!before.ids.includes(tab.id)));
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+duplicated.id)).present);
      const menu=JSON.parse(probe.run(p.getNativeWindowHandle(),'menu-result','')).menu;
      if(menu?.selected!=='duplicate-tab')throw Error('Duplication did not come from the native context menu');
      const copied=duplicated.webContents.navigationHistory.getAllEntries().map(entry=>entry.url);
      if(JSON.stringify(copied)!==JSON.stringify(history)||duplicated.webContents.navigationHistory.getActiveIndex()!==activeIndex)throw Error('Native duplicate lost history');
      for(const [action,property,value] of [['pin-tab','pinned',true],['unpin-tab','pinned',false],['mute-tab','muted',true],['unmute-tab','muted',false]]) {
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+duplicated.id)).present);
        probe.run(p.getNativeWindowHandle(),'menu-'+action,'radius.native-shell.tab.'+duplicated.id);
        await wait(()=>w.getBrowserTab(duplicated.id)?.[property]===value);
        checkDormant(action);
      }
      probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.tab.'+duplicated.id);
      await wait(()=>w.getBrowserTabModelSnapshot().activeTabId===duplicated.id && !duplicated.webContents.isLoading());
      const copiedInputValue=await duplicated.webContents.executeJavaScript('document.getElementById("probe").value');
      // A prior scenario typed into the source. Native history cloning can
      // restore that form value; test independent editing, not an empty form.
      await duplicated.webContents.executeJavaScript('document.getElementById("probe").value="";document.getElementById("probe").focus()');
      if(!w.focusBrowserTabViewport(duplicated.id))throw Error('Duplicate viewport did not focus');
      probe.run(p.getNativeWindowHandle(),'type','independent duplicate');
      await wait(async()=>await duplicated.webContents.executeJavaScript('document.getElementById("probe").value')==='independent duplicate');
      const sourceValue=await source.webContents.executeJavaScript('document.getElementById("probe").value');
      if(sourceValue!==sourceValueBefore)throw Error('Editing the duplicate changed source DOM');
      // Unpinning moves the duplicate to the front. Select the original before
      // closing that background copy, so Chromium need not select its lazy
      // next neighbor (which would intentionally materialize that neighbor).
      probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.tab.'+before.activeTabId);
      await wait(()=>w.getBrowserTabModelSnapshot().activeTabId===before.activeTabId);
      probe.run(p.getNativeWindowHandle(),'menu-close-tab','radius.native-shell.tab.'+duplicated.id);
      await wait(()=>!w.getBrowserTabModelSnapshot().ids.includes(duplicated.id));
      checkDormant('closed-background-copy');
      await wait(()=>source.webContents.session.getBrowserRecentlyClosedEntries().tabs.some(entry=>entry.nativeSessionJSON && JSON.parse(entry.nativeSessionJSON).window.tabs[0].browserTabId===duplicated.id));
      probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.tab.'+before.activeTabId);
      await wait(()=>w.getBrowserTabModelSnapshot().activeTabId===before.activeTabId);
      return {history:copied,activeIndex,copiedInputValue,sourceValueBefore,typed:true,nativeMenu:menu,menuStages,menuPinMuteClose:true,hostURL:w.webContents.getURL(),hostLoading:w.webContents.isLoadingMainFrame()};
    })()`)
    assert.equal(report.duplication.hostURL, '')
    assert.equal(report.duplication.hostLoading, true)

    report.headlessDerivedClose = await inspector.evaluate(`(async () => {
      const {e,w,p,probe}=globalThis.__headlessProduct;
      const wait=async(check)=>{for(let i=0;i<200;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw Error('Headless context close timeout');};
      const before=w.getBrowserTabModelSnapshot(),anchor=before.ids.at(-1);
      const source=w.getBrowserTab(before.activeTabId),ledger=source.webContents.session;
      const dormant=w.getBrowserTabs().filter(tab=>!tab.materialized).map(tab=>tab.id);
      const prior=new Set(ledger.getBrowserRecentlyClosedEntries().tabs.map(entry=>entry.id));
      const added=()=>ledger.getBrowserRecentlyClosedEntries().tabs.filter(entry=>!prior.has(entry.id));
      const copies=[0,1].map(i=>w.duplicateBrowserTab(source.id,{active:false,index:before.ids.length+i}).id);
      const initial=w.getBrowserTabModelSnapshot().ids;
      if(JSON.stringify(w.getBrowserTabClosePlan(anchor,'right').tabIds)!==JSON.stringify([...copies].reverse()))throw Error('Wrong native context plan');
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+anchor)).present);
      probe.run(p.getNativeWindowHandle(),'menu-close-tabs-to-right','radius.native-shell.tab.'+anchor);
      await wait(()=>JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(before.ids)&&added().length===2);
      if(w.getBrowserTabModelSnapshot().activeTabId!==before.activeTabId)throw Error('Context close forced anchor selection');
      if(dormant.some(id=>w.getBrowserTab(id)?.materialized))throw Error('Context close materialized unrelated tabs');
      const menu=JSON.parse(probe.run(p.getNativeWindowHandle(),'menu-result','')).menu;
      if(menu?.selected!=='close-tabs-to-right')throw Error('Context close bypassed AppKit menu');
      const find=menu=>menu.items.flatMap(item=>[item,...(item.submenu?find(item.submenu):[])]);
      const reopen=find(e.Menu.getApplicationMenu()).find(item=>item.label==='Reopen Closed Tab');
      for(let i=0;i<2;i++){reopen.click(reopen,w,{});await wait(()=>added().length===1-i);}
      await wait(()=>JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(initial));
      w.setBrowserTabHighlighted(before.activeTabId,true);
      await w.requestCloseBrowserTabsSession(copies,{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
      await wait(()=>JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(before.ids));
      return {hostBlocked:w.webContents.getURL()===''&&w.webContents.isLoadingMainFrame(),nativeMenu:true,undo:true,selectionPreserved:true,lazyPreserved:true};
    })()`)
    assert.deepEqual(report.headlessDerivedClose,{hostBlocked:true,nativeMenu:true,undo:true,selectionPreserved:true,lazyPreserved:true})

    // Registered workspace metadata is the durable rename substrate. The
    // label operation does not create/change a Git checkout.
    const renameWorkspace = join(home, 'worktrees', 'headless-rename')
    const renameMetadata = join(home, 'worktrees', 'worktrees.json')
    await mkdir(renameWorkspace, { recursive: true })
    await writeFile(renameMetadata, JSON.stringify([{ id: 'headless-rename-worktree', kind: 'worktree',
      rootPath: renameWorkspace, label: 'Original worktree label', createdAt: Date.now(), updatedAt: Date.now(), lastUsedAt: Date.now(),
      sourceProjectPath: actionWorkspace, worktree: { path: renameWorkspace, gitRoot: actionWorkspace,
        managedBy: 'radius', createdBy: 'radius', origin: 'user', status: 'ready' } }]))
    report.headlessGroupPolicy = await inspector.evaluate(`(async () => {
      const {w,p,probe}=globalThis.__headlessProduct;
      const wait=async(check)=>{for(let i=0;i<200;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw Error('Headless group policy timeout');};
      const before=w.getBrowserTabModelSnapshot();
      const copy=w.duplicateBrowserTab(before.activeTabId,{active:false});
      if(!copy)throw Error('Group policy fixture duplication failed');
      const tabControl='radius.native-shell.tab.'+copy.id;
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',tabControl)).present);
      await wait(()=>!w.getBrowserTab(copy.id).loading);
      probe.run(p.getNativeWindowHandle(),'menu-rename-tab',tabControl);
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.rename-tab.field')).present);
      probe.run(p.getNativeWindowHandle(),'type','Native saved tab name');
      probe.run(p.getNativeWindowHandle(),'local-key','enter');
      await wait(()=>w.getBrowserTabModelSnapshot().states.find(tab=>tab.id===copy.id)?.metadata?.radius?.tab?.titleOverride==='Native saved tab name');
      await wait(()=>!JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.rename-tab.field')).present);
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',tabControl)).label.includes('Native saved tab name'));
      probe.run(p.getNativeWindowHandle(),'menu-new-group-with-tab',tabControl);
      const group=await wait(()=>w.getBrowserTabModelSnapshot().groups.find(group=>group.tabIds?.includes(copy.id))
        ||w.getBrowserTabGroups().find(group=>group.tabIds.includes(copy.id)));
      const annotation=()=>JSON.parse(w.getBrowserTabModelSnapshot().groups.find(item=>item.id===group.id).metadataJson).radius.group;
      const alias=annotation().id;
      if(!alias)throw Error('Group policy did not commit a persistent alias');
      await wait(()=>w.getBrowserTabGroups().find(item=>item.id===group.id)?.title.startsWith('🌐 '));
      if(!w.webContents.isLoadingMainFrame()||w.webContents.getURL()!=='')throw Error('Automatic naming depended on the host document');
      const control='radius.native-shell.group.'+alias+'.toggle';
      const rename=async name=>{
        await wait(()=>!w.getBrowserTab(copy.id).loading&&JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',control)).present);
        probe.run(p.getNativeWindowHandle(),'menu-rename-group',control);
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'rename-inspect','')).present);
        probe.run(p.getNativeWindowHandle(),'rename-submit',name);
        await wait(()=>annotation().name===name&&w.getBrowserTabGroups().find(item=>item.id===group.id)?.title===name);
        await wait(()=>!JSON.parse(probe.run(p.getNativeWindowHandle(),'rename-inspect','')).present);
      };
      await rename('Native renamed group');
      for(const [action,pinned]of[['pin-group',true],['unpin-group',false]]){
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',control)).present);
        probe.run(p.getNativeWindowHandle(),'menu-'+action,control);
        await wait(()=>annotation().pinned===pinned);
        if(pinned){
          if(w.getBrowserTab(copy.id).pinned)throw Error('Group section pinning pinned its individual tab');
          await wait(()=>{
            const header=JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',control));
            const normal=JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+before.ids[0]));
            return header.present&&normal.present&&header.frameInWindow.y>normal.frameInWindow.y;
          });
        }
      }
      const originalMetadata=JSON.parse(w.getBrowserTabModelSnapshot().groups.find(item=>item.id===group.id).metadataJson);
      await new Promise(resolve=>{w.once('browser-tab-model-changed',resolve);w.updateBrowserTabGroup(group.id,{metadata:{...originalMetadata,
        radius:{...originalMetadata.radius,group:{...originalMetadata.radius.group,managed:true,kind:'project-chat',
          projectId:'project:'+encodeURIComponent(${JSON.stringify(actionWorkspace)}),workspaceKind:'project'}}}});});
      await rename('Native project label');
      const worktreeModel=w.getBrowserTabModelSnapshot(),originalTabMetadata=worktreeModel.states.find(tab=>tab.id===copy.id).metadata;
      const worktreePath=${JSON.stringify(renameWorkspace)};
      const metadata={radius:{tabExtras:{projectPath:worktreePath,projectLabel:'Original worktree label',
        persistenceRootPath:worktreePath,workspaceKind:'worktree',workspaceId:'headless-rename-worktree',sourceProjectPath:${JSON.stringify(actionWorkspace)}}}};
      const prepared=w.applyBrowserTabModelTransaction({expectedRevision:worktreeModel.revision,operations:[
        {type:'setTabMetadata',wcId:copy.id,metadata},
        {type:'updateTabGroup',anchorWcId:copy.id,groupId:group.id,metadata:{...originalMetadata,
          radius:{...originalMetadata.radius,group:{...originalMetadata.radius.group,managed:true,kind:'project-chat',
            projectId:'project:'+encodeURIComponent(worktreePath),workspaceKind:'worktree'}}}},
      ]});
      if(!prepared.success)throw Error('Worktree rename fixture failed: '+prepared.error);
      await rename('Native durable worktree label');
      const renamedTab=w.getBrowserTabModelSnapshot().states.find(tab=>tab.id===copy.id);
      if(renamedTab.metadata?.radius?.tabExtras?.projectLabel!=='Native durable worktree label')throw Error('Worktree rename lost native tab metadata');
      const reset=w.applyBrowserTabModelTransaction({expectedRevision:w.getBrowserTabModelSnapshot().revision,
        operations:[{type:'setTabMetadata',wcId:copy.id,metadata:originalTabMetadata??{}}]});
      if(!reset.success)throw Error('Worktree rename fixture cleanup failed');
      await new Promise(resolve=>{w.once('browser-tab-model-changed',resolve);w.updateBrowserTabGroup(group.id,{metadata:originalMetadata});});
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',control)).present);
      probe.run(p.getNativeWindowHandle(),'menu-ungroup-group',control);
      await wait(()=>!w.getBrowserTabGroups().some(item=>item.id===group.id));
      if(!w.getBrowserTab(copy.id))throw Error('Ungroup closed its tab');
      w.setBrowserTabHighlighted(before.activeTabId,true);
      await w.requestCloseBrowserTabsSession([copy.id],{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
      await wait(()=>JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(before.ids));
      return {hostBlocked:w.webContents.getURL()===''&&w.webContents.isLoadingMainFrame(),automaticNaming:true,tabRenamed:true,created:true,renamed:true,projectRenamed:true,worktreeRenamed:true,pinned:true,unpinned:true,ungroupedWithoutClosing:true};
    })()`)
    assert.deepEqual(report.headlessGroupPolicy,{hostBlocked:true,automaticNaming:true,tabRenamed:true,created:true,renamed:true,projectRenamed:true,worktreeRenamed:true,pinned:true,unpinned:true,ungroupedWithoutClosing:true})
    report.headlessWorktreeCreation = await inspector.evaluate(`(async () => {
      const {w,p,probe}=globalThis.__headlessProduct;
      const source=${JSON.stringify(worktreeSource)},before=w.getBrowserTabModelSnapshot(),created=[];
      const seed=w.duplicateBrowserTab(before.activeTabId,{active:false}),group=w.groupBrowserTabs([seed.id]);
      const snapshot=w.getBrowserTabModelSnapshot();
      const prepared=w.applyBrowserTabModelTransaction({expectedRevision:snapshot.revision,operations:[
        {type:'setTabMetadata',wcId:seed.id,metadata:{radius:{tabExtras:{projectPath:source,projectLabel:'Native Source',
          persistenceRootPath:source,workspaceKind:'project',profileId:'default'}}}},
        {type:'updateTabGroup',anchorWcId:seed.id,groupId:group.id,title:'Native Source',metadata:{radius:{group:{id:'native-worktree-source',
          name:'Native Source',kind:'project-chat',projectId:'project:'+encodeURIComponent(source),workspaceKind:'project',pinned:true}}}},
        {type:'moveTabGroup',groupId:group.id,toIndex:snapshot.states.filter(tab=>tab.pinned).length},
      ]});
      if(!prepared.success)throw Error(prepared.error);
      const nativeCreate=w.createPlacedBrowserTab,calls=[];let retained=false;
      const wait=async check=>{for(let i=0;i<500;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}
        throw Error('Headless worktree settlement timeout: '+JSON.stringify(w.getBrowserTabModelSnapshot()));};
      try{
        const control='radius.native-shell.group.native-worktree-source.project-menu';
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',control)).present);
        w.createPlacedBrowserTab=options=>{calls.push(options);const result=nativeCreate.call(w,options);created.push(result.webContentsHandleId);return result;};
        probe.run(p.getNativeWindowHandle(),'menu-create-worktree',control);
        const tab=await wait(()=>w.getBrowserTabModelSnapshot().states.find(tab=>tab.metadata?.radius?.tabExtras?.sourceProjectPath===source
          &&tab.metadata.radius.tabExtras.worktreeStatus==='ready'));
        const extras=tab.metadata.radius.tabExtras;
        if(calls.length!==1||!calls[0].placement?.newGroup||calls[0].metadata?.radius?.tabExtras?.workspaceId!==extras.workspaceId)
          throw Error('Worktree did not create its scoped native group/tab atomically');
        if(!extras.workspaceId||extras.projectPath===source||tab.groupId<=0)throw Error('Worktree has no durable native identity');
        if(!w.webContents.isLoadingMainFrame()||w.webContents.getURL()!=='')throw Error('Worktree creation required the host document');
        retained=true;
        return {hostBlocked:true,nativeSection:true,atomicBirth:true,durableSettlement:true,workspaceId:extras.workspaceId,
          rootPath:extras.projectPath,tabId:tab.id,beforeIds:before.ids};
      }finally{
        w.createPlacedBrowserTab=nativeCreate;
        w.selectBrowserTab({kind:'tab',tabId:before.activeTabId});
        await w.requestCloseBrowserTabsSession([seed.id,...(retained?[]:created)],{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
        if(w.getBrowserTabGroups().some(item=>item.id===group.id))w.deleteBrowserTabGroup(group.id);
      }
    })()`)
    assert.equal(report.headlessWorktreeCreation.hostBlocked, true)
    assert.equal(report.headlessWorktreeCreation.atomicBirth, true)
    assert.equal(execFileSync('git', ['-C', report.headlessWorktreeCreation.rootPath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      execFileSync('git', ['-C', worktreeSource, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim())
    report.headlessWorktreeDeletion = await inspector.evaluate(`(async () => {
      const {e,w}=globalThis.__headlessProduct,created=${JSON.stringify(report.headlessWorktreeCreation)};
      const tab=w.getBrowserTab(created.tabId),close=w.requestCloseBrowserTabsSession,send=w.webContents.send,calls=[];
      if(!tab?.webContents)throw Error('Worktree deletion has no live native tab');
      const ledger=tab.webContents.session,beforeUndo=ledger.getBrowserRecentlyClosedEntries().tabs.map(entry=>entry.id);
      let rendererCloseRequests=0;
      w.requestCloseBrowserTabsSession=function(ids,options,...args){calls.push({ids,options});return close.call(this,ids,options,...args);};
      w.webContents.send=function(channel,...args){if(channel==='browser-shell:worktrees:close-tabs')rendererCloseRequests++;return send.call(this,channel,...args);};
      try{
        const response=await e.ipcMain._invokeHandlers.get('browser-shell:worktrees:delete')(
          {sender:w.webContents,senderFrame:w.webContents.mainFrame},{workspaceId:created.workspaceId,rootPath:created.rootPath});
        if(!response.success)throw Error('Isolated worktree deletion failed: '+JSON.stringify(response));
        if(calls.length!==1||JSON.stringify(calls[0].ids)!==JSON.stringify([created.tabId])
          ||JSON.stringify(calls[0].options.captureTabIds)!=='[]'||rendererCloseRequests)throw Error('Worktree close was not main-owned and undo-free');
        if(JSON.stringify(w.getBrowserTabModelSnapshot().ids)!==JSON.stringify(created.beforeIds))throw Error('Worktree deletion changed unrelated tabs');
        if(JSON.stringify(ledger.getBrowserRecentlyClosedEntries().tabs.map(entry=>entry.id))!==JSON.stringify(beforeUndo))throw Error('Deleted worktree entered tab undo');
        if(process.mainModule.require('node:fs').existsSync(created.rootPath))throw Error('Deleted checkout still exists');
        if(!w.webContents.isLoadingMainFrame()||w.webContents.getURL()!=='')throw Error('Worktree deletion required the host');
        return {hostBlocked:true,nativeClose:true,noRendererAck:true,noUndo:true,checkoutRemoved:true};
      }finally{w.requestCloseBrowserTabsSession=close;w.webContents.send=send;}
    })()`)
    assert.deepEqual(report.headlessWorktreeDeletion,{hostBlocked:true,nativeClose:true,noRendererAck:true,noUndo:true,checkoutRemoved:true})
    for (const path of [renameMetadata, renameMetadata + '.bak']) {
      assert.equal(JSON.parse(await readFile(path, 'utf8')).find(value => value.id === 'headless-rename-worktree')?.label,
        'Native durable worktree label', 'Both durable registry files must contain the main-owned rename')
    }

    report.headlessActions = await inspector.evaluate(`(async () => {
      const {e,w,p,probe}=globalThis.__headlessProduct;
      let stage='start';
      const wait=async(check)=>{for(let i=0;i<200;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}
        throw Error('Headless Actions timeout at '+stage+': '+probe.run(p.getNativeWindowHandle(),'tree',''));};
      const before=w.getBrowserTabModelSnapshot(),anchor=w.getBrowserTab(before.activeTabId);
      const tree=()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'tree','')).tree;
      const rows=node=>[node,...(node.children??[]).flatMap(rows)];
      const row=match=>rows(tree()).find(node=>!node.hidden&&match(node.identifier))?.identifier;
      const showActions=async()=>{
        probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.new-tab');
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.omnibar.input')).present);
        probe.run(p.getNativeWindowHandle(),'local-key','tab');
        await wait(()=>row(id=>id.endsWith(':command:custom.headless-acceptance')));
      };
      stage='custom-action';await showActions();
      probe.run(p.getNativeWindowHandle(),'click',row(id=>id.endsWith(':command:custom.headless-acceptance')));
      const custom=await wait(()=>w.getBrowserTabs().find(tab=>tab.url===${JSON.stringify(origin + '/page/actions')}));
      await wait(()=>custom.focused);
      stage='search-tabs';
      const menus=menu=>menu.items.flatMap(item=>[item,...(item.submenu?menus(item.submenu):[])]);
      const search=menus(e.Menu.getApplicationMenu()).find(item=>item.label==='Search Tabs');
      if(!search)throw Error('Search Tabs application command is missing');
      probe.run(p.getNativeWindowHandle(),'key-window','');search.click(search,w,{});
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.omnibar.input')).present);
      probe.run(p.getNativeWindowHandle(),'type',anchor.url);
      const selected=await wait(()=>row(id=>id.includes(':tab-search:')&&id.endsWith(':select:'+anchor.id)));
      probe.run(p.getNativeWindowHandle(),'click',selected);
      await wait(()=>w.getBrowserTabModelSnapshot().activeTabId===anchor.id&&w.getBrowserTab(anchor.id).focused);
      stage='file-picker';
      const copy=w.duplicateBrowserTab(anchor.id,{active:false}),group=w.groupBrowserTabs([copy.id]);
      w.updateBrowserTabGroup(group.id,{title:'Action workspace',metadata:{radius:{group:{id:'headless-actions-project',
        name:'Action workspace',createdAt:1,kind:'project-chat',projectId:'project:'+encodeURIComponent(${JSON.stringify(actionWorkspace)}),workspaceKind:'project'}}}});
      await showActions();
      probe.run(p.getNativeWindowHandle(),'click',await wait(()=>row(id=>id.endsWith(':command:files.picker'))));
      const workspaceRow=await wait(()=>row(id=>id.endsWith(':files:workspace:'+encodeURIComponent(${JSON.stringify(actionWorkspace)}))));
      probe.run(p.getNativeWindowHandle(),'click',workspaceRow);
      probe.run(p.getNativeWindowHandle(),'type','main:12:3');
      const fileRow=await wait(()=>row(id=>id.includes(':files:')&&id.endsWith(encodeURIComponent(${JSON.stringify(join(actionWorkspace, 'main.ts'))}))));
      probe.run(p.getNativeWindowHandle(),'click',fileRow);
      const opened=await wait(()=>w.getBrowserTabs().find(tab=>!before.ids.includes(tab.id)&&tab.id!==copy.id&&tab.id!==custom.id));
      await wait(()=>opened.focused);
      const observed=w.getBrowserTabModelSnapshot().states.find(tab=>tab.id===opened.id);
      if(observed.groupId!==group.id||observed.metadata?.radius?.tabExtras?.projectPath!==${JSON.stringify(actionWorkspace)})throw Error('File creation lost native project membership');
      if(!opened.url.includes(encodeURIComponent(${JSON.stringify(join(actionWorkspace, 'main.ts'))})))throw Error('File tab did not navigate to its selected file');
      stage='cleanup';w.setBrowserTabHighlighted(before.activeTabId,true);
      await w.requestCloseBrowserTabsSession([custom.id,copy.id,opened.id],{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
      if(w.getBrowserTabGroups().some(item=>item.id===group.id))w.deleteBrowserTabGroup(group.id);
      await wait(()=>JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(before.ids));
      return {hostBlocked:w.webContents.getURL()===''&&w.webContents.isLoadingMainFrame(),custom:true,tabSearch:true,projectFiles:true,nativeFocus:true};
    })()`)
    assert.deepEqual(report.headlessActions,{hostBlocked:true,custom:true,tabSearch:true,projectFiles:true,nativeFocus:true})

    report.splitCommands = [await exerciseSplitCommands('host-blocked')]
    report.transfers = [await exerciseTransfers('host-blocked')]
    assert.equal(report.splitCommands[0].hostBlocked,true)

    report.headlessGroupClose = await inspector.evaluate(`(async () => {
      const {e,w,p,probe}=globalThis.__headlessProduct;
      const wait=async(check)=>{for(let i=0;i<200;i++){if(await check())return;await new Promise(r=>setTimeout(r,20));}throw Error('Headless group close timeout');};
      const before=w.getBrowserTabModelSnapshot(),source=w.getBrowserTab(before.activeTabId);
      const ledger=source.webContents.session,prior=new Set(ledger.getBrowserRecentlyClosedEntries().tabs.map(entry=>entry.id));
      const added=()=>ledger.getBrowserRecentlyClosedEntries().tabs.filter(entry=>!prior.has(entry.id));
      const copies=[0,1,2,3].map(i=>w.duplicateBrowserTab(source.id,{active:false,index:before.ids.length+i}).id);
      const group=w.groupBrowserTabs(copies.slice(0,2));
      if(!group)throw Error('Native group creation failed');
      const initial=w.getBrowserTabModelSnapshot().ids;
      if(JSON.stringify(w.getBrowserTabGroupClosePlan(group.id,'right').tabIds)!==JSON.stringify(copies.slice(2).reverse()))throw Error('Wrong group close plan');
      const control='radius.native-shell.group.native-'+group.id+'.toggle';
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',control)).present);
      probe.run(p.getNativeWindowHandle(),'menu-close-tabs-to-right',control);
      await wait(()=>copies.slice(2).every(id=>!w.getBrowserTab(id))&&added().length===2);
      if(w.getBrowserTabModelSnapshot().activeTabId!==before.activeTabId)throw Error('Group close changed retained selection');
      const menu=JSON.parse(probe.run(p.getNativeWindowHandle(),'menu-result','')).menu;
      if(menu?.selected!=='close-tabs-to-right')throw Error('Group close bypassed AppKit menu');
      const find=menu=>menu.items.flatMap(item=>[item,...(item.submenu?find(item.submenu):[])]);
      const reopen=find(e.Menu.getApplicationMenu()).find(item=>item.label==='Reopen Closed Tab');
      for(let i=0;i<2;i++){reopen.click(reopen,w,{});await wait(()=>added().length===1-i);}
      await wait(()=>JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(initial));
      w.setBrowserTabHighlighted(before.activeTabId,true);
      await w.requestCloseBrowserTabsSession(copies,{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
      await wait(()=>JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(before.ids));
      return {hostBlocked:w.webContents.getURL()===''&&w.webContents.isLoadingMainFrame(),nativeMenu:true,undo:true,selectionPreserved:true};
    })()`)
    assert.deepEqual(report.headlessGroupClose,{hostBlocked:true,nativeMenu:true,undo:true,selectionPreserved:true})

    report.headlessGroupDelete = await inspector.evaluate(`(async () => {
      const {e,w,p,probe}=globalThis.__headlessProduct;
      const wait=async(check)=>{for(let i=0;i<200;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw Error('Headless group delete timeout');};
      const before=w.getBrowserTabModelSnapshot(),source=w.getBrowserTab(before.activeTabId);
      const ledger=source.webContents.session,prior=new Set(ledger.getBrowserRecentlyClosedEntries().tabGroups.map(entry=>entry.id));
      const priorTabs=ledger.getBrowserRecentlyClosedEntries().tabs.map(entry=>entry.id);
      const added=()=>ledger.getBrowserRecentlyClosedEntries().tabGroups.filter(entry=>!prior.has(entry.id));
      const copies=[0,1].map(i=>w.duplicateBrowserTab(source.id,{active:false,index:before.ids.length+i}).id);
      const group=w.groupBrowserTabs(copies);
      const metadata={radius:{group:{id:'delete-undo',name:'Delete and undo',createdAt:1}},opaque:{kept:true}};
      w.updateBrowserTabGroup(group.id,{title:'Delete and undo',collapsed:true,metadata});
      const initialModel=w.getBrowserTabModelSnapshot(),initial=initialModel.ids;
      const nativeMetadata=initialModel.groups.find(value=>value.id===group.id).metadataJson;
      if(JSON.parse(nativeMetadata).opaque?.kept!==true)throw Error('Group fixture metadata was not committed');
      const control='radius.native-shell.group.delete-undo.toggle';
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',control)).present);
      probe.run(p.getNativeWindowHandle(),'menu-delete-group',control);
      await wait(()=>copies.every(id=>!w.getBrowserTab(id))&&added().length===1);
      if(w.getBrowserTabGroups().some(value=>value.id===group.id))throw Error('Deleted group survived');
      const menu=JSON.parse(probe.run(p.getNativeWindowHandle(),'menu-result','')).menu;
      if(menu?.selected!=='delete-group')throw Error('Group delete bypassed AppKit menu');
      const saved=JSON.parse(added()[0].nativeSessionJSON);
      if(saved.window.groups[0].metadataJSON!==nativeMetadata)throw Error('Group undo changed opaque native metadata');
      if(saved.window.groups[0].title!=='Delete and undo')throw Error('Group undo lost native title');
      if(JSON.stringify(ledger.getBrowserRecentlyClosedEntries().tabs.map(entry=>entry.id))!==JSON.stringify(priorTabs))throw Error('Group close double-recorded individual tabs');
      if(saved.window.tabs.some(tab=>!tab.navigationHistory?.entries.length))throw Error('Group undo lost native history');
      const find=menu=>menu.items.flatMap(item=>[item,...(item.submenu?find(item.submenu):[])]);
      const reopen=find(e.Menu.getApplicationMenu()).find(item=>item.label==='Reopen Closed Tab');
      reopen.click(reopen,w,{});
      await wait(()=>added().length===0&&JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(initial));
      const restored=w.getBrowserTabGroups().find(value=>copies.every(id=>value.tabIds.includes(id)));
      if(!restored||!restored.collapsed)throw Error('Native grouped undo did not restore the group');
      w.setBrowserTabHighlighted(before.activeTabId,true);
      const cleanup=w.getBrowserTabGroupClosePlan(restored.id,'members');
      await w.requestCloseBrowserTabsSession(cleanup.tabIds,{...cleanup,closeGroupId:restored.id,captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
      await wait(()=>JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(before.ids));
      return {hostBlocked:w.webContents.getURL()===''&&w.webContents.isLoadingMainFrame(),nativeMenu:true,groupedUndo:true,history:true,opaqueMetadata:true,noDuplicateEntries:true};
    })()`)
    assert.deepEqual(report.headlessGroupDelete,{hostBlocked:true,nativeMenu:true,groupedUndo:true,history:true,opaqueMetadata:true,noDuplicateEntries:true})

    report.headlessClear = await inspector.evaluate(`(async () => {
      const {e,w,p,probe}=globalThis.__headlessProduct;
      const progress=globalThis.__headlessClearProgress={phase:'create'};
      const wait=async(check)=>{for(let i=0;i<200;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw Error('Headless clear-tabs timeout');};
      const before=w.getBrowserTabModelSnapshot();
      const source=w.getBrowserTab(before.activeTabId),ledger=source.webContents.session;
      const prior=new Set(ledger.getBrowserRecentlyClosedEntries().tabs.map(entry=>entry.id));
      const added=()=>ledger.getBrowserRecentlyClosedEntries().tabs.filter(entry=>!prior.has(entry.id));
      const pins=new Set(before.states.filter(tab=>tab.pinned).map(tab=>tab.id));
      for(const id of before.ids)if(!pins.has(id))w.setBrowserTabPinned(id,true);
      const copies=[0,1,2].map(i=>w.duplicateBrowserTab(before.activeTabId,{active:false,pinned:i===0,index:before.ids.length+i}).id);
      const protectedGroup=w.groupBrowserTabs([copies[1]]),freeGroup=w.groupBrowserTabs([copies[2]]);
      if(!protectedGroup||!freeGroup)throw Error('Clear-tabs group fixture failed');
      w.updateBrowserTabGroup(protectedGroup.id,{metadata:{radius:{group:{id:'clear-protected',name:'Protected',createdAt:1,pinned:true}}}});
      w.updateBrowserTabGroup(freeGroup.id,{metadata:{radius:{group:{id:'clear-free',name:'Clearable',createdAt:1,pinned:false}}}});
      const control='radius.native-shell.clear-tabs';
      progress.phase='clear';progress.copies=copies;
      // The old Clear button may still exist while this synchronous native
      // fixture is being published. Wait for the new group's actual chrome.
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.group.clear-free.toggle')).present);
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',control)).enabled);
      probe.run(p.getNativeWindowHandle(),'press',control);
      await wait(()=>!w.getBrowserTab(copies[2])&&added().length===1);
      if(![...before.ids,copies[0],copies[1]].every(id=>w.getBrowserTab(id)))throw Error('Clear-tabs removed a protected tab');
      progress.phase='undo';
      const items=menu=>menu.items.flatMap(item=>[item,...(item.submenu?items(item.submenu):[])]);
      const reopen=items(e.Menu.getApplicationMenu()).find(item=>item.label==='Reopen Closed Tab');
      if(!reopen)throw Error('Missing production undo menu');
      probe.run(p.getNativeWindowHandle(),'key-window','');
      reopen.click(reopen,p,{triggeredByAccelerator:false});
      await wait(()=>w.getBrowserTab(copies[2])&&added().length===0);
      progress.phase='cleanup';
      w.setBrowserTabHighlighted(before.activeTabId,true);
      await w.requestCloseBrowserTabsSession(copies,{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
      for(const id of [...before.ids].reverse())if(!pins.has(id))w.setBrowserTabPinned(id,false);
      for(const id of [protectedGroup.id,freeGroup.id])w.deleteBrowserTabGroup(id);
      await wait(()=>JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(before.ids));
      if(JSON.stringify(w.getBrowserTabModelSnapshot().groups.map(group=>group.id).sort())!==JSON.stringify(before.groups.map(group=>group.id).sort()))throw Error('Clear-tabs fixture stranded a group');
      progress.phase='complete';
      return {hostBlocked:w.webContents.getURL()===''&&w.webContents.isLoadingMainFrame(),nativeButton:true,pinsRetained:true,pinnedGroupRetained:true,undo:true};
    })()`)
    assert.deepEqual(report.headlessClear,{hostBlocked:true,nativeButton:true,pinsRetained:true,pinnedGroupRetained:true,undo:true})

    report.undo = await inspector.evaluate(`(async () => {
      const {e,w,p,probe}=globalThis.__headlessProduct;
      const wait=async(check)=>{for(let i=0;i<200;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,25));}throw Error('Native undo timeout');};
      const before=w.getBrowserTabModelSnapshot().ids;
      probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.new-tab');
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.omnibar.suggestion.window:action:new-chat')).present);
      probe.run(p.getNativeWindowHandle(),'click','radius.omnibar.suggestion.window:action:new-chat');
      const tab=await wait(()=>w.getBrowserTabs().find(tab=>!before.includes(tab.id)));
      const guest=tab.webContents, ledger=guest.session;
      await guest.loadURL(${JSON.stringify(origin + '/page/undo-one')});
      await guest.loadURL(${JSON.stringify(origin + '/page/undo-two')});
      await guest.executeJavaScript('window.undoMarker="retained DOM";document.getElementById("probe").value="undo draft";true');
      const history=guest.navigationHistory.getAllEntries().map(({url,title})=>({url,title}));
      const close=async()=>{
        await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+tab.id)).present);
        probe.run(p.getNativeWindowHandle(),'close','radius.native-shell.tab.'+tab.id);
        await wait(()=>!w.getBrowserTabModelSnapshot().ids.includes(tab.id));
        return await wait(()=>ledger.getBrowserRecentlyClosedEntries().tabs.find(entry=>entry.nativeSessionJSON && JSON.parse(entry.nativeSessionJSON).window.tabs[0].browserTabId===tab.id));
      };
      const closed=await close();
      const find=menu=>menu.items.flatMap(item=>[item,...(item.submenu?find(item.submenu):[])]);
      const reopen=find(e.Menu.getApplicationMenu()).find(item=>item.label==='Reopen Closed Tab');
      if(!reopen)throw Error('Missing production reopen menu');
      probe.run(p.getNativeWindowHandle(),'key-window','');
      reopen.click(reopen,p,{triggeredByAccelerator:false});
      await wait(()=>w.getBrowserTabModelSnapshot().ids.includes(tab.id));
      await wait(()=>!ledger.getBrowserRecentlyClosedEntries().tabs.some(entry=>entry.id===closed.id));
      const live=await guest.executeJavaScript('[window.undoMarker,document.getElementById("probe").value]');
      if(JSON.stringify(live)!==JSON.stringify(['retained DOM','undo draft']))throw Error('Live undo lost DOM');
      const forRestart=await close();
      return {tabId:tab.id,entryId:forRestart.id,history,live,hostURL:w.webContents.getURL(),hostLoading:w.webContents.isLoadingMainFrame()};
    })()`)
    assert.equal(report.undo.hostURL, '')
    assert.equal(report.undo.hostLoading, true)
    report.settingsRuntime.firstUse = await inspector.evaluate(`(async () => {
      const {e,w,p,probe}=globalThis.__headlessProduct;
      const wait=async(check)=>{for(let i=0;i<300;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw Error('Settings first-use timeout');};
      const inspect=()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'settings-inspect',''));
      if(inspect().present)throw Error('Settings opened before demand');
      const open=e.ipcMain._invokeHandlers.get('browser-shell:settings:open');
      await open({sender:w.webContents},{section:'general',sourceWindowId:w.id});
      const first=await wait(()=>{const value=inspect();return value.present&&value.pane==='general'&&value;});
      globalThis.__headlessSettingsCapture={windowNumber:first.windowNumber,frame:first.frame};
      const fs=process.mainModule.require('node:fs'),path=process.mainModule.require('node:path');
      const frames=path.join(${JSON.stringify(dir)},'settings-first-use');
      const child=process.mainModule.require('node:child_process').spawn(${JSON.stringify(join(dir, 'capture'))},
        [String(process.pid),process.env.CODEX_VIRTUAL_DISPLAY_ID,frames,String(first.windowNumber)],
        {stdio:['pipe','ignore','pipe'],env:{...process.env,RADIUS_CAPTURE_STATIC_FRAME:'1'}});
      let error='';child.stderr.on('data',value=>{error+=value;});
      const exited=new Promise((resolve,reject)=>{child.once('exit',code=>code===0?resolve():reject(Error(error)));child.once('error',reject);});
      try {await wait(()=>fs.existsSync(path.join(frames,'progress')));}
      finally {child.stdin.end('\\n');await exited;}
      const captured=JSON.parse(fs.readFileSync(path.join(frames,'frames.json'),'utf8'));
      if(!captured.length)throw Error('Settings never painted');
      probe.run(p.getNativeWindowHandle(),'settings-close','');
      await wait(()=>!inspect().present);
      await open({sender:w.webContents},{section:'profiles',sourceWindowId:w.id});
      const reopened=await wait(()=>{const value=inspect();return value.present&&value.pane==='profiles'&&value;});
      probe.run(p.getNativeWindowHandle(),'settings-close','');
      await wait(()=>!inspect().present);
      probe.run(p.getNativeWindowHandle(),'key-window','');
      if(w.webContents.getURL()!==''||!w.webContents.isLoadingMainFrame())throw Error('Settings required a host document');
      return {first,reopened,closed:true,hostBlocked:true,frames,capturedFrames:captured.length};
    })()`)
    report.settingsRuntime.loadedAfterDemand = (await inspector.scriptURLs()).some(url => settingsChunk.test(url))
    assert.equal(report.settingsRuntime.loadedAfterDemand, true)
    report.optionalBootImplementations.importFirstUse = await inspector.evaluate(`(async () => {
      const {e,w}=globalThis.__headlessProduct;
      const handler=e.ipcMain._invokeHandlers.get('browser-shell:profiles:import-browser:run');
      const list=e.ipcMain._invokeHandlers.get('browser-shell:profiles:list');
      const before=JSON.stringify((await list()).map(profile=>profile.id));
      let subframeRejected=false;
      try{await handler({sender:w.webContents,senderFrame:{}},{profiles:[]});}catch{ subframeRejected=true; }
      if(!subframeRejected)throw Error('A subframe initialized profile import');
      // Exercise the real orchestrator against an empty selection in this
      // isolated profile. Never read browser credentials or import user data.
      const result=await handler({sender:w.webContents,senderFrame:w.webContents.mainFrame},{profiles:[]});
      if(result.profiles.length||result.warnings.length)throw Error('Empty import changed the isolated profile');
      if(JSON.stringify((await list()).map(profile=>profile.id))!==before)throw Error('Empty import created a profile');
      return {subframeRejected:true,emptySelection:true,hostBlocked:w.webContents.getURL()===''&&w.webContents.isLoadingMainFrame()};
    })()`)
    assert((await inspector.scriptURLs()).some(url => /\/browser-import-orchestrator-[^/]+\.js$/.test(url)),
      'The first valid import demand must load its real orchestrator')
    const piModelsPath = join(home, 'pi-agent/models.json')
    await mkdir(join(home, 'pi-agent'), { recursive: true })
    await writeFile(piModelsPath, JSON.stringify({ providers: { 'azure-openai-responses': {
      baseUrl: 'https://headless.invalid/openai/v1', deploymentMap: { 'gpt-5.5': 'headless-deployment' },
    } } }))
    try {
      report.optionalBootImplementations.catalogFirstUse = await inspector.evaluate(`(() => {
        const {e,w}=globalThis.__headlessProduct;
        const preferences=e.ipcMain._invokeHandlers.get('browser-shell:settings:get-preferences')({sender:w.webContents});
        const model=preferences.piRuntimeModelOverrides?.['azure-openai-responses']?.find(model=>model.modelId==='gpt-5.5');
        if(!model||!model.thinking||!model.supportsImages||!model.description.includes('context'))throw Error('Mapped deployment lost installed catalog metadata');
        return {modelId:model.modelId,thinking:model.thinking,supportsImages:model.supportsImages};
      })()`)
      assert((await inspector.scriptURLs()).some(url => /\/pi-ai\/dist\/models(?:\.generated)?\.js$/.test(url)),
        'Mapped-deployment demand must load the real provider model catalog')
    } finally { await unlink(piModelsPath) }
    report.optionalBootImplementations.harnessFirstUse = await inspector.evaluate(`(async () => {
      const {e,w}=globalThis.__headlessProduct;
      const previous=process.env.INSPECTOR_AGENT_HARNESS;
      const open=e.ipcMain._invokeHandlers.get('browser-shell:agent-harness:recording-transport');
      try {
        delete process.env.INSPECTOR_AGENT_HARNESS;
        let denied=false;try{await open({sender:w.webContents});}catch{denied=true;}
        if(!denied)throw Error('Disabled recording transport was admitted');
        process.env.INSPECTOR_AGENT_HARNESS='1';
        const [first,second]=await Promise.all([open({sender:w.webContents}),open({sender:w.webContents})]);
        if(first.url!==second.url||first.token!==second.token)throw Error('Duplicate RPC startup');
        const unauthenticated=await fetch(first.url,{method:'POST',body:'{}'});
        if(unauthenticated.status!==401)throw Error('Unauthenticated RPC was admitted');
        const response=await fetch(first.url,{method:'POST',headers:{authorization:'Bearer '+first.token},
          body:JSON.stringify({id:'headless-first-use',method:'browser_active_target'})});
        const value=await response.json();
        if(value.id!=='headless-first-use'||value.result?.ok!==true||value.result.target!==null)throw Error('Real RPC dispatch failed');
        return {disabledDenied:denied,unauthenticatedStatus:unauthenticated.status,dispatched:true};
      } finally {
        if(previous===undefined)delete process.env.INSPECTOR_AGENT_HARNESS;else process.env.INSPECTOR_AGENT_HARNESS=previous;
      }
    })()`)
    assert((await inspector.scriptURLs()).some(url => /\/browser-harness-rpc-server-[^/]+\.js$/.test(url)),
      'First RPC demand must load the actual server and browser operations')
    const capture = await until(() => inspector.evaluate('globalThis.__headlessProduct.w.captureBrowserTabSession()'), 'settled native capture')
    const adapter = await build({ entryPoints: [join(root, 'src/main/features/tabs/native-session-snapshot.ts')],
      bundle: true, write: false, platform: 'node', format: 'esm', target: 'es2022', tsconfig: join(root, 'tsconfig.node.json') })
    const { nativeSessionSnapshot } = await import('data:text/javascript;base64,' + Buffer.from(adapter.outputFiles[0].text).toString('base64'))
    const historyLabels = history => ({ ...history, entries: history.entries.map(({ url, title }) => ({ url, ...(title ? { title } : {}) })) })
    const decoded = nativeSessionSnapshot(capture)
    assert.deepEqual(decoded.tabs.map(tab => tab.browserTabId), report.input.restoredIds)
    assert.deepEqual(historyLabels(decoded.tabs.find(tab => tab.browserTabId === report.input.lazyId).navigationHistory), lazyHistory)
    report.nativeCapture = { modelRevision: capture.modelRevision, layoutRevision: capture.layoutRevision,
      presentationRevision: capture.presentationRevision, decoded }
    report.closeTransactionsAvailable = await inspector.evaluate(`(() => {
      const {w} = globalThis.__headlessProduct;
      return typeof w.beginWindowCloseTransaction === 'function' && typeof w.cancelWindowCloseTransaction === 'function';
    })()`)
    assert.equal(report.closeTransactionsAvailable, true,
      'The selected fork binary is missing the native close transactions required by this Radius revision')
    await inspector.evaluate("setImmediate(() => process.mainModule.require('electron').app.quit()); true")
    inspector.close(); inspector = null
    report.exit = await Promise.race([exited, pause(15000).then(() => { throw Error('Graceful Radius quit timed out with host blocked') })])
    assert.deepEqual(report.exit, { code: 0, signal: null })
    const saved = JSON.parse(await readFile(sessionPath, 'utf8'))
    assert(!JSON.stringify(saved).includes('/page/private'), 'private content never enters the persistent profile')
    const savedWindow = saved.windows.find(window => window.tabs.some(tab => tab.browserTabId === report.input.activeId))
    assert(savedWindow, 'quit must save current stable browser identities without a renderer flush')
    assert.deepEqual(savedWindow.tabs.map(tab => tab.browserTabId), report.input.restoredIds)
    const active = savedWindow.tabs.find(tab => tab.id === savedWindow.activeTabId)
    assert.equal(active.browserTabId, report.input.activeId, 'native selection survives quit')
    assert.equal(active.url, origin + '/page/navigated', 'last committed navigation survives quit')
    assert.deepEqual(historyLabels(active.navigationHistory), report.input.navigationHistory)
    assert(active.navigationHistory.entries.every(entry => typeof entry.pageState === 'string' && entry.pageState.length > 0))
    assert.equal(active.metadata.opaque, 'second')
    const lazy = savedWindow.tabs.find(tab => tab.browserTabId === report.input.lazyId)
    assert.deepEqual(historyLabels(lazy.navigationHistory), lazyHistory)
    assert.deepEqual(lazy.metadata.opaque, { keep: ['lazy', 7] })
    assert(!pageRequests.includes('/page/lazy'), 'saving must not navigate or materialize an untouched lazy tab')
    const empty = savedWindow.groups.find(group => group.metadata?.radius?.group?.savedGroupId === 'saved-empty-project')
    assert(empty, 'the durable empty project group survives quit')
    assert.deepEqual(empty.tabIds, [])
    assert.deepEqual(empty.metadata, report.nativeCapture.decoded.groups.find(group => group.savedGroupId === 'saved-empty-project').metadata,
      'retain the complete accepted native metadata, including its persistent identity marker')
    assert.deepEqual(empty.metadata.opaque, emptyGroupMetadata.opaque)
    assert.deepEqual(empty.metadata.radius, { ...emptyGroupMetadata.radius,
      group: { ...emptyGroupMetadata.radius.group, pinned: false, sectionOrder: 0 } },
    'the completed native group drags persist their exact section policy without replacing opaque metadata')
    assert.equal(report.input.lazyMaterialized, false,
      'untouched lazy tab stays unmaterialized through startup and native commands: ' + JSON.stringify(report.input.stages))
    report.persistence = { stableIds: true, activeSelection: true, navigationHistory: true,
      lazyUnmaterialized: true, opaqueMetadata: true, emptyProjectGroup: true }
    // A real second product process, same profile, with the host still held.
    // Do not substitute the component restore fixture for this acceptance.
    mainLoaded = false; bootOutput = ''
    child = spawn(executable, [`--inspect=127.0.0.1:${inspectorPort}`, root, '--use-mock-keychain', '--disable-background-networking'],
      { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.on('data', observeBoot); child.stderr.on('data', observeBoot)
    child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false })
    exited = new Promise((done, fail) => { child.once('exit', (code, signal) => done({ code, signal })); child.once('error', fail) })
    await until(() => mainLoaded, 'restarted product main imports')
    const restartedTarget = await until(async () => (await (await globalThis.fetch(`http://127.0.0.1:${inspectorPort}/json/list`)).json())[0], 'restarted main inspector')
    inspector = new Inspector(restartedTarget.webSocketDebuggerUrl)
    report.restart = await until(() => inspector.evaluate(`(() => {
      const e=process.mainModule.require('electron');
      const w=e.BrowserWindow.getAllWindows().find(w=>w.getBrowserTabs?.().some(t=>t.id===${report.input.activeId}));
      if(!w || !w.webContents.isLoadingMainFrame()) return null;
      const model=w.getBrowserTabModelSnapshot(), tabs=w.getBrowserTabs();
      const active=w.getBrowserTab(model.activeTabId);
      if(!active?.webContents || active.webContents.isLoading() || !active.url.endsWith('/page/navigated')) return null;
      globalThis.__headlessRestart=w;
      return {ids:tabs.map(t=>t.id),activeId:model.activeTabId,hostLoading:w.webContents.isLoadingMainFrame(),
        hostUrl:w.webContents.getURL(),lazyMaterialized:w.getBrowserTab(${report.input.lazyId}).materialized,
        history:{activeIndex:active.webContents.navigationHistory.getActiveIndex(),entries:active.webContents.navigationHistory.getAllEntries().map(({url,title})=>({url,title}))}};
    })()`), 'native product restore after blocked-host quit')
    assert.deepEqual(report.restart.ids, report.input.restoredIds)
    assert.equal(report.restart.activeId, report.input.activeId)
    assert.equal(report.restart.lazyMaterialized, false)
    assert.equal(report.restart.hostLoading, true)
    assert.equal(report.restart.hostUrl, '')
    report.restart.worktreeRename = await inspector.evaluate(`(async () => {
      const e=process.mainModule.require('electron'),w=globalThis.__headlessRestart;
      const response=await e.ipcMain._invokeHandlers.get('browser-shell:worktrees:list')({sender:w.webContents,senderFrame:w.webContents.mainFrame});
      const workspace=response.worktrees.find(value=>value.id==='headless-rename-worktree');
      return {label:workspace?.label,rootPath:workspace?.rootPath};
    })()`)
    assert.deepEqual(report.restart.worktreeRename, { label: 'Native durable worktree label', rootPath: renameWorkspace })
    assert.deepEqual(report.restart.history, report.input.navigationHistory)
    assert(!pageRequests.includes('/page/lazy'), 'restart must not navigate an untouched lazy tab')
    report.groupCollapse.push(await exerciseGroupCollapse('process-restart'))
    // Preserve the old newest undo entry until the restart-undo assertion.
    // A real context-menu close intentionally creates a newer ledger entry.
    report.mainSelection.push(await exerciseMainSelection('process-restart', false))
    report.mainTabMoves.push(await exerciseMainTabMoves('process-restart'))
    report.mainGroupMoves.push(await exerciseMainGroupMoves('process-restart'))
    report.splitResize.push(await exerciseSplitResize('process-restart'))
    report.splitCommands.push(await exerciseSplitCommands('process-restart'))
    report.transfers.push(await exerciseTransfers('process-restart'))
    report.restartUndo = await inspector.evaluate(`(async () => {
      const e=process.mainModule.require('electron'),w=globalThis.__headlessRestart;
      const probe=process.mainModule.require(${JSON.stringify(join(dir, 'input.node'))});
      const p=e.BrowserWindow.getAllWindows().find(window=>window.isVisible());
      if(!p)throw Error('Restart has no native presentation window');
      const ledger=w.getBrowserTab(${report.input.activeId}).webContents.session;
      const entry=ledger.getBrowserRecentlyClosedEntries().tabs.find(entry=>entry.id===${JSON.stringify(report.undo.entryId)});
      if(!entry?.nativeSessionJSON)throw Error('Restart lost accepted-close native payload');
      const find=menu=>menu.items.flatMap(item=>[item,...(item.submenu?find(item.submenu):[])]);
      const reopen=find(e.Menu.getApplicationMenu()).find(item=>item.label==='Reopen Closed Tab');
      probe.run(p.getNativeWindowHandle(),'key-window','');
      reopen.click(reopen,p,{triggeredByAccelerator:false});
      const wait=async(check)=>{for(let i=0;i<200;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,25));}throw Error('Restart undo timeout');};
      const tab=await wait(()=>w.getBrowserTabs().find(tab=>tab.url.endsWith('/page/undo-two')));
      await wait(()=>!tab.webContents.isLoading() && tab.webContents.getTitle().includes('/page/undo-two'));
      await wait(()=>!ledger.getBrowserRecentlyClosedEntries().tabs.some(value=>value.id===entry.id));
      return {hostURL:w.webContents.getURL(),hostLoading:w.webContents.isLoadingMainFrame(),
        history:tab.webContents.navigationHistory.getAllEntries().map(({url,title})=>({url,title})),
        activeIndex:tab.webContents.navigationHistory.getActiveIndex()};
    })()`)
    assert.equal(report.restartUndo.hostURL, '')
    assert.equal(report.restartUndo.hostLoading, true)
    assert.deepEqual(report.restartUndo.history, report.undo.history)
    assert.equal(report.restartUndo.activeIndex, report.undo.history.length - 1)
    report.mainSelection.push(await exerciseMainSelection('process-restart-after-undo'))
    await inspector.evaluate(`(async () => {
      const progress=globalThis.__headlessAttachProgress={phase:'loading'};
      const e=process.mainModule.require('electron'),w=globalThis.__headlessRestart;
      const p=e.BrowserWindow.getAllWindows().find(window=>window.isVisible());
      const probe=process.mainModule.require(${JSON.stringify(join(dir, 'input.node'))});
      const before=w.getBrowserTabModelSnapshot().ids;
      const tab=w.getBrowserTabs().find(tab=>tab.url.endsWith('/page/undo-two'));
      const ledger=tab.webContents.session;
      const wait=async(check)=>{for(let i=0;i<200;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,25));}throw Error('Undo adapter timeout');};
      await w.loadURL(${JSON.stringify(origin + '/?headless-ready=1')});
      progress.phase='waiting-for-ui';
      await wait(()=>w.webContents.executeJavaScript('Boolean(document.querySelector("[data-native-browser-content-host]")) && Boolean(window.__browserShellBenchmark)'));
      // Freeze the real, already-attached UI document. A queued renderer
      // callback cannot execute the command while this debugger pause is held.
      progress.phase='pausing';
      await (${withPausedRenderer.toString()})(w.webContents, async () => {
        progress.phase='paused-group-collapse';
        const group=w.getBrowserTabModelSnapshot().groups.find(group=>group.metadataJson?.includes('saved-empty-project'));
        if(!group)throw Error('Attached UI lost the empty native group');
        const groupId=JSON.parse(group.metadataJson).radius.group.id;
        const control='radius.native-shell.group.'+groupId+'.toggle';
        for(let i=0;i<2;i++){
          await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect',control)).present);
          const before=w.getBrowserTabModelSnapshot();
          const collapsed=!before.groups.find(value=>value.id===group.id).collapsed;
          probe.run(p.getNativeWindowHandle(),'press',control);
          await wait(()=>w.getBrowserTabModelSnapshot().groups.find(value=>value.id===group.id)?.collapsed===collapsed);
          const after=w.getBrowserTabModelSnapshot();
          if(JSON.stringify(after.ids)!==JSON.stringify(before.ids)||after.activeTabId!==before.activeTabId
            ||JSON.stringify(after.layout)!==JSON.stringify(before.layout))throw Error('Paused-host collapse changed native topology');
        }
        progress.phase='resuming';
      });
      progress.phase='chat-demand';
      const chat=await w.webContents.executeJavaScript('window.browserShell.chatTurnActiveForConversation({conversationId:"headless-demand-probe"})');
      if(!chat.ok || chat.turnId!==null)throw Error('Demand-loaded chat IPC did not return an empty active-turn state');
      globalThis.__headlessStorage = await w.webContents.executeJavaScript(\`(async () => {
        const api=window.browserShell, now=Date.now();
        const identity={scopeId:'no-project:default:storage',sessionId:'headless-worker-chat',persistenceRootPath:'headless-worker-chat'};
        const entry={...identity,conversationId:identity.sessionId,label:'Headless worker history',profileId:'default',workspaceKind:'no-project',createdAt:now,updatedAt:now,lastUsedAt:now};
        await api.upsertChatConversations({conversations:[entry,{...entry,conversationId:'headless-foreign-chat',profileId:'other'}]});
        const state={messages:[{id:'worker-input',role:'user',parts:[{type:'text',text:'Durable worker history'}]}]};
        await api.saveChatHistory({...identity,state});
        const loaded=await api.loadChatHistory(identity), found=await api.lookupChatConversation({conversationId:entry.conversationId});
        if(JSON.stringify(loaded.messages)!==JSON.stringify(state.messages)||found?.label!==entry.label)throw Error('History worker IPC round trip failed');
        if(await api.lookupChatConversation({conversationId:'headless-foreign-chat'})!==null)throw Error('History worker leaked a foreign profile');
        let rejected=false;try{await api.visualizations.saveState({conversationId:entry.conversationId,artifactId:'a'.repeat(64)})}catch{rejected=true;}
        if(!rejected)throw Error('Worker accepted a visualization owned by no conversation');
        return {saved:true,loaded:true,profileIsolation:true,visualizationOwnership:true};
      })()\`);
      await wait(()=>{
        const labels=menu=>menu.items.flatMap(item=>[item.label,...(item.submenu?labels(item.submenu):[])]);
        return labels(e.Menu.getApplicationMenu()).includes('Headless worker history');
      });
      globalThis.__headlessStorage.recentMenu=true;
      await wait(async()=>JSON.stringify(await w.webContents.executeJavaScript('window.__browserShellBenchmark.snapshot().map(tab=>tab.tabId)'))===JSON.stringify(before));
      if(JSON.stringify(w.getBrowserTabModelSnapshot().ids)!==JSON.stringify(before))throw Error('React attachment mutated native tabs');
      const copied={tabId:await w.webContents.executeJavaScript('window.__browserShellBenchmark.duplicateTab('+tab.id+')')};
      const duplicate=w.getBrowserTab(copied.tabId);
      if(!duplicate)throw Error('Managed duplicate command lost its tab');
      if(JSON.stringify(duplicate.webContents.navigationHistory.getAllEntries().map(entry=>entry.url))!==JSON.stringify(tab.webContents.navigationHistory.getAllEntries().map(entry=>entry.url)))throw Error('Managed duplicate lost restored history');
      await wait(async()=>JSON.stringify(await w.webContents.executeJavaScript('window.__browserShellBenchmark.snapshot().map(tab=>tab.tabId)'))===JSON.stringify(w.getBrowserTabModelSnapshot().ids));
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+copied.tabId)).present);
      probe.run(p.getNativeWindowHandle(),'menu-close-tab','radius.native-shell.tab.'+copied.tabId);
      await wait(()=>!w.getBrowserTabModelSnapshot().ids.includes(copied.tabId));
      await wait(async()=>JSON.stringify(await w.webContents.executeJavaScript('window.__browserShellBenchmark.snapshot().map(tab=>tab.tabId)'))===JSON.stringify(before));
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+tab.id)).present);
      const originalDialog=e.dialog.showMessageBox;
      const managedClose=[];
      globalThis.__headlessManagedClose=managedClose;
      try {
        for(const mode of ['target','active']){
          const progress=globalThis.__headlessCloseProgress={mode,phase:'cancel',prompts:0};
          let allow=false,prompts=0;
          e.dialog.showMessageBox=async(_owner,options)=>{
            if(options?.message!=='Leave this page?')throw Error('Unexpected close prompt');
            prompts++;progress.prompts=prompts;return {response:allow?1:0,checkboxChecked:false};
          };
          w.setBrowserTabHighlighted(tab.id,true);
          await wait(()=>w.getBrowserTabModelSnapshot().activeTabId===tab.id);
          const guest=w.getBrowserTab(tab.id).webContents;
          await guest.executeJavaScript('window.onbeforeunload=()=>"unsaved";true',true);
          const initial=w.getBrowserTabModelSnapshot();
          const priorEntries=new Set(ledger.getBrowserRecentlyClosedEntries().tabs.map(entry=>entry.id));
          const addedEntries=()=>ledger.getBrowserRecentlyClosedEntries().tabs.filter(entry=>!priorEntries.has(entry.id));
          const matching=()=>ledger.getBrowserRecentlyClosedEntries().tabs.filter(entry=>entry.nativeSessionJSON&&JSON.parse(entry.nativeSessionJSON).window.tabs[0].browserTabId===tab.id);
          if(matching().length)throw Error('Unexpected preexisting undo for live tab');
          const command=mode==='target'?'window.__browserShellBenchmark.closeTabs(['+tab.id+'])':'window.__browserShellBenchmark.closeActiveTabs(1)';
          await w.webContents.executeJavaScript(command);
          const cancelled=w.getBrowserTabModelSnapshot();
          if(prompts!==1||JSON.stringify(cancelled.ids)!==JSON.stringify(initial.ids)
            ||cancelled.activeTabId!==initial.activeTabId||JSON.stringify(cancelled.layout)!==JSON.stringify(initial.layout)
            ||matching().length||addedEntries().length)throw Error('Managed cancelled close mutated native state or undo');
          allow=true;
          progress.phase='accept';
          if(mode==='active'){
            let acceptDialog;
            e.dialog.showMessageBox=async(_owner,options)=>{
              if(options?.message!=='Leave this page?')throw Error('Unexpected active close prompt');
              prompts++;progress.prompts=prompts;return new Promise(resolve=>{acceptDialog=resolve;});
            };
            const closing=w.webContents.executeJavaScript(command);
            void closing.catch(()=>{});
            await wait(()=>acceptDialog);
            await (${withPausedRenderer.toString()})(w.webContents, async () => {
              acceptDialog({response:1,checkboxChecked:false});
              await wait(()=>!w.getBrowserTabModelSnapshot().ids.includes(tab.id)&&matching().length===1);
            });
            await closing;
          }else await w.webContents.executeJavaScript(command);
          await wait(()=>!w.getBrowserTabModelSnapshot().ids.includes(tab.id));
          const entry=await wait(()=>matching()[0]);
          if(prompts!==2||matching().length!==1||addedEntries().length!==1||addedEntries()[0].id!==entry.id)throw Error('Managed close duplicated its prompt or undo');
          progress.phase='restore';
          await w.webContents.executeJavaScript('window.browserShell.runBrowserShortcut("tabs.reopen-closed",{source:"keyboard"})');
          await wait(()=>w.getBrowserTabModelSnapshot().ids.includes(tab.id));
          await wait(()=>!ledger.getBrowserRecentlyClosedEntries().tabs.some(value=>value.id===entry.id));
          await w.getBrowserTab(tab.id).webContents.executeJavaScript('window.onbeforeunload=null;true');
          await wait(async()=>JSON.stringify(await w.webContents.executeJavaScript('window.__browserShellBenchmark.snapshot().map(tab=>tab.tabId)'))===JSON.stringify(before));
          if(addedEntries().length)throw Error('Managed restore left a duplicate undo entry');
          managedClose.push({mode,prompts,cancelled:true,closed:true,restored:true,completedWhilePaused:mode==='active'});
          progress.phase='complete';
        }
      }finally{e.dialog.showMessageBox=originalDialog;}
      globalThis.__headlessManagedClose=managedClose;
      globalThis.__headlessAdapterContext={e,w,p,probe,before,tab,ledger};
      return true;
    })()`)
    report.managedProperties = await inspector.evaluate(`(async () => {
      const {w,tab}=globalThis.__headlessAdapterContext;
      const wait=async(check)=>{for(let i=0;i<200;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw Error('Managed property timeout');};
      const before=w.getBrowserTabModelSnapshot();
      const a=w.duplicateBrowserTab(tab.id,{active:true});
      const b=w.createPlacedBrowserTab({url:${JSON.stringify(origin + '/page/property-pane')},partition:'persist:profile-default',active:true,
        placement:{splitTabId:a.id,direction:'right'},expectedRevision:w.getBrowserTabModelSnapshot().revision});
      if(!a||!b)throw Error('Property fixture failed');
      const c=w.duplicateBrowserTab(tab.id,{active:false});
      if(!c)throw Error('Property destination fixture failed');
      const pair=[a.id,b.id],ids=[...pair,c.id],group=w.groupBrowserTabs([c.id]);
      const fold=()=>wait(async()=>JSON.stringify(await w.webContents.executeJavaScript('window.__browserShellBenchmark.snapshot().map(tab=>tab.tabId)'))===JSON.stringify(w.getBrowserTabModelSnapshot().ids));
      try {
        await wait(()=>ids.every(id=>!w.getBrowserTab(id).loading));await fold();
        await w.webContents.executeJavaScript('window.__browserShellBenchmark.setTabPinned('+b.id+',true,{index:0})');
        await wait(()=>pair.every(id=>w.getBrowserTab(id).pinned));await fold();
        if(JSON.stringify(w.getBrowserTabModelSnapshot().ids.slice(0,2))!==JSON.stringify(pair))throw Error('Managed split pin lost order');
        const join={targetGroup:{groupId:'native-'+group.id,tabIndex:0}};
        await w.webContents.executeJavaScript('window.__browserShellBenchmark.setTabPinned('+a.id+',false,'+JSON.stringify(join)+')');
        await wait(()=>pair.every(id=>!w.getBrowserTab(id).pinned&&w.getBrowserTab(id).groupId===group.id));await fold();
        for(const muted of [true,false]){
          if(!await w.webContents.executeJavaScript('window.__browserShellBenchmark.setTabMuted('+a.id+','+muted+')'))throw Error('Managed mute rejected');
          if(w.getBrowserTab(a.id).muted!==muted)throw Error('Managed mute receipt preceded native acceptance');
        }
        w.updateBrowserTabGroup(group.id,{title:'Managed collection',metadata:{radius:{group:{id:'managed-property-fixture',createdAt:1}}}});
        await wait(async()=>await w.webContents.executeJavaScript('window.__browserShellBenchmark.tabGroups().some(group=>group.tabIds.includes('+a.id+'))'));
        const layout=w.getBrowserTabModelSnapshot().layout;
        await w.webContents.executeJavaScript('window.__browserShellBenchmark.ungroupTab('+b.id+')');
        await wait(()=>pair.every(id=>w.getBrowserTab(id).groupId<=0));
        if(w.getBrowserTab(c.id).groupId!==group.id)throw Error('Managed ungroup removed an unrelated group member');
        if(JSON.stringify(w.getBrowserTabModelSnapshot().layout)!==JSON.stringify(layout))throw Error('Managed ungroup changed split or focus');
        const moveBefore=w.getBrowserTabModelSnapshot();
        await w.webContents.executeJavaScript('window.__browserShellBenchmark.moveTabToSidebarSlot(['+b.id+'],0,null,'+
          JSON.stringify({anchorTabId:c.id,anchorPosition:'after',expectedRevision:moveBefore.revision,targetPinned:false})+')');
        const moved=w.getBrowserTabModelSnapshot();
        if(moved.ids.indexOf(a.id)!==moved.ids.indexOf(c.id)+1||moved.ids.indexOf(b.id)!==moved.ids.indexOf(a.id)+1)throw Error('Managed sidebar move lost the collection');
        if(moved.activeTabId!==moveBefore.activeTabId||moved.layout.focusedCellId!==moveBefore.layout.focusedCellId)throw Error('Managed sidebar move changed focus');
        const source=w.groupBrowserTabs(pair);
        const section=w.applyBrowserTabModelTransaction({expectedRevision:w.getBrowserTabModelSnapshot().revision,operations:[
          {type:'updateTabGroup',anchorWcId:a.id,groupId:source.id,metadata:{radius:{group:{id:'managed-join-source',pinned:true}}}},
          {type:'moveTabGroup',groupId:source.id,toIndex:0},
        ]});
        if(!section.success)throw Error('Membership source section fixture failed');
        await fold();
        for(const pinned of [true,false]){
          const transaction=w.applyBrowserTabModelTransaction,plans=[];
          try{
            w.applyBrowserTabModelTransaction=plan=>{plans.push(plan);return transaction.call(w,plan);};
            if(!await w.webContents.executeJavaScript('window.__browserShellBenchmark.addTabToGroup('+b.id+',"managed-property-fixture",undefined,'+JSON.stringify({pinned})+')'))throw Error('Managed group join rejected');
          }finally{w.applyBrowserTabModelTransaction=transaction;}
          if(plans.length!==1||!plans[0].operations.some(op=>op.type==='moveTabGroup'))throw Error('Membership and group pin policy did not share one main transaction');
          if(!pair.every(id=>w.getBrowserTab(id).groupId===group.id&&!w.getBrowserTab(id).pinned))throw Error('Managed join lost native split membership');
          const after=w.getBrowserTabModelSnapshot();
          if(JSON.parse(after.groups.find(item=>item.id===group.id).metadataJson).radius.group.pinned!==pinned)throw Error('Managed join lost section policy');
          if(after.activeTabId!==moved.activeTabId||after.layout.focusedCellId!==moved.layout.focusedCellId)throw Error('Managed join changed focus');
          await fold();
        }
        const unchanged=w.getBrowserTabModelSnapshot(),transaction=w.applyBrowserTabModelTransaction;
        let rejectedAttempts=0;
        try{
          w.applyBrowserTabModelTransaction=()=>{rejectedAttempts++;return {success:false,error:'injected native membership rejection'};};
          if(await w.webContents.executeJavaScript('window.__browserShellBenchmark.addTabToGroup('+b.id+',"managed-property-fixture",undefined,{pinned:true})'))throw Error('Managed membership rejection was hidden');
        }finally{w.applyBrowserTabModelTransaction=transaction;}
        const afterRejection=w.getBrowserTabModelSnapshot();
        if(rejectedAttempts!==1||JSON.stringify(afterRejection)!==JSON.stringify(unchanged))throw Error('Rejected membership was replayed or repaired locally: '+JSON.stringify({rejectedAttempts,before:unchanged,after:afterRejection}));
        return {splitPinned:true,splitUnpinned:true,atomicGroupDrop:true,muted:true,unmuted:true,collectionUngrouped:true,layoutPreserved:true,mainSidebarMove:true,mainMembership:true,atomicSectionPolicy:true,membershipRejectionNotReplayed:true};
      } finally {
        w.selectBrowserTab({kind:'tab',tabId:before.activeTabId});
        await w.requestCloseBrowserTabsSession(ids,{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
        if(w.getBrowserTabGroups().some(item=>item.id===group.id))w.deleteBrowserTabGroup(group.id);
        await fold();
        if(JSON.stringify(w.getBrowserTabModelSnapshot().ids)!==JSON.stringify(before.ids))throw Error('Property cleanup changed unrelated tabs');
      }
    })()`)
    assert.deepEqual(report.managedProperties,{splitPinned:true,splitUnpinned:true,atomicGroupDrop:true,muted:true,unmuted:true,collectionUngrouped:true,layoutPreserved:true,mainSidebarMove:true,mainMembership:true,atomicSectionPolicy:true,membershipRejectionNotReplayed:true})
    report.managedOrdinaryGroup = await inspector.evaluate(`(async () => {
      const {w,tab}=globalThis.__headlessAdapterContext;
      const before=w.getBrowserTabModelSnapshot(),copy=w.duplicateBrowserTab(tab.id,{active:false});
      const transaction=w.applyBrowserTabModelTransaction,plans=[];
      const wait=async check=>{for(let i=0;i<200;i++){if(await check())return;await new Promise(r=>setTimeout(r,20));}throw Error('Ordinary group projection timeout');};
      const fold=()=>wait(async()=>JSON.stringify(await w.webContents.executeJavaScript('window.__browserShellBenchmark.snapshot().map(tab=>tab.tabId)'))===JSON.stringify(w.getBrowserTabModelSnapshot().ids));
      try{
        await fold();
        w.applyBrowserTabModelTransaction=plan=>{plans.push(plan);return transaction.call(w,plan);};
        const alias=await w.webContents.executeJavaScript('window.__browserShellBenchmark.createGroupWithTab('+copy.id+',{name:"Adapter named group",pinned:true})');
        if(typeof alias!=='string'||plans.length!==1||!plans[0].operations.some(op=>op.type==='groupTabs'))throw Error('Adapter created a group outside main');
        const group=w.getBrowserTabGroups().find(group=>group.tabIds.includes(copy.id));
        if(!group||group.title!=='Adapter named group')throw Error('Named adapter group lost identity or title');
        await fold();
        let attempts=0;
        w.applyBrowserTabModelTransaction=()=>{attempts++;return {success:false,error:'injected ordinary group rejection'};};
        const result=await w.webContents.executeJavaScript('window.__browserShellBenchmark.createGroupWithTab('+copy.id+',{name:"Rejected"})');
        if(result!==null||attempts!==1||w.getBrowserTab(copy.id).groupId!==group.id)throw Error('Ordinary group rejection was replayed or projected');
        return {mainOwned:true,pinnedPlacement:true,explicitName:true,rejectionNotReplayed:true};
      }finally{
        w.applyBrowserTabModelTransaction=transaction;
        await w.requestCloseBrowserTabsSession([copy.id],{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
        await fold();
        if(JSON.stringify(w.getBrowserTabModelSnapshot().ids)!==JSON.stringify(before.ids))throw Error('Ordinary group cleanup changed unrelated tabs');
      }
    })()`)
    assert.deepEqual(report.managedOrdinaryGroup,{mainOwned:true,pinnedPlacement:true,explicitName:true,rejectionNotReplayed:true})
    report.managedGroupCreation = await inspector.evaluate(`(async () => {
      const {w,tab}=globalThis.__headlessAdapterContext;
      const wait=async(check)=>{for(let i=0;i<200;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw Error('Managed grouped creation timeout');};
      const before=w.getBrowserTabModelSnapshot(),ids=[];
      const seed=w.duplicateBrowserTab(tab.id,{active:false});ids.push(seed.id);
      const group=w.groupBrowserTabs([seed.id]);
      const alias='main-group-create-fixture';
      const projectPath=${JSON.stringify(actionWorkspace)};
      w.updateBrowserTabGroup(group.id,{title:'Creation workspace',metadata:{opaque:'retained',radius:{group:{
        id:alias,kind:'project-chat',managed:true,workspaceKind:'project',projectId:'project:'+encodeURIComponent(projectPath),createdAt:1}}}});
      const fold=()=>wait(async()=>JSON.stringify(await w.webContents.executeJavaScript('window.__browserShellBenchmark.snapshot().map(tab=>tab.tabId)'))===JSON.stringify(w.getBrowserTabModelSnapshot().ids));
      const create=()=>w.webContents.executeJavaScript('window.__browserShellBenchmark.addTabToGroupRight('+JSON.stringify(alias)+')');
      try {
        await fold();
        const nativeCreate=w.createPlacedBrowserTab,calls=[];
        let created;
        try{w.createPlacedBrowserTab=options=>{calls.push(options);return nativeCreate.call(w,options);};created=await create();}
        finally{w.createPlacedBrowserTab=nativeCreate;}
        if(!Number.isSafeInteger(created)||created<=0)throw Error('Managed grouped creation returned no identity');
        ids.push(created);
        if(calls.length!==1||calls[0].placement.groupId!==group.id)throw Error('Grouped creation did not use one main native operation');
        const state=w.getBrowserTabModelSnapshot().states.find(state=>state.id===created);
        const extras=state?.metadata?.radius?.tabExtras;
        if(state?.groupId!==group.id||extras?.projectPath!==projectPath||extras?.persistenceRootPath!==projectPath||extras?.projectLabel!=='Creation workspace'||extras?.profileId!=='default')throw Error('Main grouped creation lost native workspace policy');
        if(extras.activeConversationId||extras.chatPageContext)throw Error('Grouped creation inherited source conversation data');
        await wait(()=>w.getBrowserTab(created)?.focused===true&&!w.getBrowserTab(created)?.loading);await fold();
        const stable=w.getBrowserTabModelSnapshot().ids;
        let attempts=0,rejected=false;
        try{w.createPlacedBrowserTab=()=>{attempts++;throw Error('injected grouped creation rejection');};await create();}
        catch{rejected=true;}finally{w.createPlacedBrowserTab=nativeCreate;}
        if(!rejected||attempts!==1||JSON.stringify(w.getBrowserTabModelSnapshot().ids)!==JSON.stringify(stable))throw Error('Grouped creation rejection was hidden or replayed');
        return {mainOwned:true,projectScopeAtBirth:true,oneNativeCreate:true,nativeFocus:true,rejectionNotReplayed:true};
      } finally {
        w.selectBrowserTab({kind:'tab',tabId:before.activeTabId});
        await w.requestCloseBrowserTabsSession(ids,{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
        if(w.getBrowserTabGroups().some(item=>item.id===group.id))w.deleteBrowserTabGroup(group.id);
        await fold();
        if(JSON.stringify(w.getBrowserTabModelSnapshot().ids)!==JSON.stringify(before.ids))throw Error('Grouped creation cleanup changed unrelated tabs');
      }
    })()`)
    assert.deepEqual(report.managedGroupCreation,{mainOwned:true,projectScopeAtBirth:true,oneNativeCreate:true,nativeFocus:true,rejectionNotReplayed:true})
    report.managedPlainCreation = await inspector.evaluate(`(async () => {
      const {w,p,probe}=globalThis.__headlessAdapterContext;
      const previousTrace=process.env.RADIUS_NATIVE_SHELL_TRACE;process.env.RADIUS_NATIVE_SHELL_TRACE='1';
      let stage='start';
      const wait=async(check)=>{for(let i=0;i<200;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw Error('Managed plain creation timeout at '+stage+': '+JSON.stringify({model:w.getBrowserTabModelSnapshot(),tree:probe.run(p.getNativeWindowHandle(),'tree','')}));};
      const before=w.getBrowserTabModelSnapshot(),ids=[];
      const fold=()=>wait(async()=>JSON.stringify(await w.webContents.executeJavaScript('window.__browserShellBenchmark.snapshot().map(tab=>tab.tabId)'))===JSON.stringify(w.getBrowserTabModelSnapshot().ids));
      const call=expression=>w.webContents.executeJavaScript('window.__browserShellBenchmark.'+expression);
      const inputPresent=()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.omnibar.input')).present;
      const dismiss=async()=>{if(inputPresent()){probe.run(p.getNativeWindowHandle(),'local-key','escape');await wait(()=>!inputPresent());}};
      const plain=w.createBrowserTab,placed=w.createPlacedBrowserTab,calls=[];
      try {
        w.createBrowserTab=options=>{calls.push({kind:'plain',options});return plain.call(w,options);};
        w.createPlacedBrowserTab=options=>{calls.push({kind:'placed',options});return placed.call(w,options);};
        stage='explicit-url';
        const first=await call('addTab('+JSON.stringify(${JSON.stringify(origin + '/page/plain-created')})+')');ids.push(first);
        if(!Number.isSafeInteger(first)||first<=0||calls.length!==1||calls[0].kind!=='plain')throw Error('Plain creation did not use one main native operation');
        await wait(()=>w.getBrowserTab(first)?.focused&&!w.getBrowserTab(first)?.loading);await fold();
        const state=w.getBrowserTabModelSnapshot().states.find(state=>state.id===first);
        if(state.groupId>0||state.metadata?.radius?.tabExtras?.profileId!=='default')throw Error('Plain creation lost trusted profile or inherited group: '+JSON.stringify({state,options:calls[0].options}));
        await w.getBrowserTab(first).webContents.executeJavaScript('document.getElementById("probe").focus()');
        probe.run(p.getNativeWindowHandle(),'type','main created page');
        await wait(()=>w.getBrowserTab(first).webContents.executeJavaScript('document.getElementById("probe").value==="main created page"'));
        stage='blank-address';
        const second=await call('addTab()');ids.push(second);
        if(!Number.isSafeInteger(second)||second<=0||calls.length!==2||calls[1].kind!=='plain')throw Error('Blank creation did not use one main native operation');
        await wait(()=>inputPresent()&&w.getBrowserTabModelSnapshot().activeTabId===second);
        const submitted=${JSON.stringify(origin + '/page/plain-address-submitted')};
        probe.run(p.getNativeWindowHandle(),'type',submitted);
        probe.run(p.getNativeWindowHandle(),'local-key','enter');
        await wait(()=>!inputPresent()&&w.getBrowserTab(second)?.url===submitted&&!w.getBrowserTab(second)?.loading);
        await fold();
        stage='right-address';
        const third=await call('addTabToRight('+first+')');ids.push(third);
        if(!Number.isSafeInteger(third)||third<=0||calls.length!==3||calls[2].kind!=='placed'||calls[2].options.placement.afterTabId!==first)throw Error('Right creation did not use one semantic native operation');
        await wait(()=>inputPresent()&&w.getBrowserTabModelSnapshot().activeTabId===third);
        const order=w.getBrowserTabModelSnapshot().ids;
        if(order.indexOf(third)!==order.indexOf(first)+1)throw Error('Right creation lost native placement');
        await dismiss();await fold();
        stage='rejected-create';
        const stable=w.getBrowserTabModelSnapshot().ids;let attempts=0,rejected=false;
        w.createBrowserTab=()=>{attempts++;throw Error('injected plain creation rejection');};
        try{await call('addTab()');}catch{rejected=true;}
        if(!rejected||attempts!==1||JSON.stringify(w.getBrowserTabModelSnapshot().ids)!==JSON.stringify(stable))throw Error('Plain creation rejection was hidden or replayed');
        return {mainOwned:true,profileAtBirth:true,oneNativeCreate:true,typedPageInput:true,addressFocus:true,typedAddressInput:true,rightPlacement:true,rejectionNotReplayed:true};
      } finally {
        w.createBrowserTab=plain;w.createPlacedBrowserTab=placed;
        if(previousTrace===undefined)delete process.env.RADIUS_NATIVE_SHELL_TRACE;else process.env.RADIUS_NATIVE_SHELL_TRACE=previousTrace;
        await dismiss();
        w.selectBrowserTab({kind:'tab',tabId:before.activeTabId});
        await w.requestCloseBrowserTabsSession(ids.filter(id=>Number.isSafeInteger(id)&&id>0),{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
        await fold();
        if(JSON.stringify(w.getBrowserTabModelSnapshot().ids)!==JSON.stringify(before.ids))throw Error('Plain creation cleanup changed unrelated tabs');
      }
    })()`)
    assert.deepEqual(report.managedPlainCreation,{mainOwned:true,profileAtBirth:true,oneNativeCreate:true,typedPageInput:true,addressFocus:true,typedAddressInput:true,rightPlacement:true,rejectionNotReplayed:true})
    report.managedWorkspaceCreation = await inspector.evaluate(`(async () => {
      const {w}=globalThis.__headlessAdapterContext;
      const before=w.getBrowserTabModelSnapshot(),ids=[],groups=new Set(),calls=[],create=w.createPlacedBrowserTab;
      const open=request=>w.webContents.executeJavaScript('window.__browserShellBenchmark.openWorkspaceTab('+JSON.stringify(request)+')');
      try {
        w.createPlacedBrowserTab=options=>{calls.push(options);return create.call(w,options);};
        const first=await open({projectPath:${JSON.stringify(genericWorkspace)},projectLabel:'Atomic workspace',activate:false});
        if(!first)throw Error('No workspace creation receipt');
        ids.push(first.tabId);groups.add(w.getBrowserTab(first.tabId).groupId);
        const born=w.getBrowserTabModelSnapshot().states.find(tab=>tab.id===first.tabId);
        if(calls.length!==1||!calls[0].placement?.newGroup||born.metadata?.radius?.tabExtras?.projectPath!==${JSON.stringify(genericWorkspace)}
          ||w.getBrowserTabModelSnapshot().activeTabId!==before.activeTabId)throw Error('Workspace creation did not use one native inactive birth');
        const second=await open({projectPath:${JSON.stringify(genericWorkspace)},projectLabel:'Atomic workspace',activate:false});
        ids.push(second.tabId);
        if(calls.length!==2||calls[1].placement?.groupId!==born.groupId||w.getBrowserTab(second.tabId).groupId!==born.groupId)throw Error('Existing workspace did not join its native group');
        let attempts=0,rejected=false;const stable=w.getBrowserTabModelSnapshot().ids;
        w.createPlacedBrowserTab=()=>{attempts++;throw Error('injected workspace creation rejection');};
        try{await open({projectPath:${JSON.stringify(genericWorkspace)},projectLabel:'Atomic workspace',activate:false});}catch{rejected=true;}
        if(!rejected||attempts!==1||JSON.stringify(w.getBrowserTabModelSnapshot().ids)!==JSON.stringify(stable))throw Error('Workspace creation rejection was replayed');
        return {mainOwned:true,atomicBirth:true,existingGroup:true,inactiveSelection:true,rejectionNotReplayed:true};
      } finally {
        w.createPlacedBrowserTab=create;
        await w.requestCloseBrowserTabsSession(ids,{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
        for(const id of groups)if(w.getBrowserTabGroups().some(group=>group.id===id))w.deleteBrowserTabGroup(id);
        if(JSON.stringify(w.getBrowserTabModelSnapshot().ids)!==JSON.stringify(before.ids))throw Error('Workspace creation cleanup changed unrelated tabs');
      }
    })()`)
    assert.deepEqual(report.managedWorkspaceCreation,{mainOwned:true,atomicBirth:true,existingGroup:true,inactiveSelection:true,rejectionNotReplayed:true})
    report.managedWorkspaceAttachment = await inspector.evaluate(`(async () => {
      const {w,tab}=globalThis.__headlessAdapterContext;
      let phase='prepare',projection=null;
      const wait=async(check)=>{for(let i=0;i<200;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw Error('Managed workspace attachment timeout: '+JSON.stringify({phase,projection,native:w.getBrowserTabModelSnapshot()}));};
      const before=w.getBrowserTabModelSnapshot(),ids=[],groups=new Set();
      const one=w.duplicateBrowserTab(tab.id,{active:false});ids.push(one.id);
      const two=w.createPlacedBrowserTab({url:${JSON.stringify(origin + '/page/workspace-peer')},partition:'persist:profile-default',active:false,
        placement:{splitTabId:one.id,direction:'right'},expectedRevision:w.getBrowserTabModelSnapshot().revision});ids.push(two.webContentsHandleId);
      const three=w.duplicateBrowserTab(tab.id,{active:false});ids.push(three.id);
      const fold=()=>wait(async()=>{projection=await w.webContents.executeJavaScript('window.__browserShellBenchmark.snapshot().map(tab=>tab.tabId)');return JSON.stringify(projection)===JSON.stringify(w.getBrowserTabModelSnapshot().ids);});
      const attach=(id,path,label='Main attachment')=>w.webContents.executeJavaScript('window.__browserShellBenchmark.attachProjectToNewtab('+JSON.stringify({browserTabId:id,projectPath:path,projectLabel:label})+')');
      const transaction=w.applyBrowserTabModelTransaction,plans=[];
      try {
        await wait(()=>ids.every(id=>!w.getBrowserTab(id)?.loading));await fold();
        w.applyBrowserTabModelTransaction=plan=>{plans.push(plan);return transaction.call(w,plan);};
        const split=w.getBrowserTabModelSnapshot().layout.slots.find(slot=>slot.root.kind==='split'&&slot.root.children.some(child=>child.tabId===one.id)).root;
        await attach(one.id,${JSON.stringify(actionWorkspace)});await fold();
        const groupId=w.getBrowserTab(one.id).groupId;groups.add(groupId);
        if(plans.length!==1||!plans[0].operations.some(op=>op.type==='groupTabs')||!plans[0].operations.some(op=>op.type==='setTabMetadata'))throw Error('Project attachment was not one main native transaction');
        if(w.getBrowserTab(two.webContentsHandleId).groupId!==groupId)throw Error('Project attachment split a native collection');
        let model=w.getBrowserTabModelSnapshot(),state=model.states.find(tab=>tab.id===one.id);
        if(state.metadata?.radius?.tabExtras?.projectPath!==${JSON.stringify(actionWorkspace)}||state.metadata.radius.tabExtras.profileId!=='default')throw Error('Project attachment lost native workspace/profile');
        if(JSON.stringify(model.layout.slots.find(slot=>slot.root.kind==='split'&&slot.root.children.some(child=>child.tabId===one.id)).root)!==JSON.stringify(split))throw Error('Project attachment replaced split topology');
        await attach(three.id,${JSON.stringify(actionWorkspace)});await fold();
        if(plans.length!==2||w.getBrowserTab(three.id).groupId!==groupId)throw Error('Project attachment failed to join its existing native group');
        await attach(three.id,${JSON.stringify(renameWorkspace)},'Stale adapter label');await fold();
        const worktree=w.getBrowserTabModelSnapshot().states.find(tab=>tab.id===three.id).metadata?.radius?.tabExtras;
        groups.add(w.getBrowserTab(three.id).groupId);
        if(plans.length!==3||worktree?.projectPath!==${JSON.stringify(renameWorkspace)}||worktree?.workspaceId!=='headless-rename-worktree'
          ||worktree?.workspaceKind!=='worktree'||worktree?.projectLabel!=='Native durable worktree label'||worktree?.worktreeStatus!=='ready')throw Error('Worktree attachment did not use the durable main registry: '+JSON.stringify({worktree,plans}));
        const beforeRejection=w.getBrowserTabModelSnapshot();let attempts=0,rejected=false;
        w.applyBrowserTabModelTransaction=()=>{attempts++;return {success:false,error:'injected workspace revision rejection'};};
        try{await attach(one.id,${JSON.stringify(dir)},'Rejected workspace');}catch{rejected=true;}
        w.applyBrowserTabModelTransaction=transaction;
        model=w.getBrowserTabModelSnapshot();state=model.states.find(tab=>tab.id===one.id);
        if(!rejected||attempts!==1||state.metadata?.radius?.tabExtras?.projectPath!==${JSON.stringify(actionWorkspace)}
          ||JSON.stringify(model.ids)!==JSON.stringify(beforeRejection.ids)||model.groups.length!==beforeRejection.groups.length)throw Error('Rejected attachment was replayed or published');
        const detach=id=>w.webContents.executeJavaScript('window.__browserShellBenchmark.detachProjectFromNewtab('+id+')');
        const detachPlans=[];
        w.applyBrowserTabModelTransaction=plan=>{detachPlans.push(plan);return transaction.call(w,plan);};
        phase='detach-split';
        await detach(one.id);await fold();
        model=w.getBrowserTabModelSnapshot();state=model.states.find(tab=>tab.id===one.id);
        if(detachPlans.length!==1||!detachPlans[0].operations.some(op=>op.type==='ungroupTabs')||!detachPlans[0].operations.some(op=>op.type==='setTabMetadata')
          ||w.getBrowserTab(one.id).groupId>0||w.getBrowserTab(two.webContentsHandleId).groupId>0||state.metadata?.radius?.tabExtras?.projectPath)throw Error('Workspace detachment was not one native metadata/membership transaction: '+JSON.stringify({detachPlans,state}));
        if(JSON.stringify(model.layout.slots.find(slot=>slot.root.kind==='split'&&slot.root.children.some(child=>child.tabId===one.id)).root)!==JSON.stringify(split))throw Error('Detachment replaced split topology');
        const stableWorktree=w.getBrowserTabModelSnapshot().states.find(tab=>tab.id===three.id);attempts=0;
        w.applyBrowserTabModelTransaction=()=>{attempts++;return {success:false,error:'injected detachment rejection'};};
        phase='reject-detach';
        await detach(three.id);await fold();
        w.applyBrowserTabModelTransaction=transaction;
        const stillAttached=w.getBrowserTabModelSnapshot().states.find(tab=>tab.id===three.id);
        if(attempts!==1||stillAttached.groupId!==stableWorktree.groupId||stillAttached.metadata.radius.tabExtras.projectPath!==${JSON.stringify(renameWorkspace)})throw Error('Rejected detachment was replayed or published');
        return {mainOwned:true,atomicMetadataAndGroup:true,wholeSplit:true,existingGroup:true,worktreeRegistry:true,rejectionNotReplayed:true,atomicDetachment:true,detachmentRejection:true};
      } finally {
        w.applyBrowserTabModelTransaction=transaction;
        for(const id of ids){const groupId=w.getBrowserTab(id)?.groupId;if(groupId>0)groups.add(groupId);}
        w.selectBrowserTab({kind:'tab',tabId:before.activeTabId});
        await w.requestCloseBrowserTabsSession(ids,{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
        for(const id of groups)if(w.getBrowserTabGroups().some(group=>group.id===id)&&!before.groups.some(group=>group.id===id))w.deleteBrowserTabGroup(id);
        await fold();
        if(JSON.stringify(w.getBrowserTabModelSnapshot().ids)!==JSON.stringify(before.ids))throw Error('Attachment cleanup changed unrelated tabs');
      }
    })()`)
    assert.deepEqual(report.managedWorkspaceAttachment,{mainOwned:true,atomicMetadataAndGroup:true,wholeSplit:true,existingGroup:true,worktreeRegistry:true,rejectionNotReplayed:true,atomicDetachment:true,detachmentRejection:true})
    report.managedGenericCreation = await inspector.evaluate(`(async () => {
      const {w,e}=globalThis.__headlessAdapterContext, {ipcMain}=e;let requestSequence=0;
      const before=w.getBrowserTabModelSnapshot(), plain=w.createBrowserTab, placed=w.createPlacedBrowserTab, calls=[];
      const wait=async check=>{for(let i=0;i<200;i++){if(await check())return;await new Promise(r=>setTimeout(r,20));}throw Error('Generic creation projection timeout');};
      const fold=()=>wait(async()=>JSON.stringify(await w.webContents.executeJavaScript('window.__browserShellBenchmark.snapshot().map(tab=>tab.tabId)'))===JSON.stringify(w.getBrowserTabModelSnapshot().ids));
      const command=command=>new Promise((resolve,reject)=>{
        const requestId='headless-generic-'+Date.now()+'-'+(++requestSequence);
        const response=(event,result)=>{if(event.sender!==w.webContents||result.requestId!==requestId)return;clearTimeout(timer);ipcMain.removeListener('radius:automation:renderer-response',response);result.error?reject(Error(JSON.stringify(result.error))):resolve(result.value);};
        const timer=setTimeout(()=>{ipcMain.removeListener('radius:automation:renderer-response',response);reject(Error('Generic automation timed out'));},8000);
        ipcMain.on('radius:automation:renderer-response',response);w.webContents.send('radius:automation:renderer-request',{requestId,windowId:w.id,command});
      });
      const open=async(url,options)=>{const result=await command({resource:'tab',verb:'open',subject:url,options});const id=Number(result.tabId.replace('tab_',''));if(!Number.isSafeInteger(id)||id<=0)throw Error('Generic creation returned no identity');await fold();return id;};
      try {
        w.createBrowserTab=options=>{calls.push({kind:'plain',options});return plain.call(w,options);};
        w.createPlacedBrowserTab=options=>{calls.push({kind:'placed',options});return placed.call(w,options);};
        const active=await open(${JSON.stringify(origin + '/page/generic-active')},{background:false});
        if(calls.length!==1||w.getBrowserTabModelSnapshot().activeTabId!==active)throw Error('Active automation bypassed main creation');
        const background=await open(${JSON.stringify(origin + '/page/generic-background')},{background:true});
        if(calls.length!==2||w.getBrowserTabModelSnapshot().activeTabId!==active)throw Error('Background automation stole selection');
        if(w.getBrowserTab(background).metadata.radius.tabExtras.profileId!=='default')throw Error('Automation omitted trusted profile');
        const project=await open('radius://chat/',{background:true,projectPath:${JSON.stringify(genericWorkspace)}});
        if(calls.length!==3||calls[2].options.metadata.radius.tabExtras.projectPath!==${JSON.stringify(genericWorkspace)})throw Error('Project context was not present at native birth');
        const group=w.getBrowserTab(project).groupId;
        if(group<=0||w.getBrowserTabModelSnapshot().activeTabId!==active)throw Error('Project attachment changed selection or lost group');
        const peer=await open('radius://chat/',{background:true,projectPath:${JSON.stringify(genericWorkspace)}});
        if(calls.length!==4||calls[3].kind!=='placed'||calls[3].options.placement.groupId!==group||w.getBrowserTab(peer).groupId!==group)throw Error('Existing project creation bypassed main group policy');
        let attempts=0,rejected=false;const stable=w.getBrowserTabModelSnapshot().ids;
        w.createBrowserTab=()=>{attempts++;throw Error('injected generic creation rejection');};
        try{await open(${JSON.stringify(origin + '/page/generic-rejected')},{background:false});}catch{rejected=true;}
        if(!rejected||attempts!==1||JSON.stringify(w.getBrowserTabModelSnapshot().ids)!==JSON.stringify(stable))throw Error('Generic rejection was replayed');
        return {activeAutomation:true,backgroundAutomation:true,profileAtBirth:true,projectAtBirth:true,existingGroup:true,rejectionNotReplayed:true};
      } finally {
        w.createBrowserTab=plain;w.createPlacedBrowserTab=placed;
        w.selectBrowserTab({kind:'tab',tabId:before.activeTabId});
        const ids=w.getBrowserTabModelSnapshot().ids.filter(id=>!before.ids.includes(id));
        await w.requestCloseBrowserTabsSession(ids,{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
        for(const group of w.getBrowserTabGroups())if(!before.groups.some(item=>item.id===group.id))w.deleteBrowserTabGroup(group.id);
        await fold();
      }
    })()`)
    assert.deepEqual(report.managedGenericCreation,{activeAutomation:true,backgroundAutomation:true,profileAtBirth:true,projectAtBirth:true,existingGroup:true,rejectionNotReplayed:true})
    report.managedAutomationMutations = await inspector.evaluate(`(async () => {
      const {w,e}=globalThis.__headlessAdapterContext,{ipcMain}=e;let sequence=0;
      const before=w.getBrowserTabModelSnapshot(),select=w.selectBrowserTab,navigate=w.navigateBrowserTab,transaction=w.applyBrowserTabModelTransaction,close=w.requestCloseBrowserTabsSession,splitCommand=w.applyBrowserTabSplitCommand,placed=w.createPlacedBrowserTab;
      const calls=[],created=[],transactions=[];
      const wait=async check=>{for(let i=0;i<200;i++){if(await check())return;await new Promise(r=>setTimeout(r,20));}throw Error('Automation mutation projection timeout');};
      const command=command=>new Promise((resolve,reject)=>{
        const requestId='headless-mutation-'+Date.now()+'-'+(++sequence);
        const response=(event,result)=>{if(event.sender!==w.webContents||result.requestId!==requestId)return;clearTimeout(timer);ipcMain.removeListener('radius:automation:renderer-response',response);result.error?reject(Error(JSON.stringify(result.error))):resolve(result.value);};
        const timer=setTimeout(()=>{ipcMain.removeListener('radius:automation:renderer-response',response);reject(Error('Automation mutation timed out'));},8000);
        ipcMain.on('radius:automation:renderer-response',response);w.webContents.send('radius:automation:renderer-request',{requestId,windowId:w.id,command});
      });
      const fold=()=>wait(async()=>{const result=await command({resource:'tab',verb:'list'});return result.nativeRevision===w.getBrowserTabModelSnapshot().revision;});
      try {
        for(const suffix of ['a','b'])created.push(w.createBrowserTab({url:${JSON.stringify(origin + '/page/automation-mutation-')}+suffix,partition:'persist:profile-default',active:false}).id);
        const [a,b]=created,tab=id=>'tab_'+id;
        await wait(()=>created.every(id=>!w.getBrowserTab(id).loading));await fold();
        w.selectBrowserTab=target=>{calls.push('select');return select.call(w,target);};
        w.navigateBrowserTab=(...args)=>{calls.push('navigate');return navigate.apply(w,args);};
        w.applyBrowserTabModelTransaction=plan=>{calls.push('transaction');const record={plan};transactions.push(record);
          const result=transaction.call(w,plan);record.result=result;record.groups=w.getBrowserTabGroups();return result;};
        w.requestCloseBrowserTabsSession=(...args)=>{calls.push('close');return close.apply(w,args);};
        w.applyBrowserTabSplitCommand=(...args)=>{calls.push('split');return splitCommand.apply(w,args);};
        w.createPlacedBrowserTab=(...args)=>{calls.push('placed');return placed.apply(w,args);};
        await command({resource:'tab',verb:'focus',subject:tab(a)});
        if(w.getBrowserTabModelSnapshot().activeTabId!==a||calls.filter(x=>x==='select').length!==1)throw Error('Automation focus bypassed main selection');
        await command({resource:'tab',verb:'navigate',subject:tab(b),values:[${JSON.stringify(origin + '/page/automation-mutated')}]});
        await wait(()=>!w.getBrowserTab(b).loading&&w.getBrowserTab(b).url===${JSON.stringify(origin + '/page/automation-mutated')});
        if(w.getBrowserTabModelSnapshot().activeTabId!==a||calls.filter(x=>x==='navigate').length!==1)throw Error('Automation navigation bypassed main or stole focus');
        const count=calls.filter(x=>x==='transaction').length;
        const group=await command({resource:'group',verb:'create',subject:'Automation Group',options:{tabId:tab(a)}});await fold();
        const nativeGroup=w.getBrowserTab(a).groupId;
        globalThis.__headlessAutomationGroupCreation={tabId:a,title:'Automation Group',nativeGroup,group,transactions:transactions.slice(count),native:w.getBrowserTabGroups().find(x=>x.id===nativeGroup)};
        process.mainModule.require(${JSON.stringify(join(import.meta.dirname, 'fixtures/group-transaction-assertions.cjs'))}).assertAtomicGroupCreation(globalThis.__headlessAutomationGroupCreation);
        await command({resource:'tab',verb:'move',subject:tab(b),options:{groupId:group.id}});await fold();
        if(w.getBrowserTab(b).groupId!==nativeGroup)throw Error('Automation join did not commit');
        await command({resource:'group',verb:'rename',subject:group.id,values:['Renamed Automation Group']});await fold();
        if(w.getBrowserTabGroups().find(x=>x.id===nativeGroup).title!=='Renamed Automation Group')throw Error('Automation rename did not commit');
        await command({resource:'tab',verb:'move',subject:tab(b),options:{ungrouped:true}});await fold();
        if(w.getBrowserTab(b).groupId>0)throw Error('Automation ungroup did not commit');
        await command({resource:'tab',verb:'split',subject:tab(a),options:{targetTabId:tab(b),direction:'right',size:0.3,keepAnchorActive:true,moveBetweenGroups:true}});await fold();
        const splitModel=w.getBrowserTabModelSnapshot(),leaves=n=>n.kind==='leaf'?[n]:n.children.flatMap(leaves);
        const root=splitModel.layout.slots.find(slot=>leaves(slot.root).some(leaf=>leaf.tabId===a)).root;
        if(splitModel.activeTabId!==a||calls.filter(x=>x==='split').length!==1||Math.abs(root.sizes[1]/root.sizes.reduce((a,b)=>a+b,0)-0.3)>1e-10)throw Error('Automation split did not atomically preserve size and anchor focus');
        await command({resource:'tab',verb:'separate',subject:tab(b)});await fold();
        if(w.getBrowserTabModelSnapshot().layout.slots.some(slot=>{const ids=[];const walk=n=>n.kind==='leaf'?ids.push(n.tabId):n.children.forEach(walk);walk(slot.root);return ids.includes(a)&&ids.includes(b);}))throw Error('Automation separation did not commit');
        const opened=await command({resource:'tab',verb:'open',subject:${JSON.stringify(origin + '/page/automation-split-created')},options:{anchorTabId:tab(a),direction:'down',size:0.4,keepAnchorActive:true}});
        const c=Number(opened.tabId.replace('tab_',''));created.push(c);await fold();
        const openedModel=w.getBrowserTabModelSnapshot(),openedRoot=openedModel.layout.slots.find(slot=>leaves(slot.root).some(leaf=>leaf.tabId===a)).root;
        if(openedModel.activeTabId!==a||calls.filter(x=>x==='placed').length!==1||!leaves(openedRoot).some(leaf=>leaf.tabId===c)||Math.abs(openedRoot.sizes[1]/openedRoot.sizes.reduce((a,b)=>a+b,0)-0.4)>1e-10)throw Error('Automation adjacent open did not atomically preserve size and anchor focus');
        let attempts=0,rejected=false;const active=w.getBrowserTabModelSnapshot().activeTabId;
        w.selectBrowserTab=()=>{attempts++;return {success:false,error:'injected automation selection rejection'};};
        try{await command({resource:'tab',verb:'focus',subject:tab(a)});}catch{rejected=true;}
        if(!rejected||attempts!==1||w.getBrowserTabModelSnapshot().activeTabId!==active)throw Error('Automation selection rejection replayed');
        w.selectBrowserTab=select;
        const result=await command({resource:'tab',verb:'close',subject:tab(a),values:[tab(b),tab(c)]});await fold();
        if(result.closedTabIds.length!==3||created.some(id=>w.getBrowserTabModelSnapshot().ids.includes(id))||calls.filter(x=>x==='close').length!==1)throw Error('Automation batch close bypassed main');
        return {focus:true,navigate:true,namedGroup:true,rename:true,join:true,ungroup:true,split:true,openSplit:true,separate:true,batchClose:true,rejectionNotReplayed:true};
      } finally {
        w.selectBrowserTab=select;w.navigateBrowserTab=navigate;w.applyBrowserTabModelTransaction=transaction;w.requestCloseBrowserTabsSession=close;w.applyBrowserTabSplitCommand=splitCommand;w.createPlacedBrowserTab=placed;
        w.selectBrowserTab({kind:'tab',tabId:before.activeTabId});
        const ids=created.filter(id=>w.getBrowserTabModelSnapshot().ids.includes(id));
        if(ids.length)await close.call(w,ids,{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
        for(const group of w.getBrowserTabGroups())if(!before.groups.some(item=>item.id===group.id))w.deleteBrowserTabGroup(group.id);
        await fold();
      }
    })()`)
    assert.deepEqual(report.managedAutomationMutations,{focus:true,navigate:true,namedGroup:true,rename:true,join:true,ungroup:true,split:true,openSplit:true,separate:true,batchClose:true,rejectionNotReplayed:true})
    report.automationGroupTransactionEvidence = await inspector.evaluate('globalThis.__headlessAutomationGroupCreation')
    report.managedAddress = await inspector.evaluate(`(async () => {
      const {w,p,probe}=globalThis.__headlessAdapterContext;
      const wait=async(check)=>{for(let i=0;i<200;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw Error('Managed navigation timeout');};
      const before=w.getBrowserTabModelSnapshot();
      const urls=${JSON.stringify(['address-a', 'address-b', 'address-c', 'address-d'].map(path => origin + '/page/' + path))};
      const tab=w.createBrowserTab({url:urls[0],partition:'persist:profile-default',active:false});
      const loaded=url=>wait(()=>tab.webContents.getURL()===url&&!tab.webContents.isLoading());
      const call=options=>w.webContents.executeJavaScript('window.__browserShellBenchmark.loadAddress('+JSON.stringify(options.url)+','+JSON.stringify(options.request)+')');
      try {
        await loaded(urls[0]);
        await wait(async()=>await w.webContents.executeJavaScript('window.__browserShellBenchmark.snapshot().some(tab=>tab.tabId==='+tab.id+')'));
        const count=tab.webContents.navigationHistory.length();
        if(await call({url:urls[1],request:{tabId:tab.id,focus:'preserve'}})!==urls[1])throw Error('Managed push receipt lost URL');
        await loaded(urls[1]);
        await call({url:urls[2],request:{tabId:tab.id,navigationMode:'replace',focus:'preserve'}});
        await loaded(urls[2]);
        if(tab.webContents.navigationHistory.length()!==count+1)throw Error('Managed replace added a history entry');
        if(w.getBrowserTabModelSnapshot().activeTabId!==before.activeTabId)throw Error('Background navigation stole selection');
        tab.webContents.navigationHistory.goBack();await loaded(urls[0]);
        tab.webContents.navigationHistory.goForward();await loaded(urls[2]);
        w.selectBrowserTab({kind:'tab',tabId:tab.id});
        await call({url:urls[3],request:{focus:'page'}});await loaded(urls[3]);
        await wait(async()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','')).canType
          &&await tab.webContents.executeJavaScript('document.hasFocus()&&document.activeElement?.id==="probe"'));
        probe.run(p.getNativeWindowHandle(),'type','native address input');
        await wait(()=>tab.webContents.executeJavaScript('document.querySelector("#probe").value==="native address input"'));
        const navigate=w.navigateBrowserTabWithOptions,history=tab.webContents.navigationHistory.length();
        try {
          w.navigateBrowserTabWithOptions=()=>null;
          let rejected=false;try{await call({url:urls[1],request:{tabId:tab.id,navigationMode:'replace'}});}catch{rejected=true;}
          if(!rejected)throw Error('Rejected native navigation was hidden');
          if(tab.webContents.getURL()!==urls[3]||tab.webContents.navigationHistory.length()!==history)throw Error('Rejected replace replayed a renderer load');
        }finally{w.navigateBrowserTabWithOptions=navigate;}
        return {nativePush:true,nativeReplace:true,backForward:true,backgroundPreserved:true,activeResolved:true,typedInput:true,rejectionNotReplayed:true};
      }finally{
        w.selectBrowserTab({kind:'tab',tabId:before.activeTabId});
        await w.requestCloseBrowserTabsSession([tab.id],{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
        await wait(async()=>JSON.stringify(await w.webContents.executeJavaScript('window.__browserShellBenchmark.snapshot().map(tab=>tab.tabId)'))===JSON.stringify(before.ids));
      }
    })()`)
    assert.deepEqual(report.managedAddress,{nativePush:true,nativeReplace:true,backForward:true,backgroundPreserved:true,activeResolved:true,typedInput:true,rejectionNotReplayed:true})
    report.managedCellClose = await inspector.evaluate(`(async () => {
      const {e,w,tab,ledger,before}=globalThis.__headlessAdapterContext;
      const wait=async(check)=>{for(let i=0;i<200;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,20));}throw Error('Managed cell close timeout');};
      const progress=globalThis.__headlessCellProgress={phase:'create'};
      const copy=w.duplicateBrowserTab(tab.id,{active:false,index:before.length});
      if(!copy||!w.materializeBrowserTab(copy.id))throw Error('Cell fixture could not materialize');
      await wait(()=>!w.getBrowserTab(copy.id).webContents.isLoading());
      await w.getBrowserTab(copy.id).webContents.executeJavaScript('window.onbeforeunload=()=>"draft";true',true);
      w.setBrowserTabHighlighted(tab.id,true);
      progress.expectedIds=[...before,copy.id];
      await wait(async()=>{progress.rendererTabs=await w.webContents.executeJavaScript('window.__browserShellBenchmark.snapshot()');return JSON.stringify(progress.rendererTabs.map(tab=>tab.tabId))===JSON.stringify(progress.expectedIds);});
      progress.splitResult=await w.webContents.executeJavaScript('window.__browserShellBenchmark.splitActiveWithTabs(['+copy.id+'])');
      const leaves=node=>node.kind==='leaf'?[node]:node.children.flatMap(leaves);
      const model=w.getBrowserTabModelSnapshot(),cell=model.layout.slots.flatMap(slot=>leaves(slot.root)).find(cell=>cell.tabId===copy.id);
      if(!cell||!model.layout.slots.some(slot=>leaves(slot.root).length===2))throw Error('Cell fixture did not create a native split');
      const prior=new Set(ledger.getBrowserRecentlyClosedEntries().tabs.map(entry=>entry.id));
      const added=()=>ledger.getBrowserRecentlyClosedEntries().tabs.filter(entry=>!prior.has(entry.id));
      const original=e.dialog.showMessageBox;
      let answer,prompts=0;
      try {
        e.dialog.showMessageBox=async(_owner,options)=>{
          if(options?.message!=='Leave this page?')throw Error('Unexpected cell close prompt');
          prompts++;return new Promise(resolve=>{answer=resolve;});
        };
        progress.phase='request';
        const closing=w.webContents.executeJavaScript('window.__browserShellBenchmark.closeSplitCell('+JSON.stringify(cell.id)+')');
        void closing.catch(()=>{});
        await wait(()=>answer);
        await (${withPausedRenderer.toString()})(w.webContents, async () => {
          progress.phase='accept-while-paused';
          answer({response:1,checkboxChecked:false});
          await wait(()=>!w.getBrowserTab(copy.id)&&added().length===1);
        });
        if(await closing!==true||prompts!==1)throw Error('Cell close lost native acceptance');
        progress.phase='undo';
        await w.webContents.executeJavaScript('window.browserShell.runBrowserShortcut("tabs.reopen-closed",{source:"keyboard"})');
        await wait(()=>w.getBrowserTab(copy.id)&&added().length===0);
        w.materializeBrowserTab(copy.id);
        await w.getBrowserTab(copy.id).webContents.executeJavaScript('window.onbeforeunload=null;true');
        w.setBrowserTabHighlighted(tab.id,true);
        await w.requestCloseBrowserTabsSession([copy.id],{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
        await wait(()=>JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(before));
        progress.phase='complete';
        return {nativeSplit:true,closedWhilePaused:true,onePrompt:true,undo:true};
      } finally {e.dialog.showMessageBox=original;}
    })()`)
    assert.deepEqual(report.managedCellClose,{nativeSplit:true,closedWhilePaused:true,onePrompt:true,undo:true})
    report.managedBatchRuns = []
    for (let batchRun = 0; batchRun < 3; batchRun++) {
    report.managedBatch = await inspector.evaluate(`(async () => {
      const {e,w,tab,ledger,before}=globalThis.__headlessAdapterContext;
      const progress=globalThis.__headlessBatchProgress={phase:'duplicate',prompts:0};
      const wait=async(check)=>{for(let i=0;i<200;i++){const v=await check();if(v)return v;await new Promise(r=>setTimeout(r,20));}throw Error('Managed batch timeout');};
      const copies=[0,1,2].map(i=>w.duplicateBrowserTab(tab.id,{active:false,index:before.length+i}).id);
      const initial=w.getBrowserTabModelSnapshot().ids;
      const ids=initial.filter(id=>copies.includes(id));
      progress.ids=ids;
      // A background duplicate has cloned history but may not yet have a
      // committed document. Explicitly demand it before installing page JS.
      for(const id of ids)if(!w.materializeBrowserTab(id))throw Error('Batch fixture could not materialize its target');
      await wait(async()=>ids.every(id=>w.getBrowserTab(id)&&!w.getBrowserTab(id).webContents.isLoading()));
      await wait(async()=>JSON.stringify(await w.webContents.executeJavaScript('window.__browserShellBenchmark.snapshot().map(tab=>tab.tabId)'))===JSON.stringify(initial));
      progress.phase='install-beforeunload';
      for(const id of ids){progress.installing=id;await w.getBrowserTab(id).webContents.executeJavaScript('window.onbeforeunload=()=>"draft";true',true);}
      const oldEntries=new Set(ledger.getBrowserRecentlyClosedEntries().tabs.map(entry=>entry.id));
      const added=()=>ledger.getBrowserRecentlyClosedEntries().tabs.filter(entry=>!oldEntries.has(entry.id));
      const nativeIds=()=>w.getBrowserTabModelSnapshot().ids;
      const command='window.__browserShellBenchmark.closeTabBatch('+JSON.stringify(ids)+')';
      let prompts=0,answer;
      const original=e.dialog.showMessageBox;
      try {
        progress.phase='partial-close';
        e.dialog.showMessageBox=async(_owner,options)=>{
          if(options?.message!=='Leave this page?')throw Error('Unexpected batch prompt');
          progress.prompts=++prompts;
          if(prompts===1)return {response:1,checkboxChecked:false};
          return new Promise(resolve=>{answer=resolve;});
        };
        const closing=w.webContents.executeJavaScript(command);void closing.catch(()=>{});
        await wait(()=>answer);
        progress.phase='pause-before-veto';
        await (${withPausedRenderer.toString()})(w.webContents, async () => {
          answer({response:0,checkboxChecked:false});
          progress.phase='wait-for-prefix-undo';
          await wait(()=>added().length===1&&!nativeIds().includes(ids[0]));
          if(!ids.slice(1).every(id=>nativeIds().includes(id)))throw Error('Cancelled batch closed its suffix');
        });
        const result=await closing;
        progress.phase='restore-prefix';
        if(prompts!==2||JSON.stringify(result.closedTabIds)!==JSON.stringify([ids[0]])
          ||JSON.stringify(result.blockedTabIds)!==JSON.stringify(ids.slice(1))||'receipts' in result)throw Error('Invalid managed partial receipt');
        if(JSON.parse(added()[0].nativeSessionJSON).window.tabs[0].browserTabId!==ids[0])throw Error('Wrong batch undo target');
        await w.webContents.executeJavaScript('window.browserShell.runBrowserShortcut("tabs.reopen-closed",{source:"keyboard"})');
        await wait(()=>JSON.stringify(nativeIds())===JSON.stringify(initial)&&added().length===0);
        // Complete the same batch next, then undo each accepted entry in order.
        e.dialog.showMessageBox=async()=>({response:1,checkboxChecked:false});
        progress.phase='full-close';
        const complete=await w.webContents.executeJavaScript(command);
        if(JSON.stringify(complete.closedTabIds)!==JSON.stringify(ids)||complete.blockedTabIds.length)throw Error('Full managed batch failed');
        await wait(()=>added().length===3);
        progress.phase='full-undo';
        for(let i=0;i<3;i++){
          await w.webContents.executeJavaScript('window.browserShell.runBrowserShortcut("tabs.reopen-closed",{source:"keyboard"})');
          await wait(()=>added().length===2-i);
        }
        await wait(()=>JSON.stringify(nativeIds())===JSON.stringify(initial)&&added().length===0);
        // Exercise the production React derived callback. Main chooses targets
        // from Chromium; React is paused before accepting the native prompt.
        progress.phase='derived-right';
        const anchor=before.at(-1);
        for(const id of ids){progress.phase='derived-install';progress.installing=id;w.materializeBrowserTab(id);await w.getBrowserTab(id).webContents.executeJavaScript('window.onbeforeunload=()=>"draft";true',true);}
        answer=undefined;
        e.dialog.showMessageBox=async()=>new Promise(resolve=>{answer=resolve;});
        const derived=w.webContents.executeJavaScript('window.__browserShellBenchmark.closeTabsToRight('+anchor+')');void derived.catch(()=>{});
        progress.phase='derived-prompt';
        await wait(()=>answer);
        progress.phase='derived-debugger-attach';
        progress.phase='derived-debugger-pause';
        await (${withPausedRenderer.toString()})(w.webContents, async () => {
          progress.phase='derived-paused-close';
          e.dialog.showMessageBox=async()=>({response:1,checkboxChecked:false});
          answer({response:1,checkboxChecked:false});
          await wait(()=>added().length===3&&JSON.stringify(nativeIds())===JSON.stringify(before));
        });
        progress.phase='derived-result';
        await derived;
        progress.phase='derived-undo';
        for(let i=0;i<3;i++){
          await w.webContents.executeJavaScript('window.browserShell.runBrowserShortcut("tabs.reopen-closed",{source:"keyboard"})');
          await wait(()=>added().length===2-i);
        }
        await wait(()=>JSON.stringify(nativeIds())===JSON.stringify(initial));
        progress.phase='cleanup';
        for(const id of ids){progress.installing=id;w.materializeBrowserTab(id);await w.getBrowserTab(id).webContents.executeJavaScript('window.onbeforeunload=null;true');}
        await w.requestCloseBrowserTabsSession(ids,{captureTabIds:[]},(_id,_reload,reply)=>reply(true),()=>true);
        await wait(()=>JSON.stringify(nativeIds())===JSON.stringify(before));
        await wait(async()=>JSON.stringify(await w.webContents.executeJavaScript('window.__browserShellBenchmark.snapshot().map(tab=>tab.tabId)'))===JSON.stringify(before));
        progress.phase='complete';
        return {partialWhilePaused:true,promptsBeforeCancellation:prompts,oneUndoForPrefix:true,fullBatchUndo:true,rawHistoryHidden:true,derivedWhilePaused:true};
      }finally{e.dialog.showMessageBox=original;}
    })()`)
    assert.deepEqual(report.managedBatch,{partialWhilePaused:true,promptsBeforeCancellation:2,oneUndoForPrefix:true,fullBatchUndo:true,rawHistoryHidden:true,derivedWhilePaused:true})
    report.managedBatchRuns.push(report.managedBatch)
    }
    report.uiUnmount = await inspector.evaluate(`(async () => {
      const {w,p,probe,tab}=globalThis.__headlessAdapterContext;
      const before=w.getBrowserTabModelSnapshot().ids;
      await w.webContents.executeJavaScript('window.__radiusTestUiAdapter(false);true');
      const wait=async(check)=>{for(let i=0;i<200;i++){if(await check())return;await new Promise(r=>setTimeout(r,20));}throw Error('UI unmount did not preserve the native window');};
      await wait(async()=>await w.webContents.executeJavaScript('document.getElementById("app").childElementCount===0'));
      if(JSON.stringify(w.getBrowserTabModelSnapshot().ids)!==JSON.stringify(before))throw Error('UI unmount changed native tab ownership');
      probe.run(p.getNativeWindowHandle(),'click','radius.native-shell.tab.'+tab.id);
      await wait(()=>w.getBrowserTab(tab.id)?.focused);
      const guest=w.getBrowserTab(tab.id).webContents;
      await guest.executeJavaScript('document.getElementById("probe").value="";document.getElementById("probe").focus()');
      if(!w.focusBrowserTabViewport(tab.id))throw Error('Unmounted adapter lost native content focus');
      probe.run(p.getNativeWindowHandle(),'type','input with React unmounted');
      await wait(async()=>await guest.executeJavaScript('document.getElementById("probe").value')==='input with React unmounted');
      return {componentTreeEmpty:true,sameNativeIds:true,typed:true};
    })()`)
    assert.deepEqual(report.uiUnmount,{componentTreeEmpty:true,sameNativeIds:true,typed:true})
    report.contentRuntime.liveRead = await inspector.evaluate(`(async () => {
      const {e,w,tab}=globalThis.__headlessAdapterContext;
      const guest=w.getBrowserTab(tab.id).webContents;
      await guest.executeJavaScript('document.body.insertAdjacentHTML("beforeend", "<main><h1>Demand loaded extraction acceptance</h1><p>"+ "This isolated browser page proves that optional extraction can read real page text after the native window is already usable. ".repeat(12) +"</p></main>");true');
      let response;
      const listener=(_event,channel,value)=>{
        if(channel.startsWith('browser-shell:content-fetch:extract:reply:')&&value?.tabId==='tab:'+tab.id)response=value;
      };
      w.webContents.on('ipc-message',listener);
      try {
        e.ipcMain.emit('browser-shell:content-fetch:prefetch-hint',{sender:w.webContents},
          {tabId:'tab:'+tab.id,url:guest.getURL(),reason:'manual'});
        for(let i=0;!response;i++){if(i>=200)throw Error('Demand-loaded page extraction did not reply');await new Promise(r=>setTimeout(r,25));}
        if(!response.ok||response.payloadKind!=='markdown'||!response.payload.includes('Demand loaded extraction acceptance'))throw Error('Incorrect demand-loaded page read: '+JSON.stringify(response));
        return {pageRead:true,markdown:true};
      }finally{w.webContents.removeListener('ipc-message',listener);}
    })()`)
    assert.deepEqual(report.contentRuntime.liveRead, {pageRead:true,markdown:true})
    report.contentRuntime.loadedAfterDemand = (await inspector.scriptURLs()).some(url => contentChunk.test(url))
    assert.equal(report.contentRuntime.loadedAfterDemand, true)
    report.uiRemount = await inspector.evaluate(`(async () => {
      const {w}=globalThis.__headlessAdapterContext,before=w.getBrowserTabModelSnapshot().ids;
      await w.webContents.executeJavaScript('window.__radiusTestUiAdapter(true);true');
      for(let i=0;i<300;i++){
        const ready=await w.webContents.executeJavaScript('Boolean(document.getElementById("app").childElementCount&&window.__browserShellBenchmark)');
        if(ready){
          if(JSON.stringify(w.getBrowserTabModelSnapshot().ids)!==JSON.stringify(before))throw Error('Remount replayed browser initialization');
          return {componentTreeRestored:true,sameNativeIds:true};
        }
        await new Promise(r=>setTimeout(r,20));
      }
      throw Error('UI remount timed out');
    })()`)
    assert.deepEqual(report.uiRemount,{componentTreeRestored:true,sameNativeIds:true})
    report.undoAdapter = await inspector.evaluate(`(async () => {
      const {e,w,p,probe,before,tab}=globalThis.__headlessAdapterContext;
      const wait=async(check)=>{for(let i=0;i<200;i++){const v=await check();if(v)return v;await new Promise(r=>setTimeout(r,25));}throw Error('Post-batch adapter timeout');};
      const crashed=new Promise(resolve=>w.webContents.once('render-process-gone',resolve));
      w.webContents.forcefullyCrashRenderer();
      await crashed;
      void w.loadURL(${JSON.stringify(origin + '/blocked-again')}).catch(()=>{});
      await wait(()=>w.webContents.isLoadingMainFrame());
      await wait(()=>JSON.parse(probe.run(p.getNativeWindowHandle(),'inspect','radius.native-shell.tab.'+tab.id)).present);
      const guest=w.getBrowserTab(tab.id).webContents;
      for(const [action,muted] of [['mute-tab',true],['unmute-tab',false]]) {
        probe.run(p.getNativeWindowHandle(),'menu-'+action,'radius.native-shell.tab.'+tab.id);
        await wait(()=>w.getBrowserTab(tab.id)?.muted===muted);
      }
      await guest.executeJavaScript('document.getElementById("probe").value="";document.getElementById("probe").focus()');
      if(!w.focusBrowserTabViewport(tab.id))throw Error('Detached UI lost native input ownership');
      probe.run(p.getNativeWindowHandle(),'type','after React detach');
      await wait(async()=>await guest.executeJavaScript('document.getElementById("probe").value')==='after React detach');
      return {sameNativeIds:JSON.stringify(w.getBrowserTabModelSnapshot().ids)===JSON.stringify(before),
        hostLoading:w.webContents.isLoadingMainFrame(),typed:true,rendererCrashed:true,managedDuplicate:true,menuAfterCrash:true,groupWhilePaused:true};
    })()`)
    assert.deepEqual(report.undoAdapter, {sameNativeIds:true,hostLoading:true,typed:true,rendererCrashed:true,managedDuplicate:true,menuAfterCrash:true,groupWhilePaused:true})
    report.managedClose=await inspector.evaluate('globalThis.__headlessManagedClose')
    assert.deepEqual(report.managedClose,['target','active'].map(mode=>({mode,prompts:2,cancelled:true,closed:true,restored:true,completedWhilePaused:mode==='active'})))
    report.groupCollapse.push(await exerciseGroupCollapse('after-renderer-crash'))
    report.splitResize.push(await exerciseSplitResize('after-renderer-crash'))
    report.chatRuntime.loadedAfterDemand = (await inspector.scriptURLs()).some(url => chatChunk.test(url))
    assert.equal(report.chatRuntime.loadedAfterDemand, true)
    report.agentRuntime.firstUse = await inspector.evaluate(`(async () => {
      const {e,w}=globalThis.__headlessAdapterContext;
      const result=await e.ipcMain._invokeHandlers.get('browser-shell:chat.subagent-message.send')({sender:w.webContents},
        {conversationId:'isolated-missing-parent',threadId:'claude:isolated-missing-child',text:'Never dispatched',clientMessageId:'isolated-no-send'});
      if(result.ok!==false||!result.error)throw Error('An unknown child must not start a provider turn');
      return {missingChildRejected:true};
    })()`)
    report.agentRuntime.loadedAfterDemand = await loadedAgentSDKs()
    assert.equal(report.agentRuntime.loadedAfterDemand.claude, true, 'A Claude command must reach the demand-loaded SDK implementation')
    report.chatStorage = await inspector.evaluate('globalThis.__headlessStorage')
    await inspector.evaluate("setImmediate(() => process.mainModule.require('electron').app.quit()); true")
    inspector.close(); inspector = null
    assert.deepEqual(await Promise.race([exited, pause(15000, undefined, { ref: false }).then(() => { throw Error('Second graceful quit timed out') })]), {code:0,signal:null})
    report.passed = true
  } catch (error) {
    report.error=String(error?.stack || error)
    if (terminalShortcutOnly && inspector) report.terminalShortcut = await inspector.evaluate('globalThis.__terminalShortcut').catch(() => null)
    if (chatHandoffOnly && inspector) report.chatHandoff = await inspector.evaluate('globalThis.__chatHandoff').catch(() => null)
    if (composerSpaceOnly && inspector) report.composerSpace = await inspector.evaluate('globalThis.__headlessComposerSpace').catch(() => null)
    // A post-fixture quit failure can occur after the inspector is closed.
    // Preserve the completed state/cleanup receipt instead of erasing it.
    if (resilienceOnly && inspector) {
      report.resilience = await inspector.evaluate('globalThis.__headlessResilience').catch(() => null) ?? report.resilience
    }
    if (String(error).includes('Inspector evaluation timeout')) {
      // A restart leaves the first PID in the log. Sample the owned live child,
      // and read progress without awaiting the possibly paused UI renderer.
      report.timeoutProgress = await inspector?.evaluate(`({
        pid: process.pid, attach: globalThis.__headlessAttachProgress,
        batch: globalThis.__headlessBatchProgress, close: globalThis.__headlessCloseProgress
      })`, 2000).catch(error => ({error:String(error)}))
      if (child.pid && child.exitCode === null && child.signalCode === null) try {
        execFileSync('/usr/bin/sample', [String(child.pid), '1', '1', '-file', join(dir, 'main-timeout.sample.txt')], { timeout: 10000, stdio: 'ignore' })
      } catch { /* Sampling cannot replace the original failure. */ }
    }
    if (inspector) report.nativeFailure=await inspector.evaluate(`(async () => {
      const value=globalThis.__headlessProduct,window=globalThis.__headlessRestart??value?.w;
      if(!window) return null;
      const destination=value?.destination;
      return {popupStages:value?.popupStages,popupPending:value?.popupPending,model:window.getBrowserTabModelSnapshot(),
        performanceTrace:process.env.RADIUS_NATIVE_PERFORMANCE_TRACE==='1'
          ?process.mainModule.require(${JSON.stringify(join(root, 'native/macos-native-browser-shell/build/Release/native_browser_shell_bridge.node'))})
            .getNativeBrowserShellPerformanceTraceForTest('browser-window:'+window.id):null,
        warm:globalThis.__headlessWarm?{created:globalThis.__headlessWarm.created.map(surface=>({id:surface.webContentsHandleId,
          url:surface.url,destroyed:surface.webContents.isDestroyed()})),acks:[...globalThis.__headlessWarm.acks],
          promoted:globalThis.__headlessWarm.promoted,cold:globalThis.__headlessWarm.cold.map(tab=>({id:tab?.id}))}:null,
        managedClose:globalThis.__headlessManagedClose,closeProgress:globalThis.__headlessCloseProgress,
        batchProgress:globalThis.__headlessBatchProgress,attachProgress:globalThis.__headlessAttachProgress,
        automationGroup:globalThis.__headlessAutomationGroupCreation,
        cellProgress:globalThis.__headlessCellProgress,
        resizeProgress:globalThis.__headlessResizeProgress,
        clearProgress:globalThis.__headlessClearProgress,
        moveProgress:globalThis.__headlessMoveProgress,
        transferProgress:globalThis.__headlessTransfer,
        transferWindows:globalThis.__headlessTransfer?value.e.BrowserWindow.getAllWindows().map(candidate=>({
          id:candidate.id,visible:candidate.isVisible(),loading:candidate.webContents.isLoadingMainFrame(),
          ids:candidate.getBrowserTabModelSnapshot?.().ids,
          chrome:candidate.isVisible()?JSON.parse(value.probe.run(candidate.getNativeWindowHandle(),'tree','')):null})):null,
        nativeChrome:value?.p&&!value.p.isDestroyed()?JSON.parse(value.probe.run(value.p.getNativeWindowHandle(),'tree','')):null,
        renderer:window.webContents.getURL()&&!window.webContents.isLoadingMainFrame()&&!window.webContents.debugger.isAttached()
          ?await window.webContents.executeJavaScript('(()=>{const b=window.__browserShellBenchmark;if(!b)return null;return {parity:b.workspaceModelParity(),events:b.diagnostics().events.slice(-80)};})()').catch(()=>null):null,
        settingsCapture:globalThis.__headlessSettingsCapture,
        destination:destination&&!destination.isDestroyed()?{model:destination.getBrowserTabModelSnapshot(),
          back:JSON.parse(value.probe.run(destination.getNativeWindowHandle(),'inspect','radius.toolbar.navigate-back'))}:null};
    })()`).catch(() => null)
    if (inspector && String(error).includes('Managed batch timeout')) {
      report.projectionScheduling = await inspector.evaluate(`(async () => {
        const w=globalThis.__headlessRestart;
        if(!w||w.webContents.isDestroyed())return null;
        await w.webContents.executeJavaScript('window.__projectionScheduling={};queueMicrotask(()=>window.__projectionScheduling.microtask=true);setTimeout(()=>window.__projectionScheduling.timer=true,0);requestAnimationFrame(()=>window.__projectionScheduling.frame=true);true');
        await new Promise(r=>setTimeout(r,100));
        return w.webContents.executeJavaScript('({scheduling:window.__projectionScheduling,parity:window.__browserShellBenchmark.workspaceModelParity()})');
      })()`).catch(error => ({error:String(error)}))
    }
    throw error
  } finally {
    inspector?.close()
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM')
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000)
      await exited; clearTimeout(timer)
    }
    for (const socket of sockets) socket.destroy()
    await new Promise(done => server.close(done))
    await new Promise(done => log.end(done))
    try { execFileSync('/usr/bin/defaults', ['delete', env.RADIUS_NATIVE_SIDEBAR_PREFERENCE_SUITE], { stdio: 'ignore' }) }
    catch { /* The exact task-owned suite may not have been created before a launch failure. */ }
    report.heldRequests = held
    report.pageRequests = pageRequests
    await writeFile(join(dir, 'result.json'), JSON.stringify(report, null, 2))
  }
})
