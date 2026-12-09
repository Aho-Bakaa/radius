---
name: radius-contentview-overlays
description: Radius Browser native overlay guidance for popups, modals, sheets, scrims, tooltips, and custom dialogs that must appear above Electron/Chromium `contentview` or `ContentsView`. Use when implementing or debugging Radius UI that needs to render over web content, when React/CSS z-index or portals fail, when considering `BrowserWindow`, `NSPanel`, AppKit overlay views, or native addons, and when matching custom Radius styling for worktree creation/deletion dialogs or similar contentview-covering popups.
---

# Radius Contentview Overlays

## Overview

Use this skill when a Radius popup has to beat native `contentview` ordering and still look custom. Treat this as a native layering problem first, then a styling problem.

The recurring lesson: renderer DOM can be correct and still lose. A `<contentview>` is native, so fixed React modals, portals, and high `z-index` do not reliably paint above it.

## Start With Evidence

Before proposing an overlay architecture, inspect the live seam:

- Search the current UI entrypoint and trigger path first, for example context menu action, IPC handler, hook, or native bridge.
- Confirm whether the hidden surface is a React view, Electron `contentview`, or another native overlay.
- Check existing native overlay precedents under `radius/native/macos-*` and main-process bridges under `radius/src/main/features/**`.
- If the user reports "works on newtab/chat but not active webpage", assume a native layering issue until proven otherwise.
- If testing a running app, verify it is the dev app loading the rebuilt native addon, not `/Applications/Radius.app`.

Useful searches:

```sh
rg -n "contentview|contentviewTag|ContentsView" radius/src radius/native
rg -n "NSPanel|NSWindow|NSView|orderFrontRegardless|addChildWindow" radius/native radius/src/main
rg -n "CreateWorktree|DeleteWorktree|worktree.*dialog|overlay|popover|modal" radius/src radius/native
```

## Decision Rules

Use the least native layer that actually satisfies both layering and styling:

- **React DOM modal, portal, or CSS z-index:** only acceptable when the target surface is also renderer DOM. It will not reliably cover active web `contentview`.
- **`dialog.showMessageBox`:** layer-safe and simple, but OS-styled. Use for plain confirmations where custom Radius card/backdrop styling is not required.
- **Full-size transparent `BrowserWindow` child modal:** avoid. It can produce an opaque gray slab because transparent Electron window compositing over `contentview` is fragile.
- **Child `NSPanel` or `addChildWindow`:** be suspicious. It can still lose ordering fights to embedded `contentview`.
- **Top-level floating/status `NSPanel`:** valid for some transient overlays that already use that pattern, such as tab switcher or tear-out style surfaces. Recheck against current precedents before copying it.
- **Preferred for custom modal/card over contentview:** AppKit overlay view inserted into the host window's native content view hierarchy, above the `contentview` siblings. Draw the scrim, card, controls, and hover states in AppKit.

## Correct AppKit Shape

For a custom Radius-styled modal over browser content, implement the overlay in native AppKit and expose it through main/preload as a semantic API.

Keep this split:

- Native addon owns AppKit view creation, drawing, hit testing, keyboard handling, focus, resize, and cleanup.
- Main owns orchestration, parent window lookup, fallback behavior, and promise/result mapping.
- Preload exposes a semantic method such as `worktrees.createWithDialog()` or `worktrees.deleteWithConfirmation()`.
- Renderer requests the action and reconciles app state after success. It should not render a backup React modal for a surface that must cover `contentview`.

Native implementation checklist:

- Insert a root `NSView` overlay above the native content-view children that include the browser/content surface.
- Make the overlay fill the relevant content area and update on parent resize.
- Draw the dim scrim in AppKit, not in a transparent full-window Electron surface.
- Draw the card with layer-backed AppKit views: background color/material, corner radius, border, shadow, padding, and typography.
- Use real native controls for interaction, then style them. For text input, use an editable/selectable `NSTextField` path that can enter AppKit's field editor.
- Add hover state with `NSTrackingArea` or local mouse tracking for close buttons and custom buttons.
- Support Escape, Cancel, close button, outside click if product wants it, and parent window close.
- Ensure exactly one active overlay per flow unless stacking is explicitly designed.
- On completion or failure, remove the overlay view and release callback state exactly once.

## Interaction Semantics

When porting an existing prompt to a native overlay, preserve the old behavior intentionally rather than inheriting shared overlay defaults by accident:

