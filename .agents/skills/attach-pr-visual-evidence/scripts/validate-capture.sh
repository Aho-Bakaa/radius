#!/bin/zsh
set -euo pipefail

if (( $# != 1 )); then
  print -u2 'usage: validate-capture.sh <capture-dir>'
  exit 2
fi

capture_dir=${1:A}
manifest="$capture_dir/manifest.json"
video="$capture_dir/video/segment-000.mov"

[[ -s "$manifest" ]] || { print -u2 "missing manifest: $manifest"; exit 1; }
[[ -s "$video" ]] || { print -u2 "missing video: $video"; exit 1; }

/usr/bin/python3 - "$manifest" <<'PY'
import json
import pathlib
import sys

manifest_path = pathlib.Path(sys.argv[1])
manifest = json.loads(manifest_path.read_text())
failures = manifest.get("failureReasons") or []
segments = manifest.get("segments") or []

checks = {
    "valid": manifest.get("valid") is True,
    "failureReasons empty": not failures,
    "delivered frames": int(manifest.get("deliveredFrameCount") or 0) > 0,
    "unique frames": int(manifest.get("visuallyUniqueFrameCount") or 0) > 0,
    "one or more segments": bool(segments),
    "segment frame count": bool(segments) and int(segments[0].get("frameCount") or 0) > 0,
}
for name, passed in checks.items():
    print(f"{'PASS' if passed else 'FAIL'} {name}")
if not all(checks.values()):
    raise SystemExit(1)
PY

metadata=$(/usr/bin/xcrun swift "${0:A:h}/inspect-video.swift" "$video")
size=$(stat -f %z "$video")

(( size > 0 )) || { print -u2 'empty video'; exit 1; }

print "PASS video=$video"
print -r -- "$metadata"
print "size_bytes=$size"
