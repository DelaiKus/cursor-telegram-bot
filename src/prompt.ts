import { basename } from "node:path";
import { runAgentPrompt, pickFilesForTelegram } from "./agent.js";
import { enqueueComposerDelivery } from "./composer-inbox.js";
import {
  bindMessagesToSession,
  loadState,
  sessionFromReply,
  type Session,
} from "./state.js";
import { sendDocument, sendMessage } from "./telegram.js";

export async function deliverAgentResult(opts: {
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
        "[prompt] composer inbox:",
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
        "[prompt] sendDocument:",
        err instanceof Error ? err.message : err,
      );
    }
  }
}

/** Run a user prompt against a session (Composer inbox or SDK). */
export async function handlePrompt(opts: {
  token: string;
  chatId: string;
  text: string;
  session: Session;
  replyToMessageId?: number;
  /** Prefixed in TG ack when request came from Mini App */
  via?: "webapp" | "chat";
}): Promise<{ mode: "composer" | "sdk"; waiting?: boolean }> {
  const forceSdk =
    opts.text.startsWith("/sdk ") || opts.text.startsWith("/sdk\n");
  const prompt = forceSdk
    ? opts.text.replace(/^\/sdk\s*/, "").trim()
    : opts.text;
  const viaTag = opts.via === "webapp" ? "📱 Mini App\n" : "";

  if (opts.session.conversationId?.trim() && !forceSdk) {
    enqueueComposerDelivery({
      conversationId: opts.session.conversationId,
      userText: prompt,
      sdkStatus: "direct",
    });
    const { getExpectingDeadline } = await import("./composer-inbox.js");
    const waiting = Boolean(
      getExpectingDeadline(opts.session.conversationId),
    );
      await sendMessage(
      opts.token,
      opts.chatId,
      viaTag +
        (waiting
          ? [
              "✓ Принято → Composer (сейчас ждёт)",
              `Чат: ${opts.session.conversationId.slice(0, 8)}…`,
              "",
              "Не пиши и не печатай в Composer — иначе followup может пропасть.",
              "Если не всплыло: в том чате отправь «.» — очередь повторит доставку.",
            ].join("\n")
          : [
              "✓ В очереди на Composer",
              `Чат: ${opts.session.conversationId.slice(0, 8)}…`,
              "",
              "Cursor сейчас НЕ ждёт этот чат.",
              "Открой тот чат и после stop-уведомления ответь в TG,",
              "либо в Composer отправь «.» — подтянется очередь.",
              "Доставка подтверждается по transcript (не только по ack).",
            ].join("\n")),
      { replyToMessageId: opts.replyToMessageId },
    );
    return { mode: "composer", waiting };
  }

  await sendMessage(
    opts.token,
    opts.chatId,
    `${viaTag}SDK: Working on ${basename(opts.session.cwd)}…`,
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
  return { mode: "sdk" };
}
