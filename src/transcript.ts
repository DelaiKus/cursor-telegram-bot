import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import { homedir } from "node:os";
import { join } from "node:path";

type ContentBlock = {
  type?: string;
  name?: string;
  text?: string;
  input?: Record<string, unknown>;
};

type TranscriptEntry = {
  role?: string;
  type?: string;
  message?: {
    content?: ContentBlock[];
  };
};

export type TurnExcerpt = {
  reply: string;
  userPrompt?: string;
  /** Absolute paths written/edited in this turn (unique, ordered). */
  changedFiles: string[];
};

const EDIT_TOOLS = new Set(["Write", "StrReplace", "EditNotebook"]);

const SKIP_NAME_RE =
  /(^|\/)(\.env($|\.)|.*credentials.*|.*secrets?.*|telegram-notify\.env$|\.git(\/|$)|node_modules(\/|$))/i;

function textFromContent(content: ContentBlock[] | undefined): {
  text: string;
  hasTools: boolean;
} {
  if (!Array.isArray(content)) return { text: "", hasTools: false };
  const texts: string[] = [];
  let hasTools = false;
  for (const block of content) {
    if (block?.type === "tool_use") hasTools = true;
    if (block?.type === "text" && typeof block.text === "string") {
      const t = block.text.trim();
      if (t) texts.push(t);
    }
  }
  return { text: texts.join("\n\n").trim(), hasTools };
}

/** Strip Cursor UI wrappers from user prompts when present. */
export function cleanUserPrompt(raw: string): string {
  let text = raw;
  text = text.replace(/<timestamp>[\s\S]*?<\/timestamp>\s*/gi, "");
  const query = text.match(/<user_query>\s*([\s\S]*?)\s*<\/user_query>/i);
  if (query?.[1]) return query[1].trim();
  return text.trim();
}

function pathFromToolBlock(block: ContentBlock): string | null {
  if (block.type !== "tool_use") return null;
  const name = block.name ?? "";
  if (!EDIT_TOOLS.has(name)) return null;
  const input = block.input ?? {};
  const raw =
    (typeof input.path === "string" && input.path) ||
    (typeof input.file_path === "string" && input.file_path) ||
    (typeof input.target_notebook === "string" && input.target_notebook) ||
    null;
  if (!raw) return null;
  const path = raw.trim();
  if (!path || SKIP_NAME_RE.test(path)) return null;
  return path;
}

/**
 * Extract the last completed turn: user prompt + final assistant text reply
 * + files touched via Write/StrReplace/EditNotebook.
 */
export function extractLastTurn(transcriptRaw: string): TurnExcerpt | null {
  const entries: TranscriptEntry[] = [];
  for (const line of transcriptRaw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      entries.push(JSON.parse(trimmed) as TranscriptEntry);
    } catch {
      // ignore malformed lines
    }
  }

  let lastUserIdx = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx === -1) return null;

  const userPrompt = cleanUserPrompt(
    textFromContent(entries[lastUserIdx]?.message?.content).text,
  );

  const assistantTexts: { text: string; hasTools: boolean }[] = [];
  const changed: string[] = [];
  const seen = new Set<string>();

  for (let i = lastUserIdx + 1; i < entries.length; i++) {
    const entry = entries[i];
    if (entry?.role !== "assistant") continue;
    const content = entry.message?.content;
    const extracted = textFromContent(content);
    if (extracted.text) assistantTexts.push(extracted);

    if (Array.isArray(content)) {
      for (const block of content) {
        const path = pathFromToolBlock(block);
        if (path && !seen.has(path)) {
          seen.add(path);
          changed.push(path);
        }
      }
    }
  }

  const pure = [...assistantTexts].reverse().find((t) => !t.hasTools);
  const reply =
    (pure ?? assistantTexts[assistantTexts.length - 1])?.text ?? "";

  if (!reply && changed.length === 0) return null;

  return {
    reply: reply || "(no text reply)",
    userPrompt: userPrompt || undefined,
    changedFiles: changed,
  };
}

