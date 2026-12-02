import { EndpointError } from "sdk";
import { isAllowed } from "../lib/auth.js";
import { callMacGet } from "../lib/mac.js";

export default async function (_input, ctx) {
  const userId = ctx.initData?.user?.id;
  if (!userId) throw new EndpointError("No user", { code: "NO_USER" });
  if (!(await isAllowed(userId))) {
    throw new EndpointError("Forbidden", { code: "FORBIDDEN" });
  }
  const res = await callMacGet("/v1/sessions");
  if (!res.ok) {
    throw new EndpointError(res.error || "daemon error", {
      code: res.offline ? "DAEMON_OFFLINE" : "DAEMON_ERROR",
    });
  }
  return res.data;
}
