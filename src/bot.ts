/**
 * Legacy long-poll bot (getUpdates).
 *
 * Prefer the hybrid mode from the Serverless plan:
 *   - Telegram inbound: tgcloud handlers (`npx tgcloud push`)
 *   - Mac Cursor bridge: `npm run daemon`
 *
 * Running this file while Serverless webhook is active causes
 * getUpdates Conflict. Use only if Serverless is off for this bot.
 */
import { applyEnvToProcess, loadConfig, saveConfig, CONFIG_PATH } from "./config.js";
import { handleInbound } from "./inbound.js";
import { telegramApi } from "./telegram.js";
import {
  confirmSubmittedFollowups,
  reopenLikelyDroppedDeliveries,
} from "./composer-confirm.js";

type TgMessage = {
  message_id: number;
  chat: { id: number; type: string };
  text?: string;
  caption?: string;
  reply_to_message?: { message_id: number };
};

type Update = {
  update_id: number;
  message?: TgMessage;
};

async function main(): Promise<void> {
  applyEnvToProcess();
  const { token } = loadConfig({
    requireChatId: false,
    requireCursorApiKey: false,
  });
  saveConfig({ token });

  console.warn(
    "[bot] LEGACY getUpdates mode. Prefer: npm run daemon + npx tgcloud push",
  );
  console.log(`Config: ${CONFIG_PATH}`);

  try {
    reopenLikelyDroppedDeliveries();
  } catch {
    /* ignore */
  }
  setInterval(() => {
    try {
      confirmSubmittedFollowups();
    } catch {
      /* ignore */
    }
  }, 4000).unref();

  let offset = 0;
  for (;;) {
    let updates: Update[] = [];
    try {
      updates = await telegramApi<Update[]>(token, "getUpdates", {
        offset,
        timeout: 30,
        allowed_updates: ["message"],
      });
    } catch (err) {
      console.error(
        "[bot] getUpdates:",
        err instanceof Error ? err.message : err,
      );
      await new Promise((r) => setTimeout(r, 2000));
      continue;
    }

    for (const update of updates) {
      offset = update.update_id + 1;
      const msg = update.message;
      if (!msg) continue;
      const text = (msg.text ?? msg.caption ?? "").trim();
      if (!text) continue;
      const chatId = String(msg.chat.id);

      if (text === "/start" || text.startsWith("/start ")) {
        saveConfig({ token, chatId });
        await handleInbound({
          chatId,
          text: "/help",
          messageId: msg.message_id,
        });
        continue;
      }

      const cfg = loadConfig({ requireChatId: false });
      if (cfg.chatId && cfg.chatId !== chatId) {
        await telegramApi(token, "sendMessage", {
          chat_id: chatId,
          text: "Нет доступа. /start из своего аккаунта (legacy single-user).",
        });
        continue;
      }
      if (!cfg.chatId) saveConfig({ token, chatId });

      void handleInbound({
        chatId,
        text,
        messageId: msg.message_id,
        replyToMessageId: msg.reply_to_message?.message_id,
        via: "chat",
      });
    }
  }
}

main().catch((err) => {
  console.error("[bot] fatal:", err instanceof Error ? err.message : err);
  process.exit(1);
});
