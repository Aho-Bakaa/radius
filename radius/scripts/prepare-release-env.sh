#!/bin/sh

# Normalize and validate public Radius release config before Vite bakes it into
# the Electron main bundle. This file is meant to be sourced by release build
# shells so the exported fallback values stay in the parent environment.

radius_release_env_is_blank() {
  [ -z "$(printf '%s' "${1:-}" | tr -d '[:space:]')" ]
}

# Vite/rollup hold the full module graph, every emitted chunk, and their
# sourcemaps in memory at once (plus the Sentry plugin's upload buffers), and
# the renderer bundle has outgrown Node's default ~4GB old-space cap — the
# darwin/arm64 release builder OOM'd at 0.1.32-nightly.31. Raise the cap for
# the build shell; an explicit caller-provided value wins.
case " ${NODE_OPTIONS:-} " in
  *" --max-old-space-size="*) ;;
  *) export NODE_OPTIONS="--max-old-space-size=8192${NODE_OPTIONS:+ $NODE_OPTIONS}" ;;
esac

if radius_release_env_is_blank "${MAIN_VITE_WORKOS_CLIENT_ID:-}" &&
  ! radius_release_env_is_blank "${RADIUS_WORKOS_CLIENT_ID:-}"; then
  export MAIN_VITE_WORKOS_CLIENT_ID="$RADIUS_WORKOS_CLIENT_ID"
fi

if radius_release_env_is_blank "${MAIN_VITE_INSPECTOR_API_BASE_URL:-}" &&
  ! radius_release_env_is_blank "${INSPECTOR_API_BASE_URL:-}"; then
  export MAIN_VITE_INSPECTOR_API_BASE_URL="$INSPECTOR_API_BASE_URL"
fi

radius_release_env_is_production_release() {
  [ "$(printf '%s' "${RELEASE_KIT_LANE:-}" | tr '[:upper:]' '[:lower:]')" = "production" ] ||
    [ "$(printf '%s' "${RELEASE_KIT_CHANNEL:-}" | tr '[:upper:]' '[:lower:]')" = "stable" ]
}

radius_release_env_missing=""
if radius_release_env_is_blank "${MAIN_VITE_WORKOS_CLIENT_ID:-}"; then
  radius_release_env_missing="${radius_release_env_missing}
  - MAIN_VITE_WORKOS_CLIENT_ID (or RADIUS_WORKOS_CLIENT_ID)"
fi

if radius_release_env_is_blank "${MAIN_VITE_INSPECTOR_API_BASE_URL:-}"; then
  radius_release_env_missing="${radius_release_env_missing}
  - MAIN_VITE_INSPECTOR_API_BASE_URL (or INSPECTOR_API_BASE_URL)"
fi

if radius_release_env_is_production_release &&
  radius_release_env_is_blank "${SENTRY_AUTH_TOKEN:-}"; then
  radius_release_env_missing="${radius_release_env_missing}
  - SENTRY_AUTH_TOKEN (required for production Sentry sourcemaps and native debug files)"
fi

if [ -n "$radius_release_env_missing" ]; then
  {
    echo "Error: required Radius release env vars are not set:"
    printf '%s\n' "$radius_release_env_missing"
    echo ""
    echo "These values are baked into Radius's Electron main bundle at build time."
  } >&2
  return 1 2>/dev/null || exit 1
fi

if ! radius_release_env_is_blank "${RADIUS_WORKOS_CLIENT_ID:-}" &&
  ! radius_release_env_is_blank "${INSPECTOR_WORKOS_CLIENT_ID:-}" &&
  [ "$MAIN_VITE_WORKOS_CLIENT_ID" = "$INSPECTOR_WORKOS_CLIENT_ID" ] &&
  [ "$MAIN_VITE_WORKOS_CLIENT_ID" != "$RADIUS_WORKOS_CLIENT_ID" ]; then
  {
    echo "Error: MAIN_VITE_WORKOS_CLIENT_ID points at the legacy WorkOS application."
    echo "Set MAIN_VITE_WORKOS_CLIENT_ID to RADIUS_WORKOS_CLIENT_ID for Radius release builds."
  } >&2
  return 1 2>/dev/null || exit 1
fi

case "$MAIN_VITE_INSPECTOR_API_BASE_URL" in
  http://* | https://*) ;;
  *)
    echo "Error: MAIN_VITE_INSPECTOR_API_BASE_URL must start with http:// or https://." >&2
    return 1 2>/dev/null || exit 1
    ;;
esac

radius_release_api_without_scheme=${MAIN_VITE_INSPECTOR_API_BASE_URL#*://}
radius_release_api_host_port=${radius_release_api_without_scheme%%/*}
radius_release_api_host=${radius_release_api_host_port%%:*}
radius_release_api_host=$(printf '%s' "$radius_release_api_host" | tr '[:upper:]' '[:lower:]')

case "$radius_release_api_host" in
  solbrowser.com | *.solbrowser.com | tryinspector.com | *.tryinspector.com)
    {
      echo "Error: MAIN_VITE_INSPECTOR_API_BASE_URL points at deprecated backend host $radius_release_api_host."
      echo "Radius release builds must use https://radiusbrowser.com."
    } >&2
    return 1 2>/dev/null || exit 1
    ;;
esac
