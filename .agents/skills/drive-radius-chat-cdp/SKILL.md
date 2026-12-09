---
name: drive-radius-chat-cdp
description: Drive the chat UI of a running Radius dev build over the Chrome DevTools Protocol. Launch an isolated dev instance (throwaway profile, onboarding pre-completed, sign-in bypassed), attach over CDP, type and send in the composer, use slash commands, switch model and permission mode, wait on turns, and capture screenshots and console output. Use when a task needs to reproduce, observe, or verify chat or streaming behavior in the real running app without touching your everyday Radius profile.
---

# Drive Radius Chat via CDP

Launch an isolated Radius dev instance and drive its chat UI over the Chrome
DevTools Protocol.

**Verification status.** The launch variables below were checked against the
source in this repository. The composer selectors in section 4 were last run
against a live build in July 2026 and the UI has changed since: list the
buttons first (the first snippet in section 4) and trust what the page reports
over this document. Update this file when a recipe or selector changes.

The launch commands use a POSIX shell and Radius currently runs on macOS only.
`scripts/cdp.mjs` itself is plain Node and works on any OS.

## 0. Use a clean checkout

Uncommitted state can break the app under you. A leftover merge conflict marker
is a renderer syntax error: Vite logs `Pre-transform error`, the host renderer
stops compiling, and every send dies silently (user bubble appears, no reply).
If sends go dead, search the dev log for `Pre-transform error` first.

Work in a clean checkout or a `git worktree`, with `pnpm install` done.

## 1. Launch an isolated instance

```bash
# Throwaway profile with onboarding already completed:
PROFILE="$(mktemp -d)/radius-profile"
mkdir -p "$PROFILE"
NOW=$(node -e 'console.log(Date.now())')
printf '{"version":1,"startedAtMs":%s,"completedAtMs":%s}' "$NOW" "$NOW" \
  > "$PROFILE/native-nux-startup-state.json"

cd radius
RADIUS_REMOTE_DEBUG_PORT=9333 \
BROWSER_SHELL_USER_DATA_DIR="$PROFILE" \
RADIUS_AUTH_BYPASS=1 \
pnpm dev > "$PROFILE/../dev.log" 2>&1 &
```

- `RADIUS_REMOTE_DEBUG_PORT` opens the DevTools port. It is ignored in packaged builds.
- `RADIUS_AUTH_BYPASS=1` skips sign-in. It is ignored in packaged builds.
- `BROWSER_SHELL_USER_DATA_DIR` keeps this run away from your normal dev profile.
- No backend or hosted credentials are needed. Agent harnesses (Claude Code,
  Codex and others) use whatever login their own CLI already has on the machine.
- The first run pays the full `predev` build (native addons, internal pages,
  staged agent runtimes). It takes minutes.
- Stop it by killing the process group you started; do not `pkill` by app name,
  which would also close your everyday Radius.

## 2. Attach over CDP

**Dial `127.0.0.1:9333`, not `localhost`.** Another browser can hold `[::1]:9333`
while Radius holds `127.0.0.1:9333`; `localhost` then lands on the wrong app
(symptom: targets you do not recognize).

```bash
curl -s http://127.0.0.1:9333/json   # target list
```

The list has the host window (the Vite dev URL) and one target per internal
page. Pick the chat page by a substring of its URL; `chat` is used below.
**Reload the chat page freely. Do not reload the host page**: a host reload
tears down the whole window's state.

All commands use the bundled driver, run from the repo root:

```bash
CDP=.agents/skills/drive-radius-chat-cdp/scripts/cdp.mjs
node $CDP chat <cmd> ...
# RADIUS_CDP_PORT overrides the port (default 9333)
```

## 3. Composer: type and send

Message bubbles are read-only ProseMirror instances. The composer is the
editable one:

```bash
node $CDP chat eval "(() => { const c = Array.from(document.querySelectorAll('.ProseMirror')).find(pm => pm.contentEditable === 'true'); c.focus(); return 'focused'; })()"
node $CDP chat type "your message"
node $CDP chat key Enter
```

**Slash commands** (for example `/compact` on a Claude Code chat): typing `/`
opens the commands popup. With a row highlighted, the first Enter selects it
(inserting text such as `/compact ` into the composer) and a second Enter
sends. Check the insertion between the two by reading the editable
ProseMirror's `innerText`.

## 4. Switch model and permissions

List what the composer exposes before relying on any label:

```js
Array.from(document.querySelectorAll('button[aria-label]')).map(b => b.getAttribute('aria-label'))
```

Labels present in the source at the time of writing include `Add context`,
`Select model`, `Send message`, and the permission modes `Default permissions`,
`Ask every time`, `Auto approve`, `Bypass permissions`. The reasoning-effort
control has been redesigned since this skill was last run live; find it from
the list above.

**Popovers close when a CDP connection drops**, so do open, select and verify
in one `eval` with in-page sleeps.

Model (menu rows are plain `<button>`s whose text concatenates icon alt text,
label and shortcut, so match with `includes`):

```js
(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms))
  const trigger = document.querySelector('button[aria-label="Select model"]')
  trigger.click(); await sleep(600)
  const row = Array.from(document.querySelectorAll('button'))
    .find(b => b !== trigger && b.textContent.includes('<model name>'))
  row.click(); await sleep(600)
  return 'model now: ' + trigger.textContent.trim()
})()
```

Permissions (the trigger's aria-label is the current mode):

```js
(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms))
  const find = () => document.querySelector('button[aria-label*="permissions" i], button[aria-label*="approve" i], button[aria-label*="Ask every" i]')
  find().click(); await sleep(600)
  Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'Auto approve').click()
  await sleep(600)
  return 'permission now: ' + find().getAttribute('aria-label')
})()
```

## 5. Wait on turns

Poll page content. Do not treat the send button's presence as "turn finished":
it is also present when the turn never started.

```bash
until node $CDP chat eval \
  "document.body.innerText.includes('<expected marker>')" | grep -q true; do sleep 4; done
```

Good markers are a distinctive word from the expected reply, or a known status
line. If nothing appears and the transcript shows a user bubble with no reply,
the host renderer is broken; see section 0.

## 6. Evidence: screenshots and console

```bash
node $CDP chat screenshot shot.png        # includes open popovers
node $CDP chat logs 90000 > console.log & # stream console for 90 s
```

CDP console previews truncate objects to `Object`. For structured payloads,
install a page-side hook first and read it back after the event:

```js
window.__stash = []
const orig = console.warn.bind(console)
console.warn = (...a) => { if (String(a[0]).includes('<marker>')) window.__stash.push(JSON.stringify(a[1])); orig(...a) }
// later: eval "window.__stash.join('\n')"
```

## 7. Recovery

| Symptom | Cause | Fix |
|---|---|---|
| Targets from the wrong browser | `localhost` resolved to another app on `[::1]` | dial `127.0.0.1` |
| User bubble, no reply, no error | host renderer build broken (conflict markers, syntax error) | search the dev log for `Pre-transform error`, fix the file, restart |
| "Chat not found" page | conversation created while the host was broken | restart the app, start a new chat |
| Popover vanished between commands | separate CDP connections close popovers | one `eval` with sleeps |
| Turn "done" check fired instantly | send button was there because the turn never started | poll for content markers |
| No `/json` on port 9333 | packaged build, or the variable was not set | run a dev build with `RADIUS_REMOTE_DEBUG_PORT` |
