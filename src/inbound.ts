import { existsSync } from "node:fs";
import { basename } from "node:path";
import { cancelSession, listSessionsSummary } from "./agent.js";
import {
  bindMessagesToSession,
  createSdkSession,
  getActiveSession,
  loadState,
  makeSessionKey,
  sessionFromReply,
  setActiveSession,
  shortSessionLabel,
  upsertSession,
  type Session,
} from "./state.js";
import { handlePrompt } from "./prompt.js";
import { sendMessage } from "./telegram.js";
import { loadConfig, saveConfig } from "./config.js";

const HELP_TEXT = [
  "Mac daemon online.",
  "/new [path] — новая SDK-сессия",
  "/cwd <path> — workspace",
  "/sessions — список",
  "/status — статус",
  "/cancel — отменить run",
  "/help — справка",
].join("\n");

export type InboundMessage = {
  chatId: string;
  text: string;
  messageId?: number;
  replyToMessageId?: number | null;
  via?: "chat" | "webapp";
  sessionKey?: string;
};

function resolveSession(opts: {
  replyToMessageId?: number | null;
  sessionKey?: string;
}): { session: Session | null; error?: string } {
  if (opts.sessionKey) {
    const s = loadState().sessions[opts.sessionKey];
    if (!s) return { session: null, error: "session not found" };
    setActiveSession(s.sessionKey);
    return { session: s };
  }
  if (opts.replyToMessageId != null) {
    const session = sessionFromReply(opts.replyToMessageId);
    if (!session) {
      return {
        session: null,
        error:
          "Сообщение не привязано к сессии. Reply на уведомление бота или /new.",
      };
    }
    setActiveSession(session.sessionKey);
    return { session };
  }
  const active = getActiveSession();
  if (active) return { session: active };
  const sessions = Object.values(loadState().sessions).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  if (sessions.length === 1 && sessions[0]) {
    setActiveSession(sessions[0].sessionKey);
    return { session: sessions[0] };
  }
  return {
    session: null,
    error:
      "Нет активной сессии.\n/new [/path/to/repo] — начать новую\nили reply на сообщение бота.",
  };
}

function sessionsPayload() {
  const state = loadState();
  const sessions = Object.values(state.sessions)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((s) => {
      const kind = s.conversationId ? "composer" : "sdk";
      const idShort = (s.conversationId ?? s.sessionKey)
        .replace(/^.*:/, "")
        .slice(0, 8);
      return {
        sessionKey: s.sessionKey,
        label: shortSessionLabel(s),
        name: s.cwd.split("/").filter(Boolean).pop() ?? s.cwd,
        kind,
        idShort,
        cwd: s.cwd,
        busy: s.busy,
        active: s.sessionKey === state.activeSessionKey,
        updatedAt: s.updatedAt,
      };
    });
  return {
    ok: true,
    cwd: state.cwd ?? null,
    activeSessionKey: state.activeSessionKey ?? null,
    cursorApiKey: Boolean(loadConfig({ requireChatId: false }).cursorApiKey),
    sessions,
  };
}

/**
 * Handle a Telegram text command or free-text prompt on the Mac.
 * Returns { message? } when Serverless should relay text; otherwise daemon
 * already sent Telegram messages itself.
 */
