#!/usr/bin/env bash
# Cursor stop-hook wrapper — paths filled in by scripts/install-hook.sh
set -euo pipefail

REPO_DIR="__REPO_DIR__"
NODE_BIN="__NODE_BIN__"
NOTIFY_JS="${REPO_DIR}/dist/notify.js"

if [[ ! -f "${NOTIFY_JS}" ]]; then
  echo "[telegram-notify] missing ${NOTIFY_JS}; run: cd ${REPO_DIR} && npm run build" >&2
  exit 0
fi

# Prefer user config; hook cwd is ~/.cursor for user hooks
export TELEGRAM_BOT_TOKEN="${TELEGRAM_BOT_TOKEN:-}"
export TELEGRAM_CHAT_ID="${TELEGRAM_CHAT_ID:-}"

exec "${NODE_BIN}" "${NOTIFY_JS}"
