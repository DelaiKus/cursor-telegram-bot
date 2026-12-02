import { db } from "sdk";
import { eq } from "sdk/db";
import { users } from "../schema.js";
import { getDaemonConfig, setSetting } from "./settings.js";

export async function ensureOwner(chatId) {
  const id = String(chatId);
  const cfg = await getDaemonConfig();
  if (!cfg.ownerChatId) {
    await setSetting("owner_chat_id", id);
    await db
      .insert(users)
      .values({
        chatId: id,
        enabled: 1,
        createdAt: new Date().toISOString(),
      })
      .onConflictDoUpdate({
        target: users.chatId,
        set: { enabled: 1 },
      })
      .run();
    return { owner: true, created: true };
  }
  return { owner: cfg.ownerChatId === id, created: false };
}

export async function isAllowed(chatId) {
  const id = String(chatId);
  const cfg = await getDaemonConfig();
  if (cfg.ownerChatId && cfg.ownerChatId === id) return true;
  const row = await db.select().from(users).where(eq(users.chatId, id)).get();
  return Boolean(row && row.enabled === 1);
}
