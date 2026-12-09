#!/bin/zsh
set -euo pipefail

if (( $# != 1 )); then
  print -u2 'usage: validate-capture.sh <capture-dir>'
  exit 2
fi

capture_dir=${1:A}
manifest="$capture_dir/manifest.json"

[[ -s "$manifest" ]] || { print -u2 "missing manifest: $manifest"; exit 1; }

segment_count=$(/usr/bin/python3 - "$manifest" <<'PY'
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
    "every segment has frames": bool(segments)
    and all(int(segment.get("frameCount") or 0) > 0 for segment in segments),
}
for name, passed in checks.items():
    print(f"{'PASS' if passed else 'FAIL'} {name}")
if not all(checks.values()):
    raise SystemExit(1)
print(f"SEGMENTS {len(segments)}")
PY
) || { print -r -- "$segment_count"; exit 1; }
print -r -- "${segment_count%$'\n'SEGMENTS *}"
segment_count=${segment_count##*SEGMENTS }

# Every segment the manifest lists must exist and decode, not only the first.
for (( index = 0; index < segment_count; index++ )); do
  video="$capture_dir/video/segment-$(printf '%03d' $index).mov"
  [[ -s "$video" ]] || { print -u2 "missing video: $video"; exit 1; }
  metadata=$(/usr/bin/xcrun swift "${0:A:h}/inspect-video.swift" "$video")
  print "PASS video=$video"
  print -r -- "$metadata"
  print "size_bytes=$(stat -f %z "$video")"
done
