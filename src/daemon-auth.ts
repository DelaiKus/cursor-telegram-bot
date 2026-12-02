import type { IncomingMessage } from "node:http";
import { timingSafeEqual } from "node:crypto";

export function requireDaemonSecret(
  req: IncomingMessage,
  secret: string,
): boolean {
  const got =
    req.headers["x-daemon-secret"]?.toString() ||
    req.headers["authorization"]?.toString().replace(/^Bearer\s+/i, "") ||
    "";
  if (!secret || !got) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(secret);
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
