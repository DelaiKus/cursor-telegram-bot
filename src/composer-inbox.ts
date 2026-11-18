import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { CONFIG_DIR } from "./config.js";

export const INBOX_PATH = join(CONFIG_DIR, "telegram-composer-inbox.json");

export type ComposerInboxItem = {
  id: string;
  conversationId: string;
  userText: string;
  /** Legacy SDK field; empty for direct Telegram → Composer. */
  sdkReply: string;
  sdkStatus: string;
  createdAt: string;
  deliveredAt?: string;
};

type InboxFile = {
  pending: ComposerInboxItem[];
  /** conversationId → ISO deadline while stop-hook should wait for a TG reply */
  expecting: Record<string, { until: string }>;
  updatedAt: string;
};

const DEFAULT_INBOX: InboxFile = {
  pending: [],
  expecting: {},
  updatedAt: new Date(0).toISOString(),
};

function readInbox(): InboxFile {
  if (!existsSync(INBOX_PATH)) return structuredClone(DEFAULT_INBOX);
  try {
    const raw = JSON.parse(readFileSync(INBOX_PATH, "utf8")) as Partial<InboxFile>;
    return {
      pending: Array.isArray(raw.pending) ? raw.pending : [],
      expecting:
        raw.expecting && typeof raw.expecting === "object"
          ? (raw.expecting as Record<string, { until: string }>)
          : {},
      updatedAt:
        typeof raw.updatedAt === "string"
          ? raw.updatedAt
          : new Date().toISOString(),
    };
  } catch {
    return structuredClone(DEFAULT_INBOX);
  }
}

function writeInbox(data: InboxFile): void {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(
    INBOX_PATH,
    JSON.stringify({ ...data, updatedAt: new Date().toISOString() }, null, 2) +
      "\n",
    { mode: 0o600 },
  );
}

export function enqueueComposerDelivery(opts: {
  conversationId: string;
  userText: string;
  sdkReply?: string;
  sdkStatus?: string;
}): ComposerInboxItem {
  const conversationId = opts.conversationId.trim();
  if (!conversationId) {
    throw new Error("conversationId is required for composer delivery");
  }

  const inbox = readInbox();
  const item: ComposerInboxItem = {
    id: randomUUID(),
    conversationId,
    userText: opts.userText.trim(),
    sdkReply: (opts.sdkReply ?? "").trim(),
    sdkStatus: (opts.sdkStatus ?? "direct").trim() || "direct",
    createdAt: new Date().toISOString(),
  };
  inbox.pending.push(item);
  writeInbox(inbox);
  return item;
}

/** Mark that this Composer conversation is waiting for a Telegram reply. */
export function setExpectingReply(
  conversationId: string,
  waitSeconds: number,
): void {
  const id = conversationId.trim();
  if (!id) return;
  const inbox = readInbox();
  inbox.expecting[id] = {
    until: new Date(Date.now() + waitSeconds * 1000).toISOString(),
  };
  writeInbox(inbox);
}

export function clearExpectingReply(conversationId: string): void {
  const id = conversationId.trim();
  if (!id) return;
  const inbox = readInbox();
  delete inbox.expecting[id];
  writeInbox(inbox);
}

export function getExpectingDeadline(
  conversationId: string | undefined,
): number | null {
  const id = conversationId?.trim();
  if (!id) return null;
  const inbox = readInbox();
  const entry = inbox.expecting[id];
  if (!entry?.until) return null;
  const ts = Date.parse(entry.until);
  if (!Number.isFinite(ts) || ts <= Date.now()) {
    delete inbox.expecting[id];
    writeInbox(inbox);
    return null;
  }
  return ts;
}

/** Oldest undelivered item for this Composer conversation, if any. */
export function peekPendingForConversation(
  conversationId: string | undefined,
): ComposerInboxItem | null {
  const id = conversationId?.trim();
  if (!id) return null;
  const inbox = readInbox();
  return (
    inbox.pending.find((p) => !p.deliveredAt && p.conversationId === id) ?? null
  );
}

export function markDelivered(itemId: string): void {
  const inbox = readInbox();
  const item = inbox.pending.find((p) => p.id === itemId);
  if (!item) return;
  item.deliveredAt = new Date().toISOString();
  writeInbox(inbox);
}

/** Inject into Composer as the next user message (direct path). */
export function formatComposerFollowup(item: ComposerInboxItem): string {
  if (item.sdkStatus === "direct" || !item.sdkReply) {
    return item.userText;
  }

  // Legacy SDK-sync format
  const body =
    item.sdkReply.length > 3200
      ? `${item.sdkReply.slice(0, 3176).trimEnd()}\n\n… (truncated)`
      : item.sdkReply;
  const user =
    item.userText.length > 600
      ? `${item.userText.slice(0, 576).trimEnd()}\n\n… (truncated)`
      : item.userText;

  return [
    "📲 Синхронизация из Telegram (SDK уже отработал на этом Mac).",
    "",
    "Сообщение из Telegram:",
    user || "(пусто)",
    "",
    `Результат SDK (${item.sdkStatus}):`,
    body,
    "",
    "---",
    "Покажи пользователю этот результат в этом чате Composer. Не переделывай задачу и не вызывай инструменты, если пользователь не просит продолжить.",
  ].join("\n");
}
