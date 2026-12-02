import { existsSync } from "node:fs";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Agent, CursorAgentError } from "@cursor/sdk";
import { loadConfig, applyEnvToProcess } from "./config.js";
import {
  clearSessionAgent,
  loadState,
  setSessionBusy,
  upsertSession,
  type Session,
} from "./state.js";
import { selectSendableFiles } from "./transcript.js";

const execFileAsync = promisify(execFile);

export type AgentRunResult = {
  sessionKey: string;
  agentId: string;
  status: string;
  reply: string;
  changedFiles: string[];
};

type CancellableRun = {
  cancel?: () => Promise<void> | void;
  supports?: (op: string) => boolean;
};

/** sessionKey → active run (allows parallel sessions conceptually; cancel is per-session). */
const activeRuns = new Map<string, CancellableRun>();

function modelId(): string {
  return process.env.CURSOR_MODEL?.trim() || "composer-2.5";
}

async function gitChangedFiles(cwd: string): Promise<string[]> {
  if (!existsSync(join(cwd, ".git"))) return [];

  const paths = new Set<string>();

  const cmds: string[][] = [
    ["diff", "--name-only", "HEAD"],
    ["diff", "--name-only", "--cached"],
    ["ls-files", "--others", "--exclude-standard"],
  ];

  for (const args of cmds) {
    try {
      const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
        encoding: "utf8",
        maxBuffer: 2 * 1024 * 1024,
      });
      for (const line of stdout.split("\n")) {
        const rel = line.trim();
        if (rel) paths.add(join(cwd, rel));
      }
    } catch {
      // ignore
    }
  }

  return [...paths];
}

function extractReply(result: {
  status?: string;
  result?: string;
}): string {
  if (typeof result.result === "string" && result.result.trim()) {
    return result.result.trim();
  }
  return `(agent finished: ${result.status ?? "unknown"})`;
}

function agentHandleId(agent: object): string | undefined {
  const a = agent as { agentId?: string; id?: string };
  return a.agentId || a.id || undefined;
}

export async function runAgentPrompt(
  prompt: string,
  session: Session,
): Promise<AgentRunResult> {
  applyEnvToProcess();
  const { cursorApiKey } = loadConfig({
    requireChatId: false,
    requireCursorApiKey: true,
  });

  if (session.busy || activeRuns.has(session.sessionKey)) {
    throw new Error(
      "This session is already busy. Wait or reply /cancel to that thread.",
    );
  }
  if (!session.cwd || !existsSync(session.cwd)) {
    throw new Error(
      `Workspace missing or not found: ${session.cwd || "(empty)"}. Use /cwd on a reply or set path.`,
    );
  }

  const cwd = session.cwd;
  const before = new Set(await gitChangedFiles(cwd));

  setSessionBusy(session.sessionKey, true);

  try {
    const apiKey = cursorApiKey;
    let agent;

    const model = { id: modelId() };

    if (session.agentId) {
      try {
        agent = await Agent.resume(session.agentId, { apiKey, model });
      } catch (err) {
        console.error(
          "[agent] resume failed, creating new:",
          err instanceof Error ? err.message : err,
        );
        agent = await Agent.create({
          apiKey,
          model,
          local: { cwd },
        });
      }
    } else {
      agent = await Agent.create({
        apiKey,
        model,
        local: { cwd },
      });
    }

    const agentId = agentHandleId(agent) ?? session.agentId ?? "";
    upsertSession({
      sessionKey: session.sessionKey,
      cwd,
      agentId: agentId || undefined,
      conversationId: session.conversationId,
      source: "sdk",
      busy: true,
    });

    // Local agents require model on send() as well (resume does not keep it).
    const run = await agent.send(prompt, { model });
    activeRuns.set(session.sessionKey, run as CancellableRun);

    const result = await run.wait();
    activeRuns.delete(session.sessionKey);

    const after = await gitChangedFiles(cwd);
    const newlyChanged = after.filter((p) => !before.has(p));

    const persistedId = agentHandleId(agent) || agentId || session.agentId || "";

    upsertSession({
      sessionKey: session.sessionKey,
      cwd,
      agentId: persistedId || undefined,
      conversationId: session.conversationId,
      source: "sdk",
      busy: false,
    });

    try {
      await (agent as { [Symbol.asyncDispose]?: () => Promise<void> })[
        Symbol.asyncDispose
      ]?.();
    } catch {
      // ignore
    }

    return {
      sessionKey: session.sessionKey,
      agentId: persistedId,
      status: String(result.status ?? "unknown"),
      reply: extractReply(result),
      changedFiles: newlyChanged,
    };
  } catch (err) {
    activeRuns.delete(session.sessionKey);
    setSessionBusy(session.sessionKey, false);
    if (err instanceof CursorAgentError) {
      throw new Error(
        `Cursor SDK error: ${err.message}${err.isRetryable ? " (retryable)" : ""}`,
      );
    }
    throw err;
  }
}

export async function cancelSession(sessionKey: string): Promise<string> {
  const run = activeRuns.get(sessionKey);
  if (!run) {
    setSessionBusy(sessionKey, false);
    return "Nothing to cancel for this session.";
  }
  try {
    if (run.supports?.("cancel")) {
      await run.cancel?.();
    } else {
      await run.cancel?.();
    }
    activeRuns.delete(sessionKey);
    setSessionBusy(sessionKey, false);
    return "Cancel requested.";
  } catch (err) {
    setSessionBusy(sessionKey, false);
    return `Cancel failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}

export function resetSessionAgent(sessionKey: string): void {
  clearSessionAgent(sessionKey);
}

export function pickFilesForTelegram(paths: string[]) {
  return selectSendableFiles(paths, {
    maxFiles: Number.parseInt(process.env.TELEGRAM_MAX_FILES ?? "10", 10) || 10,
    maxBytes:
      Number.parseInt(process.env.TELEGRAM_MAX_FILE_BYTES ?? "", 10) ||
      10 * 1024 * 1024,
  });
}

export function listSessionsSummary(): string {
  const state = loadState();
  const sessions = Object.values(state.sessions).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  if (sessions.length === 0) return "Пока нет сессий. /new [/path]";
  const active = state.activeSessionKey;
  return sessions
    .slice(0, 12)
    .map((s) => {
      const name = s.cwd.split("/").filter(Boolean).pop() ?? s.cwd;
      const kind = s.conversationId ? "composer" : "sdk";
      const id = s.sessionKey.replace(/^(conv|sdk|cwd):/, "").slice(0, 8);
      const mark = s.sessionKey === active ? "●" : "○";
      return `${mark} ${name} [${kind}/${id}] busy=${s.busy}`;
    })
    .join("\n");
}
