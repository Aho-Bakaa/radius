# Virtual display on Linux (unverified)

Radius does not run on Linux yet, so nothing here has been run against it. The
bundled Swift runner and `CGVirtualDisplay` do not exist on Linux. This is the
equivalent tooling to start from.

## Equivalent

Use Xvfb, an X server that renders to memory:

```sh
xvfb-run --auto-servernum --server-args="-screen 0 1920x1080x24" <command>
```

Or hold the display yourself so several commands share it:

```sh
Xvfb :99 -screen 0 1920x1080x24 &
export DISPLAY=:99
<command>
kill %1
```

Electron in a container or CI runner usually also needs `ELECTRON_DISABLE_SANDBOX=1`.

## What does not carry over

- **Refresh rate.** Xvfb has no display mode or vsync. Do not make frame-rate or
  animation-cadence claims from an Xvfb run.
- **HiDPI.** Xvfb is 1x. Pass `--force-device-scale-factor=2` to Electron to
  exercise 2x layout; the pixels are still not a real HiDPI display.
- **The `CODEX_VIRTUAL_DISPLAY_*` environment contract.** Children get `DISPLAY`
  only. Read geometry with `xdpyinfo` or `xrandr`.
- **Window placement and hidden launch.** There is one screen and it is never
  visible, so the Accessibility placement and SkyLight sections do not apply.
- **ColorSync registry hygiene.** macOS only.

On a Wayland-only host, a headless compositor (`weston --backend=headless`) is the
counterpart; Xvfb with XWayland disabled is usually simpler for Electron.
