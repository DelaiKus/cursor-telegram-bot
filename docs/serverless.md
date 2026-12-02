# Telegram Serverless spike & deploy

Official docs: https://core.telegram.org/bots/serverless

## Access

1. Open [@BotFather](https://t.me/BotFather) → your bot → **Serverless** → turn **On**
2. **CLI Access** → copy `app:…` token
3. In this repo:

```bash
npm install
npx tgcloud login    # paste CLI token
npx tgcloud push     # deploy handlers + webapp/
npx tgcloud migrate  # apply tgcloud/schema.js
npx tgcloud webhook  # should be In sync with handlers/message
```

If Serverless is invite-only on your account, request access in BotFather; local `tgcloud/` code is ready to push once unlocked.

## After push

1. Mac: set `DAEMON_SECRET` in `~/.cursor/telegram-notify.env`, run `npm run daemon`
2. Expose `127.0.0.1:8790` with a **stable** HTTPS URL (named cloudflared tunnel or Tailscale Serve) — not trycloudflare ephemeral
3. In Telegram: `/daemon https://your-stable-url SECRET`
4. `/start`, then `/status` / free text

Do **not** run `npm run bot` (getUpdates) while Serverless webhook is active.
