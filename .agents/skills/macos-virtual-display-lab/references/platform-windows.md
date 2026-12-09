# Virtual display on Windows (unverified)

Radius does not run on Windows yet, so nothing here has been run against it. The
bundled Swift runner and `CGVirtualDisplay` do not exist on Windows.

## Equivalent

Windows has no built-in command that creates a throwaway display. The options are:

- **A separate session.** Run the app in its own RDP session, a VM, or Windows
  Sandbox. This gives the isolation the macOS skill is for (the app cannot take
  over your desktop) without a virtual monitor.
- **An indirect display driver.** A virtual monitor on Windows requires an IddCx
  (Indirect Display Driver) driver to be installed. Installing a driver changes
  the machine, so ask the user before doing it and never install one silently.

## What does not carry over

- **The `CODEX_VIRTUAL_DISPLAY_*` environment contract.** Enumerate displays from
  the app instead (Electron `screen.getAllDisplays()`).
- **Refresh rate.** An RDP or sandbox session does not present at a fixed,
  measurable cadence. Do not make animation-timing claims from it.
- **Accessibility window placement, hidden launch, SkyLight, ColorSync.** macOS only.
