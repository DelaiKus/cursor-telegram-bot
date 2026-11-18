#!/usr/bin/env bash
# Keep the Telegram bot alive; restart on unexpected exit.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOG="${LOG:-/tmp/tg-bot.log}"
NODE_BIN="$(command -v node)"
cd "$ROOT"

# Ensure single instance
if pgrep -f "${ROOT}/dist/bot.js" >/dev/null 2>&1; then
  echo "$(date -Iseconds) already running" >>"$LOG"
  exit 0
fi

echo "$(date -Iseconds) starting bot" >>"$LOG"
while true; do
  "$NODE_BIN" dist/bot.js >>"$LOG" 2>&1
  code=$?
  echo "$(date -Iseconds) bot exited code=${code}; restarting in 2s" >>"$LOG"
  sleep 2
done
