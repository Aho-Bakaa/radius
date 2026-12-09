# PR visual evidence on Windows (unverified)

Radius does not run on Windows yet, so nothing here has been run against it. The
bundled `.swift` and `.sh` scripts use AVFoundation and zsh on macOS. The workflow
in `SKILL.md` still applies; only the tools change.

| Step | macOS tool in this skill | Windows equivalent |
|---|---|---|
| Isolated display | `macos-virtual-display-lab` | a separate RDP session, VM or Windows Sandbox; see that skill's `references/platform-windows.md` |
| Record | any display recorder | `ffmpeg -f gdigrab -framerate 60 -i desktop -c:v libx264 -pix_fmt yuv420p out.mp4` |
| Duration and size | `scripts/inspect-video.swift` | `ffprobe -v error -show_entries format=duration:stream=width,height -of default=nw=1 out.mp4` |
| Extract review frames | `scripts/extract-video-frames.swift` | `ffmpeg -ss <seconds> -i out.mp4 -frames:v 1 frame-<seconds>.png` |

`gdigrab` records the whole desktop of the session it runs in, so record inside
the isolated session, not on your working desktop. `scripts/validate-capture.sh`
and `scripts/test-extract-video-frames.py` are macOS-only.
