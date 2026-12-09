#!/bin/zsh
# Builds scripts/.build/{virtual-display-run,colorsync-display-gc}.
# Incremental: exits early when both binaries are newer than every source file,
# so callers (and the scripts/virtual-display-run wrapper) can run it before
# every use. Pass --force to rebuild anyway.
set -euo pipefail

SCRIPT_DIR="${0:A:h}"
BUILD_DIR="$SCRIPT_DIR/.build"
mkdir -p "$BUILD_DIR"

RUNNER="$BUILD_DIR/virtual-display-run"
GC="$BUILD_DIR/colorsync-display-gc"
SOURCES=(
  "$SCRIPT_DIR/virtual-display-run.swift"
  "$SCRIPT_DIR/virtual-display-bridge.mm"
  "$SCRIPT_DIR/virtual-display-bridge.h"
  "$SCRIPT_DIR/colorsync-display-gc.swift"
  "${0:A}"
)

up_to_date() {
  [[ -x "$RUNNER" && -x "$GC" ]] || return 1
  for src in "${SOURCES[@]}"; do
    [[ "$src" -nt "$RUNNER" || "$src" -nt "$GC" ]] && return 1
  done
  return 0
}

if [[ "${1:-}" != "--force" ]] && up_to_date; then
  echo "$RUNNER"
  echo "$GC"
  exit 0
fi

# The wrapper runs this before every launch, so concurrent sessions can race
# here after a source change. Serialize the rebuild with a lock held until this
# shell exits, re-check freshness under the lock, and publish each binary with
# an atomic rename so a concurrently exec'ing wrapper never sees a half-written
# file.
zmodload zsh/system
: >> "$BUILD_DIR/.build.lock"  # zsystem flock needs an existing file
zsystem flock -t 600 "$BUILD_DIR/.build.lock"
if [[ "${1:-}" != "--force" ]] && up_to_date; then
  echo "$RUNNER"
  echo "$GC"
  exit 0
fi

TMP_OBJ="$BUILD_DIR/virtual-display-bridge.$$.o"
TMP_RUNNER="$RUNNER.$$.tmp"
TMP_GC="$GC.$$.tmp"
trap 'rm -f "$TMP_OBJ" "$TMP_RUNNER" "$TMP_GC"' EXIT

clang++ \
  -std=c++17 \
  -fobjc-arc \
  -O2 \
  -c "$SCRIPT_DIR/virtual-display-bridge.mm" \
  -o "$TMP_OBJ"

swiftc \
  -parse-as-library \
  -O \
  -framework AppKit \
  -framework ApplicationServices \
  -lc++ \
  "$SCRIPT_DIR/virtual-display-run.swift" \
  "$TMP_OBJ" \
  -o "$TMP_RUNNER"

swiftc \
  -O \
  -framework ColorSync \
  -framework CoreGraphics \
  "$SCRIPT_DIR/colorsync-display-gc.swift" \
  -o "$TMP_GC"

mv -f "$TMP_RUNNER" "$RUNNER"
mv -f "$TMP_GC" "$GC"

echo "$RUNNER"
echo "$GC"
