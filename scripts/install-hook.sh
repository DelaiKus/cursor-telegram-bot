#!/usr/bin/env bash
# Install Cursor user stop-hook: notify + wait-for-Telegram in ONE command
# (avoids parallel-hook race where bridge exits before notify sets expecting).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CURSOR_DIR="${HOME}/.cursor"
HOOKS_DIR="${CURSOR_DIR}/hooks"
HOOKS_JSON="${CURSOR_DIR}/hooks.json"
STOP_WRAPPER="${HOOKS_DIR}/telegram-stop.sh"
NODE_BIN="$(command -v node)"

if [[ -z "${NODE_BIN}" ]]; then
  echo "error: node not found on PATH" >&2
  exit 1
fi

echo "Building…"
cd "${ROOT}"
npm run build

mkdir -p "${HOOKS_DIR}"

sed \
  -e "s|__REPO_DIR__|${ROOT}|g" \
  -e "s|__NODE_BIN__|${NODE_BIN}|g" \
  "${ROOT}/hooks/telegram-stop.sh" > "${STOP_WRAPPER}"
chmod +x "${STOP_WRAPPER}"

# Keep legacy wrappers updated too (optional / debugging)
if [[ -f "${ROOT}/hooks/telegram-notify.sh" ]]; then
  sed \
    -e "s|__REPO_DIR__|${ROOT}|g" \
    -e "s|__NODE_BIN__|${NODE_BIN}|g" \
    "${ROOT}/hooks/telegram-notify.sh" > "${HOOKS_DIR}/telegram-notify.sh"
  chmod +x "${HOOKS_DIR}/telegram-notify.sh"
fi
if [[ -f "${ROOT}/hooks/telegram-composer-bridge.sh" ]]; then
  sed \
    -e "s|__REPO_DIR__|${ROOT}|g" \
    -e "s|__NODE_BIN__|${NODE_BIN}|g" \
    "${ROOT}/hooks/telegram-composer-bridge.sh" > "${HOOKS_DIR}/telegram-composer-bridge.sh"
  chmod +x "${HOOKS_DIR}/telegram-composer-bridge.sh"
fi

python3 - "${HOOKS_JSON}" <<'PY'
import json, sys
from pathlib import Path

hooks_path = Path(sys.argv[1])
stop_cmd = "./hooks/telegram-stop.sh"

if hooks_path.exists():
    data = json.loads(hooks_path.read_text())
else:
    data = {"version": 1, "hooks": {}}

if not isinstance(data, dict):
    data = {"version": 1, "hooks": {}}
data.setdefault("version", 1)
data.setdefault("hooks", {})
stop = data["hooks"].setdefault("stop", [])
if not isinstance(stop, list):
    stop = []
    data["hooks"]["stop"] = stop

def is_tg_bot_hook(h):
    if not isinstance(h, dict):
        return False
    cmd = h.get("command")
    return isinstance(cmd, str) and (
        "telegram-notify" in cmd
        or "telegram-composer-bridge" in cmd
        or "telegram-stop" in cmd
    )

filtered = [h for h in stop if not is_tg_bot_hook(h)]
filtered.append(
    {"command": stop_cmd, "loop_limit": None, "timeout": 1900},
)
data["hooks"]["stop"] = filtered

hooks_path.parent.mkdir(parents=True, exist_ok=True)
hooks_path.write_text(json.dumps(data, indent=2) + "\n")
print(f"Updated {hooks_path}")
print(f"stop: {stop_cmd} (notify → wait → followup)")
PY

echo ""
echo "Hook installed (single combined stop hook)."
echo "Debug: View → Output → Hooks"
