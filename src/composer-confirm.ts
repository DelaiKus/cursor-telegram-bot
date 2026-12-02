import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  listOpenSubmissions,
  markDelivered,
  formatComposerFollowup,
  INBOX_PATH,
  type ComposerInboxItem,
} from "./composer-inbox.js";
import { transcriptMatchesUserText } from "./transcript.js";

function itemMatchesTranscript(item: ComposerInboxItem): boolean {
  return (
    transcriptMatchesUserText({
      conversationId: item.conversationId,
      needle: formatComposerFollowup(item),
    }) ||
    transcriptMatchesUserText({
      conversationId: item.conversationId,
      needle: item.userText,
    })
  );
}

/**
 * Mark submitted followups as delivered once they appear as the latest
 * user turn in the Composer transcript. Prevents false "delivered" when
 * Cursor drops followup_message (typing in chat, race, etc.).
 */
export function confirmSubmittedFollowups(): number {
  let confirmed = 0;
  for (const item of listOpenSubmissions()) {
    if (!itemMatchesTranscript(item)) continue;
    markDelivered(item.id);
    confirmed += 1;
    console.error(
      `[composer-confirm] delivered ${item.id.slice(0, 8)}… for ${item.conversationId.slice(0, 8)}…`,
    );
  }
  return confirmed;
}

/**
 * One-shot repair: reopen recent "instant delivers" that never landed in
 * the transcript (old bug: markDelivered before Cursor accepted followup).
 */
export function reopenLikelyDroppedDeliveries(opts?: {
  maxAgeMs?: number;
  maxItems?: number;
}): number {
  if (!existsSync(INBOX_PATH)) return 0;
  let inbox: { pending: ComposerInboxItem[]; expecting: unknown; updatedAt: string };
  try {
    inbox = JSON.parse(readFileSync(INBOX_PATH, "utf8")) as typeof inbox;
  } catch {
    return 0;
  }
  if (!Array.isArray(inbox.pending)) return 0;

  const maxAgeMs = opts?.maxAgeMs ?? 15 * 60 * 1000;
  const maxItems = opts?.maxItems ?? 3;
  const now = Date.now();
  const candidates = inbox.pending
    .filter((p) => {
      if (!p.deliveredAt) return false;
      const delivered = Date.parse(p.deliveredAt);
      const created = Date.parse(p.createdAt);
      if (!Number.isFinite(delivered) || now - delivered > maxAgeMs) return false;
      // Instant ack was the false-positive signature
      if (Number.isFinite(created) && delivered - created > 5000) return false;
      return !itemMatchesTranscript(p);
    })
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
    .slice(0, maxItems);

  if (!candidates.length) return 0;

  const ids = new Set(candidates.map((c) => c.id));
  for (const item of inbox.pending) {
    if (!ids.has(item.id)) continue;
    delete item.deliveredAt;
    delete item.submittedAt;
  }
  inbox.updatedAt = new Date().toISOString();
  writeFileSync(INBOX_PATH, JSON.stringify(inbox, null, 2) + "\n", {
    mode: 0o600,
  });
  console.error(
    `[composer-confirm] reopened ${candidates.length} likely-dropped followup(s)`,
  );
  return candidates.length;
}
