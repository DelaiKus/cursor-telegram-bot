# Telegram ↔ Cursor (Serverless + Mac daemon)

Hybrid bridge:

1. **Telegram Serverless** (`tgcloud/`) — receives chats / Mini App (no VPS, no trycloudflare for UI)
2. **Mac daemon** (`npm run daemon`) — Cursor SDK, stop-hooks, composer inbox, files
3. **Stop-hook** → Telegram notify still runs on the Mac via Bot API

```
TG user → Serverless handler → HTTPS fetch → Mac daemon → Composer/SDK
Cursor stop → Mac notify/bridge → Telegram chat (+ followup into Composer)
```

Each person who wants “their own Cursor” runs **their own** bot + Serverless project + daemon + `CURSOR_API_KEY` on **their** Mac. This is not multi-tenant on your machine.

## Setup

### 1. Tokens

`~/.cursor/telegram-notify.env` (see [.env.example](.env.example)):

```
TELEGRAM_BOT_TOKEN=…
CURSOR_API_KEY=…
DAEMON_SECRET=long-random-string
DAEMON_PORT=8790
```

### 2. Install hook + deps

```bash
npm install
npm run install-hook
```

### 3. Telegram Serverless

See [docs/serverless.md](docs/serverless.md): BotFather → Serverless On → `npx tgcloud login` → `push` → `migrate`.

### 4. Mac daemon + public URL

```bash
npm run daemon
# expose http://127.0.0.1:8790 with stable HTTPS, then in TG:
/daemon https://your-stable-url DAEMON_SECRET
/start
```

### 5. Friend / “свой Cursor”

1. Clone this repo  
2. Create **their** bot in BotFather, enable Serverless  
3. Their `CURSOR_API_KEY` + `DAEMON_SECRET` + `TELEGRAM_BOT_TOKEN`  
4. `tgcloud login` / `push` / `migrate` + `npm run daemon` on **their** Mac  
5. Stable tunnel to their daemon → `/daemon …`

They never touch your Cursor.

## Commands (chat)

| Command | Where | Meaning |
|---------|--------|---------|
| `/start` | Serverless | Owner / allowlist |
| `/daemon <url> <secret>` | Serverless | Bind Mac daemon |
| `/new` `/cwd` `/sessions` `/status` `/cancel` | Mac via fetch | Workspace / agent |
| `/app` | Serverless | Mini App hosting note |
| free text | Mac | Active session prompt |

## Mini App

Static files in [`webapp/`](webapp/) deploy with `tgcloud push` to `https://app….tgcloud.ai/`.  
Front-end calls `Telegram.WebApp.Serverless.call('state'|'active'|'prompt')` → [`tgcloud/endpoints/`](tgcloud/endpoints/).

## Legacy

- `npm run bot:legacy` — old `getUpdates` poller (conflicts with Serverless webhook)
- Local `src/webapp-server.ts` + trycloudflare — optional; not used in hybrid mode

## Layout

| Path | Role |
|------|------|
| `tgcloud/` | Serverless handlers, endpoints, schema |
| `src/daemon.ts` | Mac HTTP API for Serverless |
| `src/inbound.ts` | Shared command/prompt handling |
| `src/notify.ts` / `composer-*.ts` | Stop-hook → TG / Composer |
| `src/agent.ts` | `@cursor/sdk` |
| `webapp/` | Mini App UI (tgcloud static) |
| `docs/serverless.md` | Deploy spike |

## Uninstall launchd (if used)

```bash
launchctl bootout gui/$(id -u)/com.tg-bot.cursor
rm ~/Library/LaunchAgents/com.tg-bot.cursor.plist
```
