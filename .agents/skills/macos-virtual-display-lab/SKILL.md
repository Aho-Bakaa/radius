---
name: macos-virtual-display-lab
description: Create and lease an ephemeral high-refresh macOS virtual display, run arbitrary commands against it, and coordinate hidden pre-positioned app launches without BetterDisplay. Use for Radius/Electron UI verification, browser automation, dev-server launch isolation, animation benchmarks, screenshot or capture workflows, isolated display geometry tests, and as a composable display backend for other macOS skills.
---

# macOS Virtual Display Lab

Provide a reusable 100 Hz display substrate for other skills and test harnesses.
The bundled runner uses macOS `CGVirtualDisplay` runtime classes directly and
depends only on system Swift/Clang frameworks. BetterDisplay is not required.

## Platform

This skill's tooling is macOS-only. On any other OS, run
`node .agents/skills/resolve-platform.mjs macos-virtual-display-lab` from the repo root and read
only the file it prints, instead of the rest of this document.

## Contract

- Default to a `1920x1080` HiDPI display at `100 Hz` and `220 PPI`.
- Fail when the active mode reports less than `--min-refresh`; never silently
  run a timing comparison at 60 Hz.
- Hold the virtual display for exactly the lifetime of the child command.
- Publish the display ID, bounds, scale, refresh, and metadata path as child
  environment variables so callers do not parse human-readable output.
- Keep app launching, browser driving, capture, and assertions in composing
  skills. This skill owns display lifecycle and optional window placement.
- Treat the virtual display as presentation isolation, not a separate
  WindowServer security boundary. Avoid global input when the user is active.

## Build

```bash
scripts/build.sh            # incremental; --force to rebuild anyway
```

This creates `scripts/.build/virtual-display-run` and
`scripts/.build/colorsync-display-gc`. The build uses only the system
`clang++`, `swiftc`, AppKit, ApplicationServices, ColorSync, and CoreGraphics.

Always launch through the `scripts/virtual-display-run` wrapper rather than the
binary in `.build/`. The wrapper runs the incremental build first, so a worktree
whose gitignored `.build/` predates the current sources never runs a stale
runner (stale runners are how the registry leak below kept going after the
fix landed).

## Run Any Command

```bash
scripts/virtual-display-run \
  --name "Codex Radius Lab 100Hz" \
  --refresh 100 \
  --min-refresh 100 \
  --metadata /tmp/radius-virtual-display.json \
  -- make dev
```

The child receives:

```text
CODEX_VIRTUAL_DISPLAY_ID
CODEX_VIRTUAL_DISPLAY_NAME
CODEX_VIRTUAL_DISPLAY_REFRESH_HZ
CODEX_VIRTUAL_DISPLAY_SCALE_FACTOR
CODEX_VIRTUAL_DISPLAY_BOUNDS_X
CODEX_VIRTUAL_DISPLAY_BOUNDS_Y
CODEX_VIRTUAL_DISPLAY_BOUNDS_WIDTH
CODEX_VIRTUAL_DISPLAY_BOUNDS_HEIGHT
CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_X
CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_Y
CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_WIDTH
CODEX_VIRTUAL_DISPLAY_POINT_BOUNDS_HEIGHT
CODEX_VIRTUAL_DISPLAY_METADATA
CODEX_VIRTUAL_DISPLAY_SERIAL
```

The `BOUNDS_*` values are CoreGraphics display bounds. `POINT_BOUNDS_*` values
are bottom-left `NSScreen` coordinates for AppKit. Electron `BrowserWindow`
instead uses top-left desktop DIP: after readiness, select the exact leased ID
from `screen.getAllDisplays()` and use its `bounds`. Validate that rectangle
against the independent AppKit lease observation before creating a window.
Never pass AppKit's y-origin directly to Electron or divide global display
origins by backing scale. Unequal display heights expose this difference even
when their top edges align. See `references/backend.md` for fresh-observation
requirements after display positioning.

Use a unique profile (`BROWSER_SHELL_USER_DATA_DIR`) when another development
instance may be running. The runner forwards the child exit status and removes the display on
normal exit or termination.

The runner must explicitly close its display lease before forwarding that exit
status. Calling `exit(...)` while the lease is still in scope bypasses Swift
`deinit` and leaves the synthetic display registered with WindowServer for the
rest of the login session.

The runner refuses to create another display when eight or more lab-owned
virtual displays are already online. That indicates a contaminated
WindowServer login session; log out or reboot before continuing instead of
leaking more displays while trying to recover.

## Place an App Window

Pass a bundle identifier when the child launches a GUI app:

```bash
scripts/virtual-display-run \
  --bundle-id your.radius.bundle-id \
  --window-width 1280 \
  --window-height 840 \
  --window-timeout 45 \
  -- make dev
```

Window placement requires Accessibility permission. The runner waits for a
new standard window from that bundle, moves it fully inside the virtual
display, and aborts when containment cannot be verified. It does not activate
the app and will not move a window that existed before the child command.
Pass `--allow-existing-window` only in a dedicated login session where moving
an existing window is intentional.

