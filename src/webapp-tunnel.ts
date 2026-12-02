import { spawn, type ChildProcess } from "node:child_process";

const URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

export type TunnelHandle = {
  url: string;
  process: ChildProcess;
  stop: () => void;
};

/** Start `cloudflared tunnel --url http://127.0.0.1:PORT` and wait for public URL. */
export async function startCloudflaredTunnel(
  localPort: number,
  opts?: { timeoutMs?: number },
): Promise<TunnelHandle> {
  const timeoutMs = opts?.timeoutMs ?? 45_000;
  // http2: QUIC often times out on restricted networks (VPN / some ISPs)
  const protocol =
    process.env.TELEGRAM_WEBAPP_TUNNEL_PROTOCOL?.trim() || "http2";
  const child = spawn(
    "cloudflared",
    [
      "tunnel",
      "--no-autoupdate",
      "--protocol",
      protocol,
      "--url",
      `http://127.0.0.1:${localPort}`,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  let settled = false;
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGTERM");
        reject(new Error("cloudflared: timeout waiting for public URL"));
      }
    }, timeoutMs);

    const onChunk = (buf: Buffer) => {
      const text = buf.toString("utf8");
      process.stderr.write(`[cloudflared] ${text}`);
      const match = text.match(URL_RE);
      if (match && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve(match[0]);
      }
    };

    child.stdout?.on("data", onChunk);
    child.stderr?.on("data", onChunk);
    child.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
    child.on("exit", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`cloudflared exited early (code ${code})`));
      }
    });
  });

  return {
    url,
    process: child,
    stop: () => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    },
  };
}