export async function handleInbound(
  msg: InboundMessage,
): Promise<{ ok: true; message?: string; note?: string; queued?: boolean }> {
  const { token } = loadConfig({ requireChatId: false });
  const chatId = String(msg.chatId);
  const text = (msg.text ?? "").trim();
  if (!text) return { ok: true, message: "empty" };

  // Keep TELEGRAM_CHAT_ID aligned for stop-hook notify
  saveConfig({ token, chatId });

  if (text === "/help" || text.startsWith("/help ")) {
    await sendMessage(token, chatId, HELP_TEXT);
    return { ok: true };
  }

  if (text === "/status" || text.startsWith("/status ")) {
    const state = loadState();
    const active = getActiveSession();
    const cfg = loadConfig({ requireChatId: false });
    await sendMessage(
      token,
      chatId,
      [
        `mode: mac-daemon`,
        `default cwd: ${state.cwd ?? "—"}`,
        `active: ${active ? shortSessionLabel(active) : "—"}`,
        `CURSOR_API_KEY: ${cfg.cursorApiKey ? "ok" : "MISSING"}`,
        "",
        "Sessions:",
        listSessionsSummary(),
      ].join("\n"),
    );
    return { ok: true };
  }

  if (text === "/sessions" || text.startsWith("/sessions ")) {
    await sendMessage(
      token,
      chatId,
      ["Сессии:", listSessionsSummary()].join("\n"),
    );
    return { ok: true };
  }

  if (text.startsWith("/cwd")) {
    const path = text.replace(/^\/cwd\s*/, "").trim();
    if (!path || !existsSync(path)) {
      await sendMessage(token, chatId, "Использование: /cwd /absolute/path/to/repo");
      return { ok: true };
    }
    const active = getActiveSession();
    const session = upsertSession({
      sessionKey:
        active?.sessionKey ??
        makeSessionKey({ cwd: path, conversationId: undefined }),
      cwd: path,
      agentId: active?.agentId,
      conversationId: active?.conversationId,
      source: active?.source ?? "sdk",
      busy: false,
      setActive: true,
    });
    const ids = await sendMessage(
      token,
      chatId,
      `Workspace: ${path}\nСессия: ${shortSessionLabel(session)}\nПиши текст или /new.`,
    );
    bindMessagesToSession(ids, session.sessionKey);
    return { ok: true };
  }

  if (text === "/new" || text.startsWith("/new ")) {
    const arg = text.replace(/^\/new\s*/, "").trim();
    const state = loadState();
    const cwd = arg || state.cwd || getActiveSession()?.cwd || "";
    if (!cwd || !existsSync(cwd)) {
      await sendMessage(
        token,
        chatId,
        [
          "Нужен путь к репо.",
          "/new /absolute/path/to/repo",
          "или сначала /cwd /path, потом /new",
        ].join("\n"),
      );
      return { ok: true };
    }
    const session = createSdkSession(cwd);
    const ids = await sendMessage(
      token,
      chatId,
      [
        "Новая SDK-сессия.",
        `Workspace: ${cwd}`,
        `Сессия: ${shortSessionLabel(session)}`,
        "",
        "Пиши обычным текстом — задачи пойдут сюда (не в Composer).",
      ].join("\n"),
    );
    bindMessagesToSession(ids, session.sessionKey);
    return { ok: true };
  }

  if (text === "/cancel" || text.startsWith("/cancel ")) {
    const { session, error } = resolveSession({
      replyToMessageId: msg.replyToMessageId,
      sessionKey: msg.sessionKey,
    });
    if (!session) {
      await sendMessage(token, chatId, error ?? "Нет сессии.");
      return { ok: true };
    }
    const result = await cancelSession(session.sessionKey);
    await sendMessage(token, chatId, result, {
      replyToMessageId: msg.replyToMessageId ?? undefined,
    });
    return { ok: true };
  }

  if (text.startsWith("/")) {
    await sendMessage(token, chatId, `Неизвестная команда.\n\n${HELP_TEXT}`);
    return { ok: true };
  }

  const { session, error } = resolveSession({
    replyToMessageId: msg.replyToMessageId,
    sessionKey: msg.sessionKey,
  });
  if (!session) {
    await sendMessage(token, chatId, error ?? "No session.");
    return { ok: true };
  }

  void handlePrompt({
    token,
    chatId,
    text,
    session,
    replyToMessageId: msg.replyToMessageId ?? msg.messageId,
    via: msg.via === "webapp" ? "webapp" : "chat",
  });

  return {
    ok: true,
    queued: true,
    note: `Queued → ${basename(session.cwd)} (${session.conversationId ? "composer" : "sdk"})`,
  };
}

export { sessionsPayload, HELP_TEXT };
