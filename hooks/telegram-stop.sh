#!/usr/bin/env bash
# Single stop-hook: notify Telegram, then wait for a direct reply → followup_message
set -euo pipefail

REPO_DIR="__REPO_DIR__"
NODE_BIN="__NODE_BIN__"
NOTIFY_JS="${REPO_DIR}/dist/notify.js"
BRIDGE_JS="${REPO_DIR}/dist/composer-bridge.js"

# Preserve stdin for both steps
INPUT="$(cat)"

if [[ -f "${NOTIFY_JS}" ]]; then
  echo "${INPUT}" | "${NODE_BIN}" "${NOTIFY_JS}" || true
else
  echo "[telegram-stop] missing ${NOTIFY_JS}" >&2
fi

if [[ -f "${BRIDGE_JS}" ]]; then
  # Force wait even if expecting flag raced; combined script already sent notify
  export TELEGRAM_BRIDGE_FORCE_WAIT=1
  # Bridge prints followup JSON to stdout when a TG reply arrives
  echo "${INPUT}" | "${NODE_BIN}" "${BRIDGE_JS}"
else
  echo "[telegram-stop] missing ${BRIDGE_JS}" >&2
fi
