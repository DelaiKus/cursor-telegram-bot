import { readFileSync } from "node:fs";
import { basename } from "node:path";

type TelegramApiResponse = {
  ok: boolean;
  description?: string;
  result?: unknown;
};

export type TelegramMessage = {
  message_id: number;
  chat?: { id: number };
  text?: string;
  caption?: string;
};

/** Telegram Bot API hard limit for sendMessage text. */
export const TELEGRAM_MAX_MESSAGE = 4096;

export async function telegramApi<T = unknown>(
  token: string,
  method: string,
  body?: Record<string, unknown>,
): Promise<T> {
  const url = `https://api.telegram.org/bot${token}/${method}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });

  const data = (await res.json()) as TelegramApiResponse;
  if (!data.ok) {
    throw new Error(
      `Telegram API ${method} failed: ${data.description ?? res.statusText}`,
    );
  }
  return data.result as T;
}

export function splitTelegramText(
  text: string,
  maxLen = TELEGRAM_MAX_MESSAGE,
): string[] {
  if (text.length <= maxLen) return [text];

  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > maxLen) {
    let cut = remaining.lastIndexOf("\n", maxLen);
    if (cut < maxLen * 0.5) cut = remaining.lastIndexOf(" ", maxLen);
    if (cut < maxLen * 0.5) cut = maxLen;
    chunks.push(remaining.slice(0, cut).trimEnd());
    remaining = remaining.slice(cut).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

/** Send text; returns Telegram message_ids (one per chunk). */
export async function sendMessage(
  token: string,
  chatId: string,
  text: string,
  opts?: { replyToMessageId?: number },
): Promise<number[]> {
  const parts = splitTelegramText(text);
  const ids: number[] = [];
  for (let i = 0; i < parts.length; i++) {
    const body: Record<string, unknown> = {
      chat_id: chatId,
      text: parts[i],
      disable_web_page_preview: true,
    };
    // Only first chunk is a reply, so the thread stays clean
    if (i === 0 && opts?.replyToMessageId) {
      body.reply_to_message_id = opts.replyToMessageId;
    }
    const msg = await telegramApi<TelegramMessage>(token, "sendMessage", body);
    if (msg?.message_id != null) ids.push(msg.message_id);
  }
  return ids;
}

/** Upload a local file via sendDocument (multipart). Returns message_id. */
export async function sendDocument(
  token: string,
  chatId: string,
  filePath: string,
  caption?: string,
  opts?: { replyToMessageId?: number },
): Promise<number | null> {
  const form = new FormData();
  form.append("chat_id", chatId);
  if (caption) {
    form.append("caption", caption.slice(0, 1024));
  }
  if (opts?.replyToMessageId) {
    form.append("reply_to_message_id", String(opts.replyToMessageId));
  }

  const bytes = new Uint8Array(readFileSync(filePath));
  const blob = new Blob([bytes]);
  form.append("document", blob, basename(filePath));

  const url = `https://api.telegram.org/bot${token}/sendDocument`;
  const res = await fetch(url, { method: "POST", body: form });
  const data = (await res.json()) as TelegramApiResponse;
  if (!data.ok) {
    throw new Error(
      `Telegram API sendDocument failed for ${basename(filePath)}: ${
        data.description ?? res.statusText
      }`,
    );
  }
  const msg = data.result as TelegramMessage | undefined;
  return msg?.message_id ?? null;
}
