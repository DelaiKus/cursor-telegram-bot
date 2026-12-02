import { fetch } from "sdk";
import { db } from "sdk";
import { jobs } from "../schema.js";
import { getDaemonConfig } from "./settings.js";

function jobId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * POST JSON to the Mac daemon. Returns { ok, status, data, error }.
 */
export async function callMac(path, body) {
  const cfg = await getDaemonConfig();
  if (!cfg.macBaseUrl || !cfg.daemonSecret) {
    return {
      ok: false,
      offline: true,
      error:
        "Mac daemon не настроен.\nВладелец: /daemon https://your-tunnel.example SECRET",
    };
  }

  const url = `${cfg.macBaseUrl}${path.startsWith("/") ? path : `/${path}`}`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-daemon-secret": cfg.daemonSecret,
      },
      body: fetch.body.json(body ?? {}),
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error:
          data?.error ||
          `Mac daemon HTTP ${res.status}`,
        data,
      };
    }
    return { ok: true, status: res.status, data };
  } catch (err) {
    return {
      ok: false,
      offline: true,
      error: `Mac daemon offline: ${err?.message || String(err)}`,
    };
  }
}

export async function callMacGet(path) {
  const cfg = await getDaemonConfig();
  if (!cfg.macBaseUrl || !cfg.daemonSecret) {
    return {
      ok: false,
      offline: true,
      error: "Mac daemon не настроен (/daemon …).",
    };
  }
  const url = `${cfg.macBaseUrl}${path.startsWith("/") ? path : `/${path}`}`;
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: { "x-daemon-secret": cfg.daemonSecret },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: data?.error || `HTTP ${res.status}`,
        data,
      };
    }
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      offline: true,
      error: `Mac daemon offline: ${err?.message || String(err)}`,
    };
  }
}

export async function recordJob(opts) {
  const id = jobId();
  const now = new Date().toISOString();
  await db
    .insert(jobs)
    .values({
      id,
      chatId: String(opts.chatId),
      kind: opts.kind,
      payload: JSON.stringify(opts.payload ?? {}),
      status: opts.status,
      error: opts.error ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  return id;
}
