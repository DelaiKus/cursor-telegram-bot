import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.js";
import {
  getActiveSession,
  loadState,
  setActiveSession,
  shortSessionLabel,
  type Session,
} from "./state.js";
import { handlePrompt } from "./prompt.js";
import { validateWebAppInitData } from "./webapp-auth.js";
import { startCloudflaredTunnel, type TunnelHandle } from "./webapp-tunnel.js";
import { telegramApi } from "./telegram.js";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const WEBAPP_DIR = join(ROOT, "webapp");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

export type WebAppRuntime = {
  port: number;
  publicUrl: string;
  stop: () => void;
};

function sessionDto(s: Session, activeKey?: string) {
  const kind = s.conversationId ? "composer" : "sdk";
  const idShort = (s.conversationId ?? s.sessionKey).replace(/^.*:/, "").slice(0, 8);
  return {
    sessionKey: s.sessionKey,
    label: shortSessionLabel(s),
    name: s.cwd.split("/").filter(Boolean).pop() ?? s.cwd,
    kind,
    idShort,
    cwd: s.cwd,
    busy: s.busy,
    active: s.sessionKey === activeKey,
    updatedAt: s.updatedAt,
  };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(raw);
}

function authorizeRequest(
  req: IncomingMessage,
  token: string,
  allowedChatId: string,
): { ok: true } | { ok: false; status: number; error: string } {
  const initData =
    req.headers["x-telegram-init-data"]?.toString() ??
    new URL(req.url ?? "/", "http://local").searchParams.get("initData") ??
    "";

  const dev =
    process.env.TELEGRAM_WEBAPP_DEV === "1" ||
    process.env.TELEGRAM_WEBAPP_DEV === "true";
  if (dev && initData === "dev") {
    return { ok: true };
  }

  const checked = validateWebAppInitData(initData, token);
  if (!checked.ok) {
    return { ok: false, status: 401, error: checked.error };
  }
  if (String(checked.user.id) !== allowedChatId) {
    return { ok: false, status: 403, error: "user not allowed" };
  }
  return { ok: true };
}

async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<void> {
  const { token, chatId, cursorApiKey } = loadConfig({
    requireChatId: true,
    requireCursorApiKey: false,
  });

  if (pathname === "/api/health") {
    sendJson(res, 200, { ok: true });
    return;
  }

  const auth = authorizeRequest(req, token, chatId);
  if (!auth.ok) {
    sendJson(res, auth.status, { ok: false, error: auth.error });
    return;
  }

  if (pathname === "/api/state" && req.method === "GET") {
    const state = loadState();
    const sessions = Object.values(state.sessions)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((s) => sessionDto(s, state.activeSessionKey));
    sendJson(res, 200, {
      ok: true,
      cwd: state.cwd ?? null,
      activeSessionKey: state.activeSessionKey ?? null,
      cursorApiKey: Boolean(cursorApiKey),
      sessions,
    });
    return;
  }

  if (pathname === "/api/active" && req.method === "POST") {
    const raw = await readBody(req);
    let body: { sessionKey?: string };
    try {
      body = JSON.parse(raw) as { sessionKey?: string };
    } catch {
      sendJson(res, 400, { ok: false, error: "bad json" });
      return;
    }
    if (!body.sessionKey || !loadState().sessions[body.sessionKey]) {
      sendJson(res, 404, { ok: false, error: "session not found" });
      return;
    }
    setActiveSession(body.sessionKey);
    sendJson(res, 200, { ok: true, activeSessionKey: body.sessionKey });
    return;
  }

  if (pathname === "/api/prompt" && req.method === "POST") {
    const raw = await readBody(req);
    let body: { text?: string; sessionKey?: string };
    try {
      body = JSON.parse(raw) as { text?: string; sessionKey?: string };
    } catch {
      sendJson(res, 400, { ok: false, error: "bad json" });
      return;
    }
    const text = body.text?.trim() ?? "";
    if (!text) {
      sendJson(res, 400, { ok: false, error: "empty text" });
      return;
    }
    if (body.sessionKey) setActiveSession(body.sessionKey);
    const session = getActiveSession();
    if (!session) {
      sendJson(res, 409, {
        ok: false,
        error: "Нет активной сессии. Сначала /new или reply в чате.",
      });
      return;
    }

    console.log(
      `[webapp] prompt queued (${text.slice(0, 48)}${text.length > 48 ? "…" : ""}) → ${session.sessionKey.slice(0, 32)}`,
    );

    // Fire-and-forget — reply still lands in the Telegram chat
    void handlePrompt({
      token,
      chatId,
      text,
      session,
      via: "webapp",
    }).catch((err) => {
      console.error(
        "[webapp] prompt:",
        err instanceof Error ? err.message : err,
      );
    });

    sendJson(res, 200, {
      ok: true,
      queued: true,
      session: sessionDto(session, session.sessionKey),
      note:
        "В очереди Composer. Не печатай в Cursor, пока ждёшь followup. Ack — в чате бота; если не всплыло — отправь «.» в Composer.",
    });
    return;
  }

  sendJson(res, 404, { ok: false, error: "not found" });
}

