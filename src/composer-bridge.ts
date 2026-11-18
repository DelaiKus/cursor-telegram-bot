import { readFileSync } from "node:fs";
import {
  clearExpectingReply,
  formatComposerFollowup,
  getExpectingDeadline,
  markDelivered,
  peekPendingForConversation,
  setExpectingReply,
} from "./composer-inbox.js";

type StopHookPayload = {
  status?: string;
  conversation_id?: string;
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

  const waitSec = envInt("TELEGRAM_COMPOSER_WAIT_SEC", 300);

  // Fast path: already queued
  let pending = peekPendingForConversation(conversationId);
  if (pending) {
    markDelivered(pending.id);
    clearExpectingReply(conversationId);
    process.stdout.write(
      JSON.stringify({ followup_message: formatComposerFollowup(pending) }),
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
    pending = peekPendingForConversation(conversationId);
    if (pending) {
      markDelivered(pending.id);
      clearExpectingReply(conversationId);
      process.stdout.write(
        JSON.stringify({ followup_message: formatComposerFollowup(pending) }),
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
