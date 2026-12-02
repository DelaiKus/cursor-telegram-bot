import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { CONFIG_DIR } from "./config.js";

export const STATE_PATH = join(CONFIG_DIR, "telegram-agent-state.json");

/** One Cursor/SDK workstream the user can reply into via Telegram. */
export type Session = {
  sessionKey: string;
  cwd: string;
  agentId?: string;
  conversationId?: string;
  source: "ide" | "sdk";
  busy: boolean;
  updatedAt: string;
};

export type AgentState = {
  /** Default cwd when starting without reply-to (optional). */
  cwd?: string;
  /** Default session for free-text (no reply-to). */
  activeSessionKey?: string;
  /** telegram message_id → sessionKey */
  messageBindings: Record<string, string>;
  sessions: Record<string, Session>;
  updatedAt: string;
};

const DEFAULT_STATE: AgentState = {
  messageBindings: {},
  sessions: {},
  updatedAt: new Date(0).toISOString(),
};

const MAX_BINDINGS = 500;

export function loadState(): AgentState {
  if (!existsSync(STATE_PATH)) return structuredClone(DEFAULT_STATE);
  try {
    const raw = JSON.parse(readFileSync(STATE_PATH, "utf8")) as Partial<AgentState>;
    return {
      cwd: typeof raw.cwd === "string" ? raw.cwd : undefined,
      activeSessionKey:
        typeof raw.activeSessionKey === "string"
          ? raw.activeSessionKey
          : undefined,
      messageBindings:
        raw.messageBindings && typeof raw.messageBindings === "object"
          ? (raw.messageBindings as Record<string, string>)
          : {},
      sessions:
        raw.sessions && typeof raw.sessions === "object"
          ? (raw.sessions as Record<string, Session>)
          : {},
      updatedAt:
        typeof raw.updatedAt === "string"
          ? raw.updatedAt
          : new Date().toISOString(),
    };
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

function writeState(state: AgentState): AgentState {
  mkdirSync(CONFIG_DIR, { recursive: true });
  const next: AgentState = {
    ...state,
    updatedAt: new Date().toISOString(),
  };
  writeFileSync(STATE_PATH, JSON.stringify(next, null, 2) + "\n", {
    mode: 0o600,
  });
  return next;
}

export function saveState(patch: Partial<AgentState>): AgentState {
  return writeState({ ...loadState(), ...patch });
}

function pruneBindings(state: AgentState): void {
  const ids = Object.keys(state.messageBindings);
  if (ids.length <= MAX_BINDINGS) return;
  const drop = ids.length - MAX_BINDINGS;
  for (const id of ids.slice(0, drop)) {
    delete state.messageBindings[id];
  }
}

export function upsertSession(
  partial: Omit<Session, "updatedAt" | "busy"> & {
    busy?: boolean;
    /** When true, do not inherit agentId/conversationId from previous record. */
    replace?: boolean;
    setActive?: boolean;
  },
): Session {
  const state = loadState();
  const prev = partial.replace ? undefined : state.sessions[partial.sessionKey];
  const session: Session = {
    sessionKey: partial.sessionKey,
    cwd: partial.cwd,
    agentId: partial.agentId ?? prev?.agentId,
    conversationId: partial.conversationId ?? prev?.conversationId,
    source: partial.source,
    busy: partial.busy ?? prev?.busy ?? false,
    updatedAt: new Date().toISOString(),
  };
  // Explicit undefined clearing when replace
  if (partial.replace) {
    if (partial.agentId === undefined) delete session.agentId;
    if (partial.conversationId === undefined) delete session.conversationId;
  }
  state.sessions[session.sessionKey] = session;
  state.cwd = session.cwd;
  if (partial.setActive) state.activeSessionKey = session.sessionKey;
  return writeState(state).sessions[session.sessionKey]!;
}

export function setActiveSession(sessionKey: string): void {
  const state = loadState();
  if (!state.sessions[sessionKey]) return;
  state.activeSessionKey = sessionKey;
  writeState(state);
}

export function getActiveSession(): Session | null {
  const state = loadState();
  if (!state.activeSessionKey) return null;
  return state.sessions[state.activeSessionKey] ?? null;
}

/** Brand-new Telegram-driven SDK session (not tied to a Composer conversation). */
export function createSdkSession(cwd: string): Session {
  const sessionKey = `sdk:${randomUUID()}`;
  return upsertSession({
    sessionKey,
    cwd,
    source: "sdk",
    busy: false,
    replace: true,
    setActive: true,
  });
}

export function setSessionBusy(sessionKey: string, busy: boolean): void {
  const state = loadState();
  const session = state.sessions[sessionKey];
  if (!session) return;
  session.busy = busy;
  session.updatedAt = new Date().toISOString();
  writeState(state);
}

export function bindMessagesToSession(
  messageIds: Array<number | string>,
  sessionKey: string,
): void {
  const state = loadState();
  for (const id of messageIds) {
    state.messageBindings[String(id)] = sessionKey;
  }
  pruneBindings(state);
  writeState(state);
}

export function sessionFromReply(
  replyToMessageId: number | string | undefined,
): Session | null {
  if (replyToMessageId === undefined || replyToMessageId === null) return null;
  const state = loadState();
  const key = state.messageBindings[String(replyToMessageId)];
  if (!key) return null;
  return state.sessions[key] ?? null;
}

export function clearSessionAgent(sessionKey: string): Session | null {
  const state = loadState();
  const session = state.sessions[sessionKey];
  if (!session) return null;
  delete session.agentId;
  session.busy = false;
  session.updatedAt = new Date().toISOString();
  writeState(state);
  return session;
}

export function makeSessionKey(opts: {
  conversationId?: string;
  cwd: string;
}): string {
  if (opts.conversationId?.trim()) return `conv:${opts.conversationId.trim()}`;
  return `cwd:${opts.cwd}`;
}

export function shortSessionLabel(session: Session): string {
  const name = session.cwd.split("/").filter(Boolean).pop() ?? session.cwd;
  const kind = session.conversationId ? "composer" : "sdk";
  const id = session.sessionKey.replace(/^(conv|sdk|cwd):/, "").slice(0, 8);
  return `${name} [${kind}/${id}]`;
}
