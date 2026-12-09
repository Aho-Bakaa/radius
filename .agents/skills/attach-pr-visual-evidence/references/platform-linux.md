# PR visual evidence on Linux (unverified)

Radius does not run on Linux yet, so nothing here has been run against it. The
bundled `.swift` and `.sh` scripts use AVFoundation and zsh on macOS. The workflow
in `SKILL.md` (define the proof sequence, isolate, record with pre-roll and
post-roll, review frames, upload through the PR body editor, verify the rendered
PR) still applies; only the tools change.

| Step | macOS tool in this skill | Linux equivalent |
|---|---|---|
| Isolated display | `macos-virtual-display-lab` | Xvfb; see that skill's `references/platform-linux.md` |
| Record | any display recorder | `ffmpeg -f x11grab -framerate 60 -video_size 1920x1080 -i "$DISPLAY" -c:v libx264 -pix_fmt yuv420p out.mp4` |
| Duration and size | `scripts/inspect-video.swift` | `ffprobe -v error -show_entries format=duration:stream=width,height -of default=nw=1 out.mp4` |
| Extract review frames | `scripts/extract-video-frames.swift` | `ffmpeg -ss <seconds> -i out.mp4 -frames:v 1 frame-<seconds>.png` |

Check every `ffmpeg` and `ffprobe` exit status; a failed extraction is not a
review. `scripts/validate-capture.sh` and `scripts/test-extract-video-frames.py`
are macOS-only.