Bundle IDs vary between development and packaged builds. Discover the active
identifier before relying on placement; omit `--bundle-id` when the composing
harness positions its own windows.

## Preferred Hidden App Launch

Post-launch Accessibility movement can expose a new window on a physical
display before the runner moves it. For a fresh app instance, prefer an
`NSWorkspace.OpenConfiguration` launch adapter over `open -n`:

```swift
let configuration = NSWorkspace.OpenConfiguration()
configuration.activates = false
configuration.hides = true
configuration.createsNewApplicationInstance = true
configuration.allowsRunningApplicationSubstitution = false
configuration.promptsUserIfNeeded = false
configuration.addsToRecentItems = false
configuration.environment = virtualDisplayEnvironment
configuration.arguments = launchArguments

NSWorkspace.shared.openApplication(
  at: applicationURL,
  configuration: configuration
) { application, error in
  // Use application.processIdentifier; do not rediscover by bundle id.
}
```

Apple documents that `createsNewApplicationInstance` requests a new instance
even when another copy is running. The completion handler returns the exact
`NSRunningApplication`, so use its PID for AX observation and lifecycle
ownership. The environment and arguments are available before app startup and
should carry the `CODEX_VIRTUAL_DISPLAY_*` contract.

For apps under test that can cooperate, use the strongest path:

1. Launch hidden and non-activating with the configuration above.
2. Create the target window hidden at the virtual-display bounds.
3. Verify containment before ordering the window onscreen.
4. Call `NSApplication.shared.unhideWithoutActivation()` inside the target
   process. Ordinary `unhide` may activate the app; Apple explicitly describes
   `unhideWithoutActivation()` as restoring windows without activation.

An external launcher cannot invoke the target process's `NSApplication`
method directly. Arbitrary apps therefore need an app-specific Apple event,
argument, environment hook, or a best-effort external unhide path. If strict
no-physical-display paint is required and the app cannot cooperate, stop and
report that same-login-session AX relocation cannot provide that guarantee.

### Experimental Arbitrary-App Shield

This macOS build exports private SkyLight functions that can bridge the delay
between WindowServer creating a `CGWindowID` and Accessibility exposing the
corresponding `AXUIElement`:

- `SLSSetWindowAlpha`
- `SLSMoveWindow`
- `SLSOrderWindow`

The bundled probe dynamically loads SkyLight and tests this sequence:

```bash
scripts/virtual-display-run \
  --name "Codex Hidden App Probe" \
  --refresh 100 \
  --min-refresh 100 \
  -- \
  /usr/bin/swift scripts/probe-hidden-app-launch.swift \
  /Applications/Example.app \
  --enforce-hidden \
  --skylight-shield \
  --capture-physical-frames
```

The probe:

1. Launches an exact new hidden instance through `NSWorkspace`.
2. Uses the returned PID instead of rediscovering by bundle identifier.
3. Polls `CGWindowListCopyWindowInfo` before AX window publication.
4. Sets each new WindowServer window alpha to zero and moves it to the virtual
   display through SkyLight.
5. Moves the largest meaningful AX window again once Accessibility publishes
   it, restores compositor alpha, and unhides without activation where the app
   permits it.
6. Uses ScreenCaptureKit callbacks from every physical display to detect any
   delivered frame where a meaningful target window intersects that display
   with nonzero effective alpha.
7. Reports physical-frame violations, activation, final bounds, window layers,
   and every SkyLight return code as JSON.

Local experiments on 2026-07-14 showed:

- Calculator and TextEdit can be positioned while hidden using public APIs.
- A second Calculator instance receives a distinct PID and can appear only on
  the virtual display while the first instance remains running.
- Figma creates auxiliary WindowServer surfaces before AX exposes its
  meaningful 1400x900 Electron window. Hidden launch plus AX placement produced
  zero meaningful physical-frame violations in the measured runs.
- Warp is a stronger counterexample: public hidden launch plus AX placement
  produced eight physical-display frames for its 1280x800 window before AX
  relocation. Adding the SkyLight shield reduced that to zero violations in
  two runs while keeping the app inactive and placing the window at `(3480,
  40)` on the virtual display.
- An intentionally activated Calculator held on the physical display for 500ms
  produced 48 captured violations. This calibrates the frame detector and
  proves that zero-violation runs are not a monitor no-op.
- Tiny layer-25 WindowServer surfaces are not app windows and must be reported
  separately. Treat any window at least 100x100 as meaningful regardless of
  layer because Electron splash windows may use a nonzero layer.

SkyLight is private API and this route is local test tooling only. Resolve
symbols dynamically and fail after macOS updates instead of silently falling
back to post-show AX movement. A zero SkyLight return code is not proof that a
foreign app kept the requested state; apps can reset alpha or position during
activation. Keep the shield active until AX placement completes and require
zero ScreenCaptureKit physical-frame violations before calling a run isolated.

Reference the Apple AppKit documentation for:

- `NSWorkspace.OpenConfiguration`
- `createsNewApplicationInstance`, `hides`, `activates`,
  `allowsRunningApplicationSubstitution`, and `promptsUserIfNeeded`