- Check whether backdrop/scrim clicks used to dismiss, cancel, or do nothing. Do not assume `hasCancel` means outside click should cancel; security or permission prompts may need an inert backdrop.
- Keep user cancellation distinct from native show failure. If the addon is available but cannot attach the overlay because the source view has no window, the overlay rect is empty, or native creation fails, return a distinct failure result and let main process fall back to `dialog.showMessageBox` or the accepted native fallback. Do not silently convert show failure into a user denial.
- Preserve keyboard semantics from the old UI: Escape, Return, default button, and Cancel labels should keep their previous meaning unless product intentionally changes them.
- Make hover states native-owned and stable. Use tracking areas and update colors/attributed titles without changing frames, font metrics, padding, or button widths.

## Asset Inputs

Treat icons and inline media passed to native overlays as untrusted data:

- Cap data URL payload size before any `nativeImage.createFromDataURL`, `NSImage initWithData:`, or equivalent decode. Apply the same cap on both the main-process side and native side if both can decode.
- Normalize data URL schemes case-insensitively before routing. A valid `DATA:IMAGE/...` URL should not accidentally fall through to `session.fetch`, and invalid or oversized inline icons should degrade to the native fallback icon.
- For fetched icons, cap byte length before decoding and only forward a small normalized data URL to native code.
- Do not let missing, failed, oversized, or malformed icons block the confirmation prompt.

## Layout Bounds

Native AppKit cards do not get CSS overflow protections for free. Bound every dynamic region:

- Cap title/detail/permission heights and put long repeated content in an `NSScrollView` or summarize overflow rows.
- Cap dynamic button widths against the card content width, especially labels that include app names, profile names, extension names, branches, or user-provided values.
- Set truncation behavior on native button/title cells (`NSLineBreakByTruncatingTail`, single-line mode, or equivalent) when width is capped.
- Keep action rows inside the card for pathological strings and large permission sets; compute `primaryX`/`cancelX` from capped widths, not raw measured text.

## Text Input Gotchas

Custom-styled text fields are the easiest place to accidentally break behavior.

Do:

- Keep the field and field cell explicitly editable/selectable when customizing.
- Preserve a real AppKit responder path so clicks enter the field editor.
- Let blank card/background clicks end editing with `makeFirstResponder(nil)` or equivalent.
- Match Radius text appearance with font, inset, background layer, border, and focus styling in AppKit.

Avoid:

- Do not fake an input by drawing text in a passive view unless the product wants a non-editable label.
- Do not hand-forward `mouseDown` recursively between overlay/card/root views. That can stack overflow or steal focus.
- Do not let a custom cell or card hit-test override swallow control clicks.

## Styling Guidance

To match Radius styling, build the custom look in AppKit rather than retreating to a web window:

- Use layer-backed `NSView` or dedicated AppKit views for the card and input chrome.
- Use attributed titles or custom button views for exact font, color, and spacing.
- Implement close button size and hover state explicitly; default AppKit buttons often look too small.
- Compare against the old React CSS only as a visual spec, not as a layering mechanism.
- Keep dimensions stable. Native hover/focus states should not resize the card or controls.

## Fallbacks

Fallbacks must preserve the product truth:

- If custom style is optional, fall back to `dialog.showMessageBox` or another OS-native prompt.
- If custom style is required but the native addon is unavailable, fail visibly or use the closest native prompt. Do not silently fall back to a React modal that will be hidden by `contentview`.
- For create/name dialogs, an OS-native text-entry fallback may be acceptable only if the product accepts the visual mismatch.

## Validation

Native overlays require rebuild and relaunch. Do not trust renderer HMR.

Run focused checks appropriate to the touched files:

```sh
cd radius && pnpm lint:native --changed
cd radius && pnpm build:native:addons
cd radius && pnpm test:worktrees
git diff --check
```

Also run targeted TS/TSX lint or tests for touched main/preload/renderer files.

For visual behavior:

- Relaunch Radius after the native addon rebuild; native modules are loaded once per Electron process.
- Use the dev app/profile, not the installed production app.
- Trigger the popup over an active webpage, not only over newtab/chat.
- Verify layering, click handling, Escape, outside click, close button, input editability, hover states, and cleanup after cancel/confirm.

## Avoid

- Do not spend time tuning `z-index` once `contentview` is involved.
- Do not use a React portal as the fix for a native content surface.
- Do not use a full-screen transparent `BrowserWindow` as a custom scrim.
- Do not assume `addChildWindow` beats embedded browser surfaces.
- Do not ship without rebuilding the native addon and restarting the app.
- Do not report success from compile checks alone when the bug is visual layering.
