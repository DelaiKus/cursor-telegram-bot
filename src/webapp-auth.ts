import { createHmac, timingSafeEqual } from "node:crypto";

export type WebAppUser = {
  id: number;
  first_name?: string;
  username?: string;
};

/**
 * Validate Telegram Mini App initData (HMAC-SHA256).
 * @see https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
export function validateWebAppInitData(
  initData: string,
  botToken: string,
  opts?: { maxAgeSec?: number },
): { ok: true; user: WebAppUser; authDate: number } | { ok: false; error: string } {
  if (!initData?.trim()) return { ok: false, error: "missing initData" };

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return { ok: false, error: "missing hash" };

  const pairs: string[] = [];
  for (const [key, value] of params.entries()) {
    if (key === "hash") continue;
    pairs.push(`${key}=${value}`);
  }
  pairs.sort();
  const dataCheckString = pairs.join("\n");

  const secretKey = createHmac("sha256", "WebAppData").update(botToken).digest();
  const calculated = createHmac("sha256", secretKey)
    .update(dataCheckString)
    .digest("hex");

  const a = Buffer.from(calculated, "hex");
  const b = Buffer.from(hash, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, error: "bad hash" };
  }

  const authDate = Number(params.get("auth_date") ?? 0);
  const maxAge = opts?.maxAgeSec ?? 24 * 60 * 60;
  if (!authDate || Date.now() / 1000 - authDate > maxAge) {
    return { ok: false, error: "initData expired" };
  }

  const userRaw = params.get("user");
  if (!userRaw) return { ok: false, error: "missing user" };
  let user: WebAppUser;
  try {
    user = JSON.parse(userRaw) as WebAppUser;
  } catch {
    return { ok: false, error: "bad user json" };
  }
  if (!user?.id) return { ok: false, error: "missing user.id" };

  return { ok: true, user, authDate };
}
