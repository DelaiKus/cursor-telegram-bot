import { api } from "sdk";
import { ensureOwner, isAllowed } from "../lib/auth.js";
import { HELP_TEXT } from "../lib/help.js";
import { callMac, callMacGet, recordJob } from "../lib/mac.js";
import { getDaemonConfig, setSetting } from "../lib/settings.js";

function textOf(message) {
  return (message.text ?? message.caption ?? "").trim();
}

export default async function (message) {
  const chatId = String(message.chat.id);
  const text = textOf(message);
  if (!text) return;

  if (text === "/start" || text.startsWith("/start ")) {
    const { owner, created } = await ensureOwner(chatId);
    const cfg = await getDaemonConfig();
    await api.sendMessage({
      chat_id: message.chat.id,
      text: [
        created
          ? "Бот подключён. Ты owner этого Serverless-проекта."
          : owner
            ? "Снова на связи (owner)."
            : "Снова на связи.",
        cfg.macBaseUrl
          ? `Mac daemon: ${cfg.macBaseUrl}`
          : "Mac daemon ещё не задан → /daemon https://… SECRET",
        "",
        HELP_TEXT,
      ].join("\n"),
    });
    // Best-effort: register chat on Mac so notify/allowlist stay aligned
    if (cfg.macBaseUrl) {
      await callMac("/v1/register", { chatId });
    }
    return;
  }

  if (!(await isAllowed(chatId))) {
    await api.sendMessage({
      chat_id: message.chat.id,
      text: "Нет доступа. Owner должен добавить chat_id или ты — первый /start.",
    });
    return;
  }

  if (text === "/help" || text.startsWith("/help ")) {
    await api.sendMessage({ chat_id: message.chat.id, text: HELP_TEXT });
    return;
  }

  if (text === "/daemon" || text.startsWith("/daemon ")) {
    const cfg = await getDaemonConfig();
    if (cfg.ownerChatId && cfg.ownerChatId !== chatId) {
      await api.sendMessage({
        chat_id: message.chat.id,
        text: "Только owner может менять /daemon.",
      });
      return;
    }
    const rest = text.replace(/^\/daemon\s*/, "").trim();
    if (!rest || rest === "status") {
      await api.sendMessage({
        chat_id: message.chat.id,
        text: cfg.macBaseUrl
          ? `Mac daemon: ${cfg.macBaseUrl}\nSecret: ${cfg.daemonSecret ? "set" : "missing"}`
          : "Не задан. /daemon https://your-public-url SECRET",
      });
      return;
    }
    const parts = rest.split(/\s+/);
    const url = parts[0];
    const secret = parts.slice(1).join(" ").trim();
    if (!/^https:\/\//i.test(url) || !secret) {
      await api.sendMessage({
        chat_id: message.chat.id,
        text: "Использование: /daemon https://stable-tunnel.example my-secret",
      });
      return;
    }
    await setSetting("mac_base_url", url.replace(/\/$/, ""));
    await setSetting("daemon_secret", secret);
    const ping = await callMacGet("/v1/health");
    await api.sendMessage({
      chat_id: message.chat.id,
      text: ping.ok
        ? `✓ Daemon привязан: ${url}\nhealth ok`
        : `Сохранено: ${url}\nНо health не ок: ${ping.error}`,
    });
    return;
  }

  if (text === "/app" || text.startsWith("/app ")) {
    await api.sendMessage({
      chat_id: message.chat.id,
      text: [
        "Mini App хостится Telegram Serverless (после npx tgcloud push).",
        "Открой кнопку меню бота или URL из вывода push (https://app….tgcloud.ai/).",
        "Локальный trycloudflare для UI больше не нужен.",
      ].join("\n"),
    });
    return;
  }

  // Everything else → Mac daemon
  const replyTo = message.reply_to_message?.message_id ?? null;
  const payload = {
    chatId,
    text,
    messageId: message.message_id,
    replyToMessageId: replyTo,
  };

  const isCommand = text.startsWith("/");
  const path = isCommand ? "/v1/command" : "/v1/prompt";
  const result = await callMac(path, payload);
  await recordJob({
    chatId,
    kind: isCommand ? "command" : "prompt",
    payload,
    status: result.ok ? "accepted" : result.offline ? "offline" : "error",
    error: result.ok ? null : result.error,
  });

  if (!result.ok) {
    await api.sendMessage({
      chat_id: message.chat.id,
      text: result.error || "Mac daemon error",
      reply_to_message_id: message.message_id,
    });
    return;
  }

  // Daemon usually replies in chat itself; if it returned a message, relay it.
  const reply = result.data?.message;
  if (typeof reply === "string" && reply.trim()) {
    await api.sendMessage({
      chat_id: message.chat.id,
      text: reply,
      reply_to_message_id: message.message_id,
    });
  }
}
