#!/usr/bin/env bash
# Keep the Mac daemon alive; restart on unexpected exit.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LOG="${LOG:-/tmp/tg-bot.log}"
NODE_BIN="$(command -v node)"
cd "$ROOT"

if pgrep -f "${ROOT}/dist/daemon.js" >/dev/null 2>&1; then
  echo "$(date -Iseconds) daemon already running" >>"$LOG"
  exit 0
fi

echo "$(date -Iseconds) starting daemon" >>"$LOG"
while true; do
  "$NODE_BIN" dist/daemon.js >>"$LOG" 2>&1
  code=$?
  echo "$(date -Iseconds) daemon exited code=${code}; restarting in 2s" >>"$LOG"
  sleep 2
done
