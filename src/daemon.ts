import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  applyEnvToProcess,
  loadConfig,
  saveConfig,
  CONFIG_PATH,
} from "./config.js";
import { requireDaemonSecret } from "./daemon-auth.js";
import {
  handleInbound,
  sessionsPayload,
} from "./inbound.js";
import { setActiveSession, loadState } from "./state.js";
import {
  confirmSubmittedFollowups,
  reopenLikelyDroppedDeliveries,
} from "./composer-confirm.js";
import { telegramApi } from "./telegram.js";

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

async function registerBotCommands(token: string): Promise<void> {
  try {
    await telegramApi(token, "setMyCommands", {
      commands: [
        { command: "new", description: "Новая SDK-сессия" },
        { command: "cwd", description: "Путь к репозиторию" },
        { command: "sessions", description: "Список сессий" },
        { command: "status", description: "Статус daemon" },
        { command: "cancel", description: "Отменить run" },
        { command: "daemon", description: "Привязать Mac URL (Serverless)" },
        { command: "app", description: "Mini App" },
        { command: "help", description: "Справка" },
        { command: "start", description: "Старт / owner" },
      ],
    });
  } catch (err) {
    console.error(
      "[daemon] setMyCommands:",
      err instanceof Error ? err.message : err,
    );
  }
}

async function main(): Promise<void> {
  applyEnvToProcess();
  const cfg = loadConfig({ requireChatId: false, requireCursorApiKey: false });
  const secret =
    process.env.DAEMON_SECRET?.trim() ||
    cfg.vars.DAEMON_SECRET?.trim() ||
    "";
  if (!secret) {
    throw new Error(
      "DAEMON_SECRET missing. Set it in ~/.cursor/telegram-notify.env (same value as /daemon … SECRET).",
    );
  }
  saveConfig({ token: cfg.token });

  const port = Number(
    process.env.DAEMON_PORT || cfg.vars.DAEMON_PORT || 8790,
  );

  try {
    reopenLikelyDroppedDeliveries();
  } catch (err) {
    console.error(
      "[daemon] reopen dropped:",
      err instanceof Error ? err.message : err,
    );
  }
  setInterval(() => {
    try {
      confirmSubmittedFollowups();
    } catch (err) {
      console.error(
        "[daemon] composer-confirm:",
        err instanceof Error ? err.message : err,
      );
    }
  }, 4000).unref();

  await registerBotCommands(cfg.token);

  const server = createServer((req, res) => {
    void (async () => {
      const host = req.headers.host ?? `127.0.0.1:${port}`;
      const url = new URL(req.url ?? "/", `http://${host}`);

      if (url.pathname === "/v1/health") {
        // health allows secret OR open local-only — require secret always
        if (!requireDaemonSecret(req, secret)) {
          sendJson(res, 401, { ok: false, error: "unauthorized" });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          mode: "mac-daemon",
          cwd: loadState().cwd ?? null,
        });
        return;
      }

      if (!requireDaemonSecret(req, secret)) {
        sendJson(res, 401, { ok: false, error: "unauthorized" });
        return;
      }

      if (url.pathname === "/v1/sessions" && req.method === "GET") {
        sendJson(res, 200, sessionsPayload());
        return;
      }

      if (url.pathname === "/v1/register" && req.method === "POST") {
        const raw = await readBody(req);
        const body = JSON.parse(raw || "{}") as { chatId?: string };
        if (body.chatId) {
          saveConfig({ token: cfg.token, chatId: String(body.chatId) });
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (url.pathname === "/v1/active" && req.method === "POST") {
        const raw = await readBody(req);
        const body = JSON.parse(raw || "{}") as { sessionKey?: string };
        if (!body.sessionKey || !loadState().sessions[body.sessionKey]) {
          sendJson(res, 404, { ok: false, error: "session not found" });
          return;
        }
        setActiveSession(body.sessionKey);
        sendJson(res, 200, { ok: true, activeSessionKey: body.sessionKey });
        return;
      }

      if (
        (url.pathname === "/v1/prompt" || url.pathname === "/v1/command") &&
        req.method === "POST"
      ) {
        const raw = await readBody(req);
        const body = JSON.parse(raw || "{}") as {
          chatId?: string;
          text?: string;
          messageId?: number;
          replyToMessageId?: number | null;
          sessionKey?: string;
          via?: "chat" | "webapp";
        };
        if (!body.chatId || !body.text?.trim()) {
          sendJson(res, 400, { ok: false, error: "chatId and text required" });
          return;
        }
        const result = await handleInbound({
          chatId: String(body.chatId),
          text: body.text,
          messageId: body.messageId,
          replyToMessageId: body.replyToMessageId,
          sessionKey: body.sessionKey,
          via: body.via,
        });
        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, { ok: false, error: "not found" });
    })().catch((err) => {
      console.error("[daemon]", err);
      sendJson(res, 500, {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });

  console.log(`[daemon] listening http://127.0.0.1:${port}`);
  console.log(`[daemon] config ${CONFIG_PATH}`);
  console.log(
    "[daemon] Expose via stable tunnel (cloudflared named / Tailscale Serve), then in TG:",
  );
  console.log("[daemon]   /daemon https://YOUR_URL SECRET");
  console.log("[daemon] Do NOT run getUpdates bot alongside Serverless webhook.\n");
}

process.on("uncaughtException", (err) => {
  console.error("[daemon] uncaughtException:", err);
});
process.on("unhandledRejection", (err) => {
  console.error("[daemon] unhandledRejection:", err);
});

main().catch((err) => {
  console.error("[daemon] fatal:", err instanceof Error ? err.message : err);
  process.exit(1);
});
