import { db } from "sdk";
import { eq } from "sdk/db";
import { settings } from "../schema.js";

export async function getSetting(key) {
  const row = await db
    .select()
    .from(settings)
    .where(eq(settings.key, key))
    .get();
  return row?.value ?? null;
}

export async function setSetting(key, value) {
  await db
    .insert(settings)
    .values({ key, value: String(value) })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: String(value) },
    })
    .run();
}

export async function getDaemonConfig() {
  const [macBaseUrl, daemonSecret, ownerChatId] = await Promise.all([
    getSetting("mac_base_url"),
    getSetting("daemon_secret"),
    getSetting("owner_chat_id"),
  ]);
  return {
    macBaseUrl: macBaseUrl?.replace(/\/$/, "") || null,
    daemonSecret: daemonSecret || null,
    ownerChatId: ownerChatId || null,
  };
}
