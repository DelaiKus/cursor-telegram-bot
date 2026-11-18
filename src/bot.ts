import { basename } from "node:path";
import { existsSync } from "node:fs";
import {
  applyEnvToProcess,
  loadConfig,
  saveConfig,
  CONFIG_PATH,
} from "./config.js";
import {
  cancelSession,
  listSessionsSummary,
  pickFilesForTelegram,
  resetSessionAgent,
  runAgentPrompt,
} from "./agent.js";
import {
  bindMessagesToSession,
  loadState,
  makeSessionKey,
  sessionFromReply,
  upsertSession,
  type Session,
} from "./state.js";
import { sendDocument, sendMessage, telegramApi } from "./telegram.js";
import { enqueueComposerDelivery } from "./composer-inbox.js";

type TgMessage = {
  message_id: number;
  chat: { id: number; type: string };
  text?: string;
  caption?: string;
  reply_to_message?: { message_id: number; text?: string; caption?: string };
  from?: { username?: string; first_name?: string };
};

type Update = {
  update_id: number;
  message?: TgMessage;
};

function authorized(chatId: string, saved: string): boolean {
  return Boolean(saved) && chatId === saved;
}

async function deliverAgentResult(opts: {
  token: string;
  chatId: string;
  session: Session;
  replyToMessageId?: number;
  userText: string;
  result: Awaited<ReturnType<typeof runAgentPrompt>>;
}): Promise<void> {
  const header = [
    `SDK agent: ${opts.result.status}`,
    `Workspace: ${basename(opts.session.cwd)}`,
    `Session: ${opts.session.sessionKey.slice(0, 48)}`,
    "",
    "Reply:",
    opts.result.reply.slice(0, 3500),
  ].join("\n");

  const { files, skipped } = pickFilesForTelegram(opts.result.changedFiles);
  let text = header;
  if (files.length) {
    text +=
      "\n\nFiles:\n" + files.map((f) => `• ${basename(f.path)}`).join("\n");
  }
  if (skipped.length) {
    text += "\n\nSkipped:\n" + skipped.map((s) => `• ${s}`).join("\n");
  }

  const ids = await sendMessage(opts.token, opts.chatId, text, {
    replyToMessageId: opts.replyToMessageId,
  });
  bindMessagesToSession(ids, opts.session.sessionKey);

  if (opts.session.conversationId?.trim()) {
    try {
      enqueueComposerDelivery({
        conversationId: opts.session.conversationId,
        userText: opts.userText,
        sdkReply: opts.result.reply,
        sdkStatus: opts.result.status,
      });
    } catch (err) {
      console.error(
        "[bot] composer inbox:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  for (const file of files) {
    try {
      const mid = await sendDocument(
        opts.token,
        opts.chatId,
        file.path,
        basename(file.path),
        { replyToMessageId: opts.replyToMessageId },
      );
      if (mid != null) bindMessagesToSession([mid], opts.session.sessionKey);
    } catch (err) {
      console.error(
        "[bot] sendDocument:",
        err instanceof Error ? err.message : err,
      );
    }
  }
}

async function handlePrompt(opts: {
  token: string;
  chatId: string;
  text: string;
  session: Session;
  replyToMessageId?: number;
}): Promise<void> {
  const forceSdk =
    opts.text.startsWith("/sdk ") || opts.text.startsWith("/sdk\n");
  const prompt = forceSdk
    ? opts.text.replace(/^\/sdk\s*/, "").trim()
    : opts.text;

  // Direct path: Telegram → Composer inbox (no SDK), when session is tied to a chat
  if (opts.session.conversationId?.trim() && !forceSdk) {
    try {
      enqueueComposerDelivery({
        conversationId: opts.session.conversationId,
        userText: prompt,
        sdkStatus: "direct",
      });
      await sendMessage(
        opts.token,
        opts.chatId,
        [
          "✓ Принято → Composer",
          `Чат: ${opts.session.conversationId.slice(0, 8)}…`,
          `Workspace: ${basename(opts.session.cwd)}`,
          "",
          "Если Cursor ждёт reply после stop — сообщение уйдёт туда сейчас.",
          "Форс SDK: начни сообщение с /sdk ",
        ].join("\n"),
        { replyToMessageId: opts.replyToMessageId },
      );
    } catch (err) {
      await sendMessage(
        opts.token,
        opts.chatId,
        `Error: ${err instanceof Error ? err.message : String(err)}`,
        { replyToMessageId: opts.replyToMessageId },
      );
    }
    return;
  }

  await sendMessage(
    opts.token,
    opts.chatId,
    `SDK: Working on ${basename(opts.session.cwd)}…`,
    { replyToMessageId: opts.replyToMessageId },
  );

  try {
    const result = await runAgentPrompt(prompt || opts.text, opts.session);
    const latest =
      sessionFromReply(opts.replyToMessageId) ??
      loadState().sessions[opts.session.sessionKey] ??
      opts.session;
    await deliverAgentResult({
      token: opts.token,
      chatId: opts.chatId,
      session: { ...latest, agentId: result.agentId || latest.agentId },
      replyToMessageId: opts.replyToMessageId,
      userText: prompt || opts.text,
      result,
    });
  } catch (err) {
    await sendMessage(
      opts.token,
      opts.chatId,
      `Error: ${err instanceof Error ? err.message : String(err)}`,
      { replyToMessageId: opts.replyToMessageId },
    );
  }
}

function resolveSessionForMessage(msg: TgMessage): {
  session: Session | null;
  error?: string;
} {
  const replyId = msg.reply_to_message?.message_id;
  if (replyId != null) {
    const session = sessionFromReply(replyId);
    if (!session) {
      return {
        session: null,
        error:
          "This message is not linked to a Cursor session. Reply to a bot notification (or send /cwd /path first).",
      };
    }
    return { session };
  }

  // No reply-to: only allow if exactly one recent non-busy session, else ask to reply
  const state = loadState();
  const sessions = Object.values(state.sessions).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  if (sessions.length === 1 && sessions[0]) {
    return { session: sessions[0] };
  }
  return {
    session: null,
    error:
      "Reply to a specific bot message to choose which Cursor session to continue.\nOr /cwd /path/to/repo to start a new one.",
  };
}

async function main(): Promise<void> {
  applyEnvToProcess();
  const { token, chatId: savedChatId } = loadConfig({
    requireChatId: false,
    requireCursorApiKey: false,
  });

  saveConfig({ token });

  console.log(`Bot started. Config: ${CONFIG_PATH}`);
  console.log("Routing: reply to a notification to target that session.");
  console.log("Press Ctrl+C to stop.\n");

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
      const message = err instanceof Error ? err.message : String(err);
      console.error("[bot] getUpdates error:", message);
      // Common when a second instance briefly competes for polling
      await new Promise((r) => setTimeout(r, 2000));
      continue;
    }

    for (const update of updates) {
      offset = update.update_id + 1;
      const msg = update.message;
      if (!msg) continue;

      const chatId = String(msg.chat.id);
      const text = (msg.text ?? msg.caption ?? "").trim();
      if (!text) continue;

      // /start always allowed
      if (text === "/start" || text.startsWith("/start ")) {
        saveConfig({ token, chatId });
        const ids = await sendMessage(
          token,
          chatId,
          [
            "Cursor notify + SDK bot connected.",
            "",
            "How routing works:",
            "1) Cursor finishes → you get a TG message",
            "2) Reply to THAT message → continues that session",
            "",
            "Commands: /status /cwd /new /cancel /help",
          ].join("\n"),
        );
        console.log(`Registered chat_id=${chatId} msgs=${ids.join(",")}`);
        continue;
      }

      const cfg = loadConfig({ requireChatId: false });
      if (!authorized(chatId, cfg.chatId)) {
        await sendMessage(
          token,
          chatId,
          "Unauthorized. Send /start from your account first.",
        );
        continue;
      }

      if (text === "/help") {
        await sendMessage(
          token,
          chatId,
          [
            "Reply to a bot notification to continue that Cursor session.",
            "",
            "/cwd <path> — set/create session for a workspace (reply-to optional)",
            "/new — reset SDK agent for the replied session (keep cwd)",
            "/cancel — cancel in-flight run for replied session",
            "/status — show sessions",
          ].join("\n"),
        );
        continue;
      }

      if (text === "/status") {
        const state = loadState();
        await sendMessage(
          token,
          chatId,
          [
            `chat_id=${cfg.chatId}`,
            `default cwd=${state.cwd ?? "—"}`,
            `CURSOR_API_KEY=${cfg.cursorApiKey ? "set" : "MISSING"}`,
            "",
            "Sessions:",
            listSessionsSummary(),
          ].join("\n"),
        );
        continue;
      }

      if (text.startsWith("/cwd")) {
        const path = text.replace(/^\/cwd\s*/, "").trim();
        if (!path || !existsSync(path)) {
          await sendMessage(
            token,
            chatId,
            "Usage: /cwd /absolute/path/to/repo\nPath must exist.",
          );
          continue;
        }
        const replyId = msg.reply_to_message?.message_id;
        const existing = replyId != null ? sessionFromReply(replyId) : null;
        const sessionKey =
          existing?.sessionKey ??
          makeSessionKey({ cwd: path, conversationId: undefined });
        const session = upsertSession({
          sessionKey,
          cwd: path,
          agentId: existing?.agentId,
          conversationId: existing?.conversationId,
          source: existing?.source ?? "sdk",
          busy: false,
        });
        const ids = await sendMessage(
          token,
          chatId,
          `Workspace set: ${path}\nReply to this message (or notifications) to run tasks here.`,
          { replyToMessageId: replyId },
        );
        bindMessagesToSession(ids, session.sessionKey);
        continue;
      }

      if (text === "/new" || text.startsWith("/new ")) {
        const { session, error } = resolveSessionForMessage(msg);
        if (!session) {
          await sendMessage(token, chatId, error ?? "No session.");
          continue;
        }
        resetSessionAgent(session.sessionKey);
        const ids = await sendMessage(
          token,
          chatId,
          `New SDK conversation for ${basename(session.cwd)}. Previous agentId cleared.`,
          { replyToMessageId: msg.reply_to_message?.message_id },
        );
        bindMessagesToSession(ids, session.sessionKey);
        continue;
      }

      if (text === "/cancel" || text.startsWith("/cancel ")) {
        const { session, error } = resolveSessionForMessage(msg);
        if (!session) {
          await sendMessage(token, chatId, error ?? "No session.");
          continue;
        }
        const result = await cancelSession(session.sessionKey);
        await sendMessage(token, chatId, result, {
          replyToMessageId: msg.reply_to_message?.message_id,
        });
        continue;
      }

      if (text.startsWith("/")) {
        await sendMessage(
          token,
          chatId,
          "Unknown command. /help for the list.",
        );
        continue;
      }

      // Free-text prompt → must be routed
      const { session, error } = resolveSessionForMessage(msg);
      if (!session) {
        await sendMessage(token, chatId, error ?? "No session.");
        continue;
      }

      // Fire and continue polling (don't block getUpdates for other sessions)
      void handlePrompt({
        token,
        chatId,
        text,
        session,
        replyToMessageId: msg.reply_to_message?.message_id ?? msg.message_id,
      });
    }
  }
}

process.on("uncaughtException", (err) => {
  console.error("[bot] uncaughtException:", err);
});
process.on("unhandledRejection", (err) => {
  console.error("[bot] unhandledRejection:", err);
});

main().catch((err) => {
  console.error("[bot] fatal:", err instanceof Error ? err.message : err);
  process.exit(1);
});