function serveStatic(res: ServerResponse, pathname: string): void {
  let rel = pathname === "/" ? "/index.html" : pathname;
  rel = normalize(rel).replace(/^(\.\.(\/|\\|$))+/, "");
  const filePath = join(WEBAPP_DIR, rel);
  if (!filePath.startsWith(WEBAPP_DIR) || !existsSync(filePath) || !statSync(filePath).isFile()) {
    res.writeHead(404).end("Not found");
    return;
  }
  const ext = extname(filePath);
  res.writeHead(200, {
    "Content-Type": MIME[ext] ?? "application/octet-stream",
    "Cache-Control": "no-cache",
  });
  res.end(readFileSync(filePath));
}

export async function startWebAppServer(opts?: {
  port?: number;
  publicUrl?: string;
  tunnel?: boolean;
}): Promise<WebAppRuntime | null> {
  const port = opts?.port ?? Number(process.env.TELEGRAM_WEBAPP_PORT || 8787);
  const fixedUrl = (opts?.publicUrl ?? process.env.TELEGRAM_WEBAPP_URL ?? "").trim();
  const wantTunnel =
    opts?.tunnel ??
    (!fixedUrl &&
      process.env.TELEGRAM_WEBAPP_TUNNEL !== "0" &&
      process.env.TELEGRAM_WEBAPP_TUNNEL !== "false");

  if (!existsSync(join(WEBAPP_DIR, "index.html"))) {
    console.error(`[webapp] missing UI at ${WEBAPP_DIR}`);
    return null;
  }

  const server = createServer((req, res) => {
    const host = req.headers.host ?? `127.0.0.1:${port}`;
    const url = new URL(req.url ?? "/", `http://${host}`);
    if (url.pathname.startsWith("/api/")) {
      void handleApi(req, res, url.pathname).catch((err) => {
        console.error("[webapp] api:", err);
        sendJson(res, 500, { ok: false, error: "internal" });
      });
      return;
    }
    serveStatic(res, url.pathname);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  console.log(`[webapp] local http://127.0.0.1:${port}`);

  let tunnel: TunnelHandle | null = null;
  let publicUrl = fixedUrl;

  if (!publicUrl && wantTunnel) {
    try {
      tunnel = await startCloudflaredTunnel(port);
      publicUrl = tunnel.url;
      console.log(`[webapp] public ${publicUrl}`);
    } catch (err) {
      console.error(
        "[webapp] cloudflared tunnel failed:",
        err instanceof Error ? err.message : err,
      );
      console.error(
        "[webapp] Set TELEGRAM_WEBAPP_URL to an HTTPS URL, or install cloudflared.",
      );
    }
  }

  if (!publicUrl) {
    console.warn(
      "[webapp] No public HTTPS URL — Mini App menu button not set. Chat bot still works.",
    );
  }

  const stop = () => {
    tunnel?.stop();
    server.close();
  };

  return { port, publicUrl: publicUrl || `http://127.0.0.1:${port}`, stop };
}

export async function registerWebAppMenuButton(
  token: string,
  publicUrl: string,
  chatId?: string,
): Promise<void> {
  if (!publicUrl.startsWith("https://")) {
    console.warn(
      `[webapp] menu button skipped (need https, got ${publicUrl})`,
    );
    return;
  }
  const body: Record<string, unknown> = {
    menu_button: {
      type: "web_app",
      text: "Cursor",
      web_app: { url: publicUrl },
    },
  };
  if (chatId) body.chat_id = chatId;
  await telegramApi(token, "setChatMenuButton", body);
  console.log(`[webapp] menu button → ${publicUrl}`);
}
