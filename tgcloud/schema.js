import { table, integer, text } from "sdk/db";

/** Owner + Mac daemon connection (key/value). */
export const settings = table("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

/** Allowlisted Telegram chats (owner is always allowed). */
export const users = table("users", {
  chatId: text("chat_id").primaryKey(),
  enabled: integer("enabled").notNull().default(1),
  createdAt: text("created_at").notNull(),
});

/** Inbound jobs forwarded to the Mac daemon (audit / retry hints). */
export const jobs = table("jobs", {
  id: text("id").primaryKey(),
  chatId: text("chat_id").notNull(),
  kind: text("kind").notNull(), // prompt | command
  payload: text("payload").notNull(),
  status: text("status").notNull(), // queued | accepted | error | offline
  error: text("error"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});
