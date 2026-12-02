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

function formatBody(opts: {
  userPrompt?: string;
  reply?: string;
}): string {
  const parts: string[] = [];

  if (opts.userPrompt) {
    parts.push("You:", truncate(opts.userPrompt, 500));
  }

  if (opts.reply) {
    if (parts.length) parts.push("");
    parts.push("Cursor:", truncate(opts.reply, MAX_REPLY_CHARS));
  } else if (!opts.userPrompt) {
    parts.push("(нет текста ответа)");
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
    const { files } = sendFiles
      ? selectSendableFiles(turn?.changedFiles ?? [], {
          maxFiles: envInt("TELEGRAM_MAX_FILES", 10),
          maxBytes: envInt("TELEGRAM_MAX_FILE_BYTES", 10 * 1024 * 1024),
        })
      : { files: [] };

    // Skip aborted/error noise unless there is something useful to show
    if (
      payload.status &&
      payload.status !== "completed" &&
      !turn?.reply &&
      files.length === 0
    ) {
      return;
    }

    const text = formatBody({
      userPrompt: turn?.userPrompt,
      reply: turn?.reply,
    });
    if (!text.trim()) return;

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
