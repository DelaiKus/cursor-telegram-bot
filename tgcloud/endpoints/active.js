import { EndpointError } from "sdk";
import { isAllowed } from "../lib/auth.js";
import { callMac } from "../lib/mac.js";

export default async function (input, ctx) {
  const userId = ctx.initData?.user?.id;
  if (!userId) throw new EndpointError("No user", { code: "NO_USER" });
  if (!(await isAllowed(userId))) {
    throw new EndpointError("Forbidden", { code: "FORBIDDEN" });
  }
  const sessionKey = input?.sessionKey;
  if (!sessionKey) throw new EndpointError("sessionKey required", { code: "BAD_INPUT" });
  const res = await callMac("/v1/active", {
    chatId: String(userId),
    sessionKey,
  });
  if (!res.ok) {
    throw new EndpointError(res.error || "daemon error", {
      code: res.offline ? "DAEMON_OFFLINE" : "DAEMON_ERROR",
    });
  }
  return res.data;
}
