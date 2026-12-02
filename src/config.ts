import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

export const CONFIG_DIR = join(homedir(), ".cursor");
export const CONFIG_PATH = join(CONFIG_DIR, "telegram-notify.env");

export type NotifyConfig = {
  token: string;
  chatId: string;
  cursorApiKey: string;
};

function parseEnvFile(contents: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of contents.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

function serializeEnv(vars: Record<string, string>): string {
  const lines = [
    "# Managed by tg-bot — do not commit this file",
    ...Object.entries(vars)
      .filter(([, v]) => v !== undefined && v !== "")
      .map(([k, v]) => `${k}=${v}`),
    "",
  ];
  return lines.join("\n");
}

function loadEnvVars(): Record<string, string> {
  const vars: Record<string, string> = {};

  const localEnv = join(process.cwd(), ".env");
  if (existsSync(localEnv)) {
    Object.assign(vars, parseEnvFile(readFileSync(localEnv, "utf8")));
  }

  if (existsSync(CONFIG_PATH)) {
    Object.assign(vars, parseEnvFile(readFileSync(CONFIG_PATH, "utf8")));
  }

  for (const key of [
    "TELEGRAM_BOT_TOKEN",
    "TELEGRAM_CHAT_ID",
    "CURSOR_API_KEY",
    "DAEMON_SECRET",
    "DAEMON_PORT",
    "TELEGRAM_WEBAPP",
    "TELEGRAM_WEBAPP_URL",
    "TELEGRAM_WEBAPP_PORT",
    "TELEGRAM_WEBAPP_TUNNEL",
    "TELEGRAM_WEBAPP_DEV",
  ] as const) {
    if (process.env[key]) vars[key] = process.env[key]!;
  }

  return vars;
}

/** Apply config into process.env so @cursor/sdk can read CURSOR_API_KEY. */
export function applyEnvToProcess(): void {
  const vars = loadEnvVars();
  for (const [k, v] of Object.entries(vars)) {
    if (v && !process.env[k]) process.env[k] = v;
  }
}

/** Load token/chat from ~/.cursor/telegram-notify.env, falling back to process.env / local .env. */
export function loadConfig(opts?: {
  requireChatId?: boolean;
  requireCursorApiKey?: boolean;
}): NotifyConfig & { vars: Record<string, string> } {
  const vars = loadEnvVars();

  const token = vars.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  const chatId = vars.TELEGRAM_CHAT_ID?.trim() ?? "";
  const cursorApiKey = vars.CURSOR_API_KEY?.trim() ?? "";

  if (!token) {
    throw new Error(
      `TELEGRAM_BOT_TOKEN is missing. Set it in ${CONFIG_PATH} or .env (see .env.example).`,
    );
  }

  if (opts?.requireChatId !== false && !chatId) {
    throw new Error(
      `TELEGRAM_CHAT_ID is missing. Run the bot (npm run bot) and send /start, or set it in ${CONFIG_PATH}.`,
    );
  }

  if (opts?.requireCursorApiKey && !cursorApiKey) {
    throw new Error(
      `CURSOR_API_KEY is missing. Create one at https://cursor.com/dashboard/api and set it in ${CONFIG_PATH}.`,
    );
  }

  return { token, chatId, cursorApiKey, vars };
}

export function saveConfig(updates: {
  token?: string;
  chatId?: string;
  cursorApiKey?: string;
}): void {
  mkdirSync(CONFIG_DIR, { recursive: true });

  const existing = existsSync(CONFIG_PATH)
    ? parseEnvFile(readFileSync(CONFIG_PATH, "utf8"))
    : {};

  if (updates.token !== undefined) {
    existing.TELEGRAM_BOT_TOKEN = updates.token;
  }
  if (updates.chatId !== undefined) {
    existing.TELEGRAM_CHAT_ID = updates.chatId;
  }
  if (updates.cursorApiKey !== undefined) {
    existing.CURSOR_API_KEY = updates.cursorApiKey;
  }

  writeFileSync(CONFIG_PATH, serializeEnv(existing), { mode: 0o600 });
}
