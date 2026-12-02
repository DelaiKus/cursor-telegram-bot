const tg = window.Telegram?.WebApp;
tg?.ready();
tg?.expand();
tg?.setHeaderColor?.("#0a0a0a");
tg?.setBackgroundColor?.("#0a0a0a");
try {
  tg?.requestFullscreen?.();
} catch {
  /* older clients */
}
tg?.disableVerticalSwipes?.();

const els = {
  cwd: document.getElementById("cwd"),
  sessions: document.getElementById("sessions"),
  count: document.getElementById("session-count"),
  active: document.getElementById("active-label"),
  prompt: document.getElementById("prompt"),
  send: document.getElementById("send"),
  refresh: document.getElementById("refresh"),
  hint: document.getElementById("hint"),
  outbox: document.getElementById("outbox"),
};

/** @type {{ text: string; at: string; status: string }[]} */
const recentSent = [];
let statusPinnedUntil = 0;
let sending = false;
let hasActiveSession = false;

const useServerless = typeof tg?.Serverless?.call === "function";

function setHint(text, kind, pinMs = 0) {
  els.hint.textContent = text;
  els.hint.classList.remove("ok", "err");
  if (kind) els.hint.classList.add(kind);
  if (pinMs > 0) statusPinnedUntil = Date.now() + pinMs;
}

function syncSendEnabled() {
  const can = !sending && hasActiveSession && Boolean(els.prompt.value.trim());
  els.send.disabled = !can;
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderOutbox() {
  if (!els.outbox) return;
  if (!recentSent.length) {
    els.outbox.innerHTML = "";
    els.outbox.hidden = true;
    return;
  }
  els.outbox.hidden = false;
  els.outbox.innerHTML =
    `<div class="outbox-head">Sent</div>` +
    recentSent
      .slice(0, 5)
      .map(
        (m) => `
      <div class="outbox-item${m.status === "failed" ? " failed" : ""}">
        <div class="outbox-meta">${escapeHtml(m.at)} · ${escapeHtml(m.status)}</div>
        <div class="outbox-text">${escapeHtml(m.text)}</div>
      </div>`,
      )
      .join("");
}

function renderSessions(state) {
  const list = state.sessions || [];
  els.count.textContent = String(list.length);
  els.cwd.textContent = state.cwd || "no workspace";
  const active = list.find((s) => s.active);
  hasActiveSession = Boolean(active);
  els.active.textContent = active
    ? `active · ${active.label}`
    : "Нет активной сессии";
  syncSendEnabled();

  if (!list.length) {
    els.sessions.innerHTML =
      '<div class="empty">Пока пусто.<br/>Сделай задачу в Cursor или /new в чате.</div>';
    return;
  }

  els.sessions.innerHTML = "";
  for (const s of list) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "session" + (s.active ? " active" : "");
    btn.innerHTML = `
      <div class="session-row">
        <span class="dot"></span>
        <span class="session-title">${escapeHtml(s.name)}</span>
      </div>
      <div class="session-meta">${escapeHtml(s.kind)}/${escapeHtml(s.idShort)}${
        s.busy ? " · busy" : ""
      }</div>`;
    btn.addEventListener("click", async () => {
      try {
        await callEndpoint("active", { sessionKey: s.sessionKey });
        tg?.HapticFeedback?.selectionChanged?.();
        await load({ quiet: true });
      } catch (err) {
        setHint(err.message, "err", 8000);
      }
    });
    els.sessions.appendChild(btn);
  }
}

function callEndpoint(name, input = {}) {
  return new Promise((resolve, reject) => {
    if (useServerless) {
      tg.Serverless.call(name, input, (err, result) => {
        if (err) {
          reject(
            new Error(err.message || err.description || "endpoint error"),
          );
          return;
        }
        resolve(result);
      });
      return;
    }
    // Local fallback (TELEGRAM_WEBAPP_DEV / old self-hosted webapp-server)
    const headers = {
      "Content-Type": "application/json",
      "X-Telegram-Init-Data":
        tg?.initData ||
        (new URLSearchParams(location.search).get("dev") === "1" ? "dev" : ""),
    };
    const path =
      name === "state"
        ? "/api/state"
        : name === "active"
          ? "/api/active"
          : name === "prompt"
            ? "/api/prompt"
            : `/api/${name}`;
    fetch(path, {
      method: name === "state" ? "GET" : "POST",
      headers,
      body: name === "state" ? undefined : JSON.stringify(input),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.ok === false) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        resolve(data);
      })
      .catch(reject);
  });
}

async function load(opts = {}) {
  const quiet = Boolean(opts.quiet);
  if (!quiet && Date.now() > statusPinnedUntil) setHint("Загрузка…");
  try {
    const state = await callEndpoint("state", {});
    renderSessions(state);
    if (!quiet && Date.now() > statusPinnedUntil) {
      setHint(
        hasActiveSession
          ? useServerless
            ? "Serverless Mini App → Mac daemon. Не печатай в Cursor, пока ждёшь followup."
            : "Send → Composer/SDK. Не печатай в Cursor, пока ждёшь followup."
          : "Нет активной сессии — /new в чате.",
      );
    }
  } catch (err) {
    setHint(err.message, "err", 10000);
    els.sessions.innerHTML = `<div class="empty">${escapeHtml(err.message)}</div>`;
    hasActiveSession = false;
    syncSendEnabled();
  }
}

async function sendPrompt() {
  const text = els.prompt.value.trim();
  if (!text || sending || !hasActiveSession) return;
  sending = true;
  els.send.textContent = "Sending…";
  syncSendEnabled();
  setHint("Отправляю…", undefined, 60000);
  try {
    const res = await callEndpoint("prompt", { text });
    recentSent.unshift({
      text,
      at: new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
      status: "queued",
    });
    if (recentSent.length > 8) recentSent.length = 8;
    renderOutbox();
    els.prompt.value = "";
    tg?.HapticFeedback?.notificationOccurred?.("success");
    setHint(res.note || "Ушло на Mac daemon.", "ok", 12000);
    await load({ quiet: true });
  } catch (err) {
    tg?.HapticFeedback?.notificationOccurred?.("error");
    recentSent.unshift({
      text,
      at: new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
      status: "failed",
    });
    if (recentSent.length > 8) recentSent.length = 8;
    renderOutbox();
    setHint(`Не ушло: ${err.message}`, "err", 15000);
  } finally {
    sending = false;
    els.send.textContent = "Send";
    syncSendEnabled();
  }
}

els.prompt.addEventListener("input", syncSendEnabled);
els.prompt.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    void sendPrompt();
  }
});
els.send.addEventListener("click", () => void sendPrompt());
els.refresh.addEventListener("click", () => void load());
document.getElementById("fullscreen")?.addEventListener("click", () => {
  try {
    if (tg?.isFullscreen) tg.exitFullscreen?.();
    else tg?.requestFullscreen?.() ?? tg?.expand?.();
  } catch (err) {
    setHint(err?.message || "Fullscreen недоступен", "err", 6000);
  }
});

renderOutbox();
void load();
