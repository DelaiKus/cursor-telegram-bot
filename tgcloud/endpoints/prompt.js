import { EndpointError } from "sdk";
import { isAllowed } from "../lib/auth.js";
import { callMac, recordJob } from "../lib/mac.js";

export default async function (input, ctx) {
  const userId = ctx.initData?.user?.id;
  if (!userId) throw new EndpointError("No user", { code: "NO_USER" });
  if (!(await isAllowed(userId))) {
    throw new EndpointError("Forbidden", { code: "FORBIDDEN" });
  }
  const text = String(input?.text ?? "").trim();
  if (!text) throw new EndpointError("empty text", { code: "BAD_INPUT" });

  const payload = {
    chatId: String(userId),
    text,
    sessionKey: input?.sessionKey,
    via: "webapp",
  };
  const res = await callMac("/v1/prompt", payload);
  await recordJob({
    chatId: userId,
    kind: "prompt",
    payload,
    status: res.ok ? "accepted" : res.offline ? "offline" : "error",
    error: res.ok ? null : res.error,
  });
  if (!res.ok) {
    throw new EndpointError(res.error || "daemon error", {
      code: res.offline ? "DAEMON_OFFLINE" : "DAEMON_ERROR",
    });
  }
  return {
    ok: true,
    queued: true,
    note:
      res.data?.note ||
      "В очереди Composer/SDK на Mac. Ack придёт в чат бота.",
    ...(res.data || {}),
  };
}