- `NSApplication.unhideWithoutActivation()`

## Dev Server Pre-Show Pattern

Do not start an Electron or browser dev command that immediately creates a
visible window and then transfer it. A composing dev-server launcher should:

1. Create and validate the virtual display.
2. Start the development server without opening a GUI.
3. Wait for an explicit HTTP, port, or application-ready signal.
4. Launch a fresh hidden app instance with the exact PID and the
   `CODEX_VIRTUAL_DISPLAY_*` environment.
5. For Electron, construct `BrowserWindow` with `show: false` and initial
   `x`, `y`, `width`, and `height` from that environment.
6. Verify containment, then use the in-process no-activation unhide/show path.
7. Hold the display lease until both the app and server have stopped.

For Chromium-family browsers, use a unique user-data directory plus a new
window and initial position/size arguments. For Radius, use a unique profile
(`BROWSER_SHELL_USER_DATA_DIR`). Do not reuse an existing application process
when the request requires a new isolated window.

## Inspect Displays

```bash
swift scripts/inspect-displays.swift
```

Use this to verify active modes and display arrangement. For frame-accurate
animation claims, measure delivered ScreenCaptureKit callbacks and visually
unique frames with a capture harness. An advertised 100 Hz mode alone does not
prove 100 unique frames per second.

## Radius Verification Pattern

1. Start `make dev` through `virtual-display-run` with a unique profile.
2. Drive the app with `$drive-radius-chat-cdp` or a purpose-built harness.
3. Record the metadata JSON alongside screenshots, traces, and benchmark logs.
4. Stop the child command and confirm the ephemeral display disappears.

## ColorSync Registry Hygiene

Every virtual display that comes online is registered by root's
`colorsync.displayservices` in the system ColorSync device registry
(`/Library/Caches/ColorSync/com.apple.colorsync.devices`) and gets a factory
profile written to `/Library/ColorSync/Profiles/Displays/`. Nothing ever
removes those entries, and a normal user cannot: `ColorSyncUnregisterDevice`
returns true but colorsyncd logs "connection not authorized".

macOS derives the display UUID (and therefore the registry key) from
vendor/product/serial only. The name does not matter. The old runner used a
millisecond timestamp as the serial, so every run created a new UUID. By
2026-10-15 the registry held 227 display entries, 224 of them dead agent
displays, and every profile change made `colorsync.useragent` and `colorsyncd`
re-parse all of them. Combined with a WindowServer profile-refresh loop on an
HDMI monitor that produced a sustained three-core ColorSync storm.

Rules:

- The runner now takes its serial from a `flock()`ed pool at
  `~/.codex/virtual-display-lab/serials/1..16` (lowest free wins, released on
  any exit). Repeated runs reuse the same UUIDs, so the registry stays bounded
  at the pool size plus one: serial 17 is reserved for the short-lived
  teardown companion display, which previously leaked one entry per runner
  process. Pass `--serial <n>` only to pin a known slot; it takes the same
  lock and fails if another runner holds that slot. Never invent unique
  serials or vendor/product IDs per run. The child sees
  `CODEX_VIRTUAL_DISPLAY_SERIAL`.
- Do not create displays with ad-hoc tools that pick random identities. Route
  every virtual display through this runner.
- Check the registry at the start of a session that will create displays:

  ```bash
  swiftc -O -framework ColorSync -framework CoreGraphics \
    -o scripts/.build/colorsync-display-gc scripts/colorsync-display-gc.swift   # or scripts/build.sh
  scripts/.build/colorsync-display-gc            # dry run: online entries kept, offline listed
  ```

  If it reports more than about 20 stale entries, stop and ask the user to run
  the cleanup, which needs root:

  ```bash
  sudo scripts/.build/colorsync-display-gc --apply --purge-profiles \
    --keep "<physical monitor name>"            # --keep is optional; online displays are always kept
  ```

  Offline physical monitors are safe to drop (macOS re-registers them on
  reconnect); `--keep` only matters for a monitor with a custom profile
  assigned in System Settings.
- A `.icc` in `/Library/ColorSync/Profiles/Displays/` whose modification time
  keeps advancing every few seconds means the WindowServer loop above is
  active. Clean the registry as described above before creating more displays.

## Failure Rules

- If private `CGVirtualDisplay` classes are unavailable, stop and report the
  macOS version. Do not install a persistent display utility automatically.
- If the active refresh is below the requested minimum, stop.
- If Accessibility is unavailable and `--bundle-id` was requested, stop.
- If a window cannot be fully contained, stop rather than testing partly on a
  physical display.
- If strict no-physical-display paint is requested, require hidden pre-show
  positioning or fail. Do not claim that post-show AX movement is equivalent.
- Do not infer animation cadence from the configured refresh. Use a capture
  skill to measure delivered and unique frames.
- If `colorsync-display-gc` reports more than about 20 stale display entries,
  stop and request the root cleanup before creating more displays.

Read [references/backend.md](references/backend.md) before changing the bridge,
mode semantics, environment contract, or display positioning behavior.
