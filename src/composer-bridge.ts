import { readFileSync } from "node:fs";
import {
  clearExpectingReply,
  formatComposerFollowup,
  getExpectingDeadline,
  markSubmitted,
  peekPendingForConversation,
  setExpectingReply,
  type ComposerInboxItem,
} from "./composer-inbox.js";
import { confirmSubmittedFollowups } from "./composer-confirm.js";

type StopHookPayload = {
  status?: string;
  conversation_id?: string;
  transcript_path?: string | null;
};

function readStdin(): string {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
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

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function emitFollowup(pending: ComposerInboxItem): void {
  const followup_message = formatComposerFollowup(pending);
  process.stdout.write(JSON.stringify({ followup_message }));
  // Do NOT mark delivered here — Cursor often drops followups when the
  // user is typing. Bot confirms via transcript (composer-confirm).
  markSubmitted(pending.id);
}

async function main(): Promise<void> {
  if (!envFlag("TELEGRAM_COMPOSER_SYNC", true)) {
    return;
  }

  const raw = readStdin().trim();
  let payload: StopHookPayload = {};
  if (raw) {
    try {
      payload = JSON.parse(raw) as StopHookPayload;
    } catch (err) {
      console.error(
        "[composer-bridge] invalid JSON on stdin:",
        err instanceof Error ? err.message : err,
      );
      return;
    }
  }

  const status = payload.status ?? "completed";
  if (status !== "completed") return;

  const conversationId = payload.conversation_id;
  if (!conversationId) return;

  // Resolve any previously submitted followups that Cursor did ingest
  confirmSubmittedFollowups();

  const waitSec = envInt("TELEGRAM_COMPOSER_WAIT_SEC", 300);

  // Fast path: already queued (and not in submit grace)
  let pending = peekPendingForConversation(conversationId);
  if (pending) {
    emitFollowup(pending);
    clearExpectingReply(conversationId);
    console.error(
      `[composer-bridge] fast-path followup for ${conversationId.slice(0, 8)}… (await transcript confirm)`,
    );
    return;
  }

  // Wait if notify marked expecting, OR combined stop script forces wait
  let deadline = getExpectingDeadline(conversationId);
  if (!deadline && envFlag("TELEGRAM_BRIDGE_FORCE_WAIT", false)) {
    setExpectingReply(conversationId, waitSec);
    deadline = Date.now() + waitSec * 1000;
  }
  if (!deadline) return;

  console.error(
    `[composer-bridge] waiting for Telegram reply until ${new Date(deadline).toISOString()}`,
  );

  while (Date.now() < deadline) {
    confirmSubmittedFollowups();
    pending = peekPendingForConversation(conversationId);
    if (pending) {
      emitFollowup(pending);
      clearExpectingReply(conversationId);
      console.error(
        `[composer-bridge] submitted followup for ${conversationId.slice(0, 8)}… (${pending.userText.slice(0, 40)})`,
      );
      return;
    }
    await sleep(1000);
  }

  clearExpectingReply(conversationId);
  console.error("[composer-bridge] wait timed out; no Telegram reply");
}

main().catch((err) => {
  console.error("[composer-bridge]", err instanceof Error ? err.message : err);
});
