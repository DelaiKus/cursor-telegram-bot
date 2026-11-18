import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { applyEnvToProcess, loadConfig } from "./config.js";
import { sendDocument, sendMessage } from "./telegram.js";
import {
  loadTurnFromTranscript,
  selectSendableFiles,
} from "./transcript.js";
import {
  bindMessagesToSession,
  makeSessionKey,
  upsertSession,
} from "./state.js";
import { setExpectingReply } from "./composer-inbox.js";

type StopHookPayload = {
  status?: "completed" | "aborted" | "error" | string;
  conversation_id?: string;
  generation_id?: string;
  workspace_roots?: string[];
  hook_event_name?: string;
  model?: string;
  loop_count?: number;
  transcript_path?: string | null;
};

/** Soft cap so one agent turn doesn't spam Telegram with a novel. */
const MAX_REPLY_CHARS = 3500;

function readStdin(): string {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 20).trimEnd()}\n\n… (truncated)`;
}

function envFlag(name: string, defaultValue: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return defaultValue;
  return !["0", "false", "no", "off"].includes(raw.toLowerCase());
}

function envInt(name: string, defaultValue: number): number {
  const raw = process.env[name];
  if (!raw) return defaultValue;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : defaultValue;
}

function formatHeader(payload: StopHookPayload): string {
  const status = payload.status ?? "completed";
  const roots = payload.workspace_roots ?? [];
  const workspace =
    roots.length > 0
      ? roots.map((r) => basename(r.replace(/\/$/, "") || r)).join(", ")
      : "unknown";
  const conv = payload.conversation_id
    ? payload.conversation_id.slice(0, 8)
    : "—";

  const lines = [
    `Cursor agent finished: ${status}`,
    `Workspace: ${workspace}`,
    `Conversation: ${conv}`,
    "",
    "↪ Reply to THIS message → текст попадёт ПРЯМО в этот Composer-чат",
    "(Cursor подождёт ответ; SDK не вызывается).",
  ];

  if (payload.model) {
    lines.splice(3, 0, `Model: ${payload.model}`);
  }

  return lines.join("\n");
}

function formatBody(opts: {
  header: string;
  userPrompt?: string;
  reply?: string;
  fileNames?: string[];
  skipped?: string[];
}): string {
  const parts = [opts.header];

  if (opts.userPrompt) {
    parts.push("", "You asked:", truncate(opts.userPrompt, 500));
  }

  if (opts.reply) {
    parts.push("", "Reply:", truncate(opts.reply, MAX_REPLY_CHARS));
  } else {
    parts.push("", "(no assistant reply found in transcript)");
  }

  if (opts.fileNames && opts.fileNames.length > 0) {
    parts.push("", "Files:", ...opts.fileNames.map((n) => `• ${n}`));
  }

  if (opts.skipped && opts.skipped.length > 0) {
    parts.push("", "Skipped:", ...opts.skipped.map((n) => `• ${n}`));
  }

  return parts.join("\n");
}

async function main(): Promise<void> {
  applyEnvToProcess();
  const raw = readStdin().trim();
  let payload: StopHookPayload = {};

  if (raw) {
    try {
      payload = JSON.parse(raw) as StopHookPayload;
    } catch (err) {
      console.error(
        "[telegram-notify] invalid JSON on stdin:",
        err instanceof Error ? err.message : err,
      );
      process.exit(0);
    }
  }

  try {
    const { token, chatId } = loadConfig({ requireChatId: true });
    const turn = loadTurnFromTranscript({
      transcriptPath: payload.transcript_path,
      conversationId: payload.conversation_id,
    });

    const cwd =
      payload.workspace_roots?.find((r) => r && r.length > 0) ?? undefined;

    const sendFiles = envFlag("TELEGRAM_SEND_FILES", true);
    const { files, skipped } = sendFiles
      ? selectSendableFiles(turn?.changedFiles ?? [], {
          maxFiles: envInt("TELEGRAM_MAX_FILES", 10),
          maxBytes: envInt("TELEGRAM_MAX_FILE_BYTES", 10 * 1024 * 1024),
        })
      : { files: [], skipped: [] };

    const text = formatBody({
      header: formatHeader(payload),
      userPrompt: turn?.userPrompt,
      reply: turn?.reply,
      fileNames: files.map((f) => basename(f.path)),
      skipped: skipped.length ? skipped : undefined,
    });

    const messageIds = await sendMessage(token, chatId, text);

    if (cwd) {
      const sessionKey = makeSessionKey({
        cwd,
        conversationId: payload.conversation_id,
      });
      upsertSession({
        sessionKey,
        cwd,
        conversationId: payload.conversation_id,
        source: "ide",
        busy: false,
      });
      bindMessagesToSession(messageIds, sessionKey);

      if (payload.conversation_id) {
        // How long Composer waits after notify for a TG reply (dog-walk: set 1800+)
        const waitSec = envInt("TELEGRAM_COMPOSER_WAIT_SEC", 300);
        setExpectingReply(payload.conversation_id, waitSec);
      }

      for (const file of files) {
        try {
          const mid = await sendDocument(
            token,
            chatId,
            file.path,
            basename(file.path),
          );
          if (mid != null) bindMessagesToSession([mid], sessionKey);
        } catch (err) {
          console.error(
            "[telegram-notify] sendDocument:",
            err instanceof Error ? err.message : err,
          );
        }
      }
    } else {
      for (const file of files) {
        try {
          await sendDocument(token, chatId, file.path, basename(file.path));
        } catch (err) {
          console.error(
            "[telegram-notify] sendDocument:",
            err instanceof Error ? err.message : err,
          );
        }
      }
    }
  } catch (err) {
    console.error(
      "[telegram-notify]",
      err instanceof Error ? err.message : err,
    );
  }
}

main();
