#!/usr/bin/env bash
# Install LaunchAgent so the Telegram bot stays running.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HOME_DIR="${HOME}"
LABEL="com.tg-bot.cursor"
PLIST_DST="${HOME_DIR}/Library/LaunchAgents/${LABEL}.plist"
NODE_BIN="$(command -v node)"
NODE_DIR="$(dirname "${NODE_BIN}")"

if [[ -z "${NODE_BIN}" ]]; then
  echo "error: node not found on PATH" >&2
  exit 1
fi

echo "Building…"
cd "${ROOT}"
npm run build

mkdir -p "${HOME_DIR}/Library/LaunchAgents"
mkdir -p "${HOME_DIR}/Library/Logs"

sed \
  -e "s|__REPO_DIR__|${ROOT}|g" \
  -e "s|__NODE_BIN__|${NODE_BIN}|g" \
  -e "s|__NODE_DIR__|${NODE_DIR}|g" \
  -e "s|__HOME__|${HOME_DIR}|g" \
  "${ROOT}/scripts/com.tg-bot.cursor.plist.template" > "${PLIST_DST}"

launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "${PLIST_DST}"
launchctl enable "gui/$(id -u)/${LABEL}" 2>/dev/null || true
launchctl kickstart -k "gui/$(id -u)/${LABEL}" 2>/dev/null || launchctl load "${PLIST_DST}"

echo ""
echo "Service installed: ${PLIST_DST}"
echo "Logs: ~/Library/Logs/tg-bot.stdout.log"
echo "Stop: launchctl bootout gui/$(id -u)/${LABEL}"
echo "Ensure CURSOR_API_KEY and DAEMON_SECRET are in ~/.cursor/telegram-notify.env"
echo "Then expose daemon port and /daemon https://… SECRET in Telegram (Serverless)."