export function resolveTranscriptPath(opts: {
  transcriptPath?: string | null;
  conversationId?: string;
}): string | null {
  const candidates: string[] = [];

  if (opts.transcriptPath) candidates.push(opts.transcriptPath);
  if (process.env.CURSOR_TRANSCRIPT_PATH) {
    candidates.push(process.env.CURSOR_TRANSCRIPT_PATH);
  }

  for (const p of candidates) {
    if (p && existsSync(p)) return p;
  }

  const conversationId = opts.conversationId?.trim();
  if (!conversationId) return null;

  const projectsRoot = join(homedir(), ".cursor", "projects");
  if (!existsSync(projectsRoot)) return null;

  try {
    for (const project of readdirSync(projectsRoot)) {
      const direct = join(
        projectsRoot,
        project,
        "agent-transcripts",
        conversationId,
        `${conversationId}.jsonl`,
      );
      if (existsSync(direct)) return direct;

      const dir = join(
        projectsRoot,
        project,
        "agent-transcripts",
        conversationId,
      );
      if (existsSync(dir)) {
        try {
          const files = readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
          if (files.length === 1) return join(dir, files[0]);
          const named = files.find((f) => f.startsWith(conversationId));
          if (named) return join(dir, named);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    return null;
  }

  return null;
}

export function loadTurnFromTranscript(opts: {
  transcriptPath?: string | null;
  conversationId?: string;
}): TurnExcerpt | null {
  const path = resolveTranscriptPath(opts);
  if (!path) return null;
  try {
    const raw = readFileSync(path, "utf8");
    return extractLastTurn(raw);
  } catch (err) {
    console.error(
      "[telegram-notify] failed to read transcript:",
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

/** True if the latest user turn in the transcript looks like `needle`. */
export function transcriptMatchesUserText(opts: {
  transcriptPath?: string | null;
  conversationId?: string;
  needle: string;
}): boolean {
  const needle = opts.needle.trim();
  if (!needle) return false;
  const turn = loadTurnFromTranscript(opts);
  const prompt = turn?.userPrompt?.trim() ?? "";
  if (!prompt) return false;
  if (prompt === needle) return true;
  // followup may be wrapped / lightly prefixed by Cursor
  if (prompt.includes(needle)) return true;
  if (needle.length > 24 && needle.includes(prompt) && prompt.length > 12) {
    return true;
  }
  return false;
}

export type SendableFile = {
  path: string;
  size: number;
};

/** Filter to existing, size-limited files ready to upload. */
export function selectSendableFiles(
  paths: string[],
  opts?: { maxFiles?: number; maxBytes?: number },
): { files: SendableFile[]; skipped: string[] } {
  const maxFiles = opts?.maxFiles ?? 10;
  const maxBytes = opts?.maxBytes ?? 10 * 1024 * 1024;
  const files: SendableFile[] = [];
  const skipped: string[] = [];

  for (const path of paths) {
    if (files.length >= maxFiles) {
      skipped.push(`${basename(path)} (max ${maxFiles} files)`);
      continue;
    }
    if (!existsSync(path)) {
      skipped.push(`${basename(path)} (missing)`);
      continue;
    }
    try {
      const st = statSync(path);
      if (!st.isFile()) {
        skipped.push(`${basename(path)} (not a file)`);
        continue;
      }
      if (st.size > maxBytes) {
        skipped.push(
          `${basename(path)} (too large: ${Math.round(st.size / 1024)}KB)`,
        );
        continue;
      }
      if (st.size === 0) {
        skipped.push(`${basename(path)} (empty)`);
        continue;
      }
      // Skip likely-binary huge-risk extensions we don't want as docs? Allow common ones.
      void extname(path);
      files.push({ path, size: st.size });
    } catch {
      skipped.push(`${basename(path)} (unreadable)`);
    }
  }

  return { files, skipped };
}
