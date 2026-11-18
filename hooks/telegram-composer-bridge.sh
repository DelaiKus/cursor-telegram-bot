#!/usr/bin/env bash
# Stop hook: SDK/Telegram results → Composer via followup_message
set -euo pipefail

REPO_DIR="__REPO_DIR__"
NODE_BIN="__NODE_BIN__"
BRIDGE_JS="${REPO_DIR}/dist/composer-bridge.js"

if [[ ! -f "${BRIDGE_JS}" ]]; then
  echo "[composer-bridge] missing ${BRIDGE_JS}; run: cd ${REPO_DIR} && npm run build" >&2
  exit 0
fi

exec "${NODE_BIN}" "${BRIDGE_JS}"