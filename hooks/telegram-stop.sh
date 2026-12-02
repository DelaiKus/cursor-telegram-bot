#!/usr/bin/env bash
# Single stop-hook: notify Telegram, then wait for a direct reply → followup_message
set -euo pipefail

REPO_DIR="__REPO_DIR__"
NODE_BIN="__NODE_BIN__"
NOTIFY_JS="${REPO_DIR}/dist/notify.js"
BRIDGE_JS="${REPO_DIR}/dist/composer-bridge.js"

INPUT="$(cat)"

if [[ -f "${NOTIFY_JS}" ]]; then
  # Critical: keep stdout clean for Cursor (only bridge may print followup JSON)
  echo "${INPUT}" | "${NODE_BIN}" "${NOTIFY_JS}" >/dev/null || true
else
  echo "[telegram-stop] missing ${NOTIFY_JS}" >&2
fi

if [[ -f "${BRIDGE_JS}" ]]; then
  export TELEGRAM_BRIDGE_FORCE_WAIT=1
  echo "${INPUT}" | "${NODE_BIN}" "${BRIDGE_JS}"
else
  echo "[telegram-stop] missing ${BRIDGE_JS}" >&2
fi
