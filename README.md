# Telegram ↔ Cursor

Two-way bridge:

1. **IDE stop-hook** → Telegram (status, reply text, changed files)
2. **Reply to that Telegram message** → Cursor SDK agent continues that session
3. Result (+ files) comes back in Telegram, still bound to the same session
4. If the session is tied to a **Composer chat** (`conversation_id`), the SDK reply is queued and delivered into **that Composer window** on the next `stop` hook via `followup_message`

```
IDE chat A finishes ──notify──▶ TG message #1  ──you reply──▶ SDK session A
IDE chat B finishes ──notify──▶ TG message #2  ──you reply──▶ SDK session B
```

Routing key = Telegram **reply-to** (`message_id` → session with `cwd` + `agentId`).

> Telegram replies run an **SDK** agent on the workspace. For IDE-started sessions (`conversation_id` from notify), the SDK result is also synced back into the **matching Composer tab** (keep that chat open; delivery happens when the agent turn ends and the `stop` hook runs). Multiple IDE chats map to separate sessions via `conversation_id` / cwd.

## Setup

### 1. Telegram bot token

From [@BotFather](https://t.me/BotFather) → `~/.cursor/telegram-notify.env`:

```
TELEGRAM_BOT_TOKEN=…
TELEGRAM_CHAT_ID=…   # filled by /start
```

### 2. Cursor API key

From [cursor.com/dashboard/api](https://cursor.com/dashboard/api) (API Keys, not Integrations):

```
CURSOR_API_KEY=…
```

### 3. Install

```bash
cd tg-bot
npm install
npm run install-hook      # IDE → Telegram notifications
npm run install-service  # always-on bot (launchd)
```

Or run the bot in a terminal: `npm start`.

### 4. Register chat

Open the bot in Telegram → `/start`.

## Usage

1. Work in Cursor as usual. When an agent finishes, you get a TG message ending with  
   `↪ Reply to THIS message to continue this session from Telegram.`
2. **Reply to that message** with your next instruction.
3. Bot runs a local SDK agent in that workspace and replies in the same thread (with files when possible).

### Commands

| Command | Meaning |
|---------|---------|
| `/status` | Sessions + config |
| `/cwd /path` | Create/bind a workspace session |
| `/new` | Reset SDK agent id for the replied session |
| `/cancel` | Cancel in-flight run for the replied session |
| `/help` | Short help |

Without reply-to, free-text is only accepted if there is exactly one known session.

## Files

| Path | Role |
|------|------|
| `src/bot.ts` | Long-polling bot + reply routing |
| `src/notify.ts` | Stop-hook → Telegram + session bind |
| `src/composer-inbox.ts` | Queue SDK replies for Composer (`~/.cursor/telegram-composer-inbox.json`) |
| `src/composer-bridge.ts` | Stop-hook → `followup_message` into Composer |
| `src/agent.ts` | `@cursor/sdk` create/resume/run |
| `src/state.ts` | `~/.cursor/telegram-agent-state.json` |
| `scripts/install-hook.sh` | User stop-hook |
| `scripts/install-service.sh` | launchd KeepAlive |

## Config (not in git)

`~/.cursor/telegram-notify.env`

```
TELEGRAM_BOT_TOKEN=…
TELEGRAM_CHAT_ID=…
CURSOR_API_KEY=…
# optional:
# CURSOR_MODEL=composer-2.5
# TELEGRAM_SEND_FILES=1
# TELEGRAM_COMPOSER_SYNC=1
```

`~/.cursor/telegram-agent-state.json` — sessions + message bindings.

## Requirements

- Node.js ≥ 22.13
- Mac awake for SDK runs; bot via launchd or `npm start`
- Never commit API keys

## Uninstall service

```bash
launchctl bootout gui/$(id -u)/com.tg-bot.cursor
rm ~/Library/LaunchAgents/com.tg-bot.cursor.plist
```
