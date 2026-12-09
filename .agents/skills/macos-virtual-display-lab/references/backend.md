# Backend Notes

The Objective-C++ bridge is adapted from Chromium's BSD-licensed
`ui/display/mac/test/virtual_display_util_mac.mm` test utility. It dynamically
uses four private CoreGraphics classes:

- `CGVirtualDisplay`
- `CGVirtualDisplayDescriptor`
- `CGVirtualDisplayMode`
- `CGVirtualDisplaySettings`

For a `1920x1080` HiDPI desktop, the descriptor advertises a `3840x2160`
maximum framebuffer, applies one `1920x1080` mode, and enables `hiDPI`.
Retaining the `CGVirtualDisplay` object keeps the screen alive; releasing the
last reference removes it.

The bridge returns the display with `__bridge_retained`, so destruction must
use a matching immediate `CFRelease`. Do not use an ignored
`CFBridgingRelease(...)` expression here: under ARC it may leave the temporary
alive until an autorelease-pool drain, which is too late for a runner that is
about to propagate its child's exit status.

Chromium also carries a macOS first-removal workaround (crbug.com/40148077):
the first requested display is released together with a temporary companion
display. The lab bridge mirrors that behavior so an otherwise valid teardown
does not remain registered with WindowServer. The companion uses one reserved
serial (`VirtualDisplayLease.teardownHelperSerial`, slot 17 of the pool, taken
under a blocking lock) so it reuses a single ColorSync identity; a per-run
serial here leaked one registry entry per process.

The runner positions the display to the right of all online displays using a
session-scoped CoreGraphics display configuration. Child processes receive a
machine-readable JSON file and environment variables rather than needing to
enumerate displays by localized name.

After positioning, the lease owner reads AppKit geometry using the runner's
read-only `--inspect-display DISPLAY_ID` mode in a fresh process. A command-line
owner that enumerated `NSScreen` before `CGConfigureDisplayOrigin` can retain the
old origin even while `CGDisplayBounds` reflects the new one. Do not publish that
mixed snapshot or convert global coordinates by dividing by backing scale. The
fresh observation must agree with the current Quartz bounds and refresh; its
failure stops launch. Composing harnesses must still independently check live
AppKit containment, unchanged original displays and teardown. This does not
authorize a headless fallback replacement or establish input/capture isolation.

These APIs are private and suitable only for local test tooling. Check class
availability at runtime and fail clearly after macOS updates. Do not ship this
bridge in an App Store product.

`CGDisplayCopyDisplayMode().refreshRate` verifies the active advertised mode.
It does not measure delivered compositor or ScreenCaptureKit cadence. Use a
capture harness with timestamps and frame-content hashes for animation claims.

## Display identity and the ColorSync registry

`CGDisplayCreateUUIDFromDisplayID` for a virtual display is a function of the
descriptor's `vendorID`, `productID`, and `serialNum`; the `name` is not part
of it (verified 2026-10-15: two displays with the same serial and different
names shared one UUID and one registry entry, a different serial produced a
new one). Root's `colorsync.displayservices` registers every UUID it sees in
the system device registry and writes a factory profile for it, and nothing
unprivileged can remove either. Keep identities stable and few: the runner's
serial comes from a small `flock()` pool (`VirtualDisplayLease.acquirePooledSerial`),
and `scripts/colorsync-display-gc.swift` lists or, as root, removes stale
entries. Changing `vendorID`/`productID` invalidates the pool's existing
registrations, so treat them as fixed.
