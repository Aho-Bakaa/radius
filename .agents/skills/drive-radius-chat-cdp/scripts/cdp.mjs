// Minimal CDP driver for a Radius dev instance (RADIUS_REMOTE_DEBUG_PORT).
// Always dial 127.0.0.1 — `localhost` can resolve to another app (e.g. Chrome)
// holding the same port on [::1].
//
// Usage: node cdp.mjs <urlOrTitleSubstring> <command> [args...]
//   eval <expression>      Runtime.evaluate (awaits promises), prints JSON result.
//                          For menu flows do open+select+verify in ONE eval with
//                          sleeps — popovers close between separate connections.
//   screenshot <outPath>   Page.captureScreenshot → PNG file
//   logs [ms]              stream console messages for ms (default 8000)
//   type <text>            Input.insertText into the focused element
//   key <Enter|Escape>     dispatch a key press
//
// Env: RADIUS_CDP_PORT (default 9333), RADIUS_REPO (repo root that has radius/node_modules/ws;
//      defaults to the checkout this script lives in)
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = process.env.RADIUS_REPO ?? resolve(fileURLToPath(import.meta.url), '../../../../..')
const port = process.env.RADIUS_CDP_PORT ?? '9333'

const [urlPart, cmd, ...rest] = process.argv.slice(2)
const COMMANDS = ['eval', 'screenshot', 'logs', 'type', 'key']
if (!urlPart || !COMMANDS.includes(cmd)) {
  console.error(`usage: cdp.mjs <urlOrTitleSubstring> <${COMMANDS.join('|')}> [args...]`)
  process.exit(2)
}

let WebSocket
try {
  WebSocket = createRequire(resolve(repo, 'radius/package.json'))('ws')
} catch {
  console.error(`error: cannot load "ws" from ${resolve(repo, 'radius')}; run pnpm install, or set RADIUS_REPO to a checkout that has it`)
  process.exit(1)
}

let targets
try {
  targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
} catch {
  console.error(`error: nothing is serving CDP on 127.0.0.1:${port}; launch a dev build with RADIUS_REMOTE_DEBUG_PORT=${port}`)
  process.exit(1)
}
const target = targets.find((t) => (t.url || '').includes(urlPart) || (t.title || '').includes(urlPart))
if (!target) {
  console.error('no target matching', urlPart, 'have:', targets.map((t) => t.url))
  process.exit(1)
}

const ws = new WebSocket(target.webSocketDebuggerUrl, { maxPayload: 512 * 1024 * 1024 })
let nextId = 1
const pending = new Map()
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = nextId++
  pending.set(id, { resolve, reject })
  ws.send(JSON.stringify({ id, method, params }))
})
ws.on('message', (data) => {
  const msg = JSON.parse(data.toString())
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
  } else if (msg.method === 'Runtime.consoleAPICalled') {
    const args = (msg.params.args || [])
      .map((a) => a.value ?? a.description ?? '')
      .join(' ')
    console.log(`[console:${msg.params.type}]`, String(args).slice(0, 2000))
  }
})
await new Promise((resolve) => ws.on('open', resolve))

if (cmd === 'eval') {
  const result = await send('Runtime.evaluate', {
    expression: rest.join(' '),
    awaitPromise: true,
    returnByValue: true,
  })
  if (result.exceptionDetails) {
    // A throwing page expression is reported here, not as a protocol error.
    const details = result.exceptionDetails
    console.error('error: page expression threw:', details.exception?.description ?? details.text)
    ws.close()
    process.exit(1)
  }
  console.log(JSON.stringify(result, null, 1).slice(0, 8000))
} else if (cmd === 'screenshot') {
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(rest[0], Buffer.from(shot.data, 'base64'))
  console.log('wrote', rest[0])
} else if (cmd === 'logs') {
  await send('Runtime.enable')
  await new Promise((resolve) => setTimeout(resolve, Number(rest[0] ?? 8000)))
} else if (cmd === 'type') {
  await send('Input.insertText', { text: rest.join(' ') })
  console.log('typed')
} else if (cmd === 'key') {
  const key = rest[0]
  const code = { Enter: 13, Escape: 27 }[key] ?? 0
  for (const type of ['rawKeyDown', 'char', 'keyUp']) {
    if (type === 'char' && key !== 'Enter') continue
    await send('Input.dispatchKeyEvent', {
      type,
      key,
      code: key === 'Enter' ? 'Enter' : key,
      windowsVirtualKeyCode: code,
      nativeVirtualKeyCode: code,
      ...(type === 'char' && key === 'Enter' ? { text: '\r' } : {}),
    })
  }
  console.log('key sent')
}
ws.close()
process.exit(0)
