import { join } from "node:path";

export const MIN_TOKEN_LENGTH = 16;
export const MIN_PAGE_TOKEN_LENGTH = 24;
export const RATE_LIMIT_PER_HOUR = 30;
export const MAX_BODY_BYTES = 64 * 1024;

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  adminToken: string;
  /** token -> device name */
  devices: Map<string, string>;
  pageToken: string | null;
}

/** Throws a message naming the bad variable (never its value) so a misconfigured site fails loudly at start. */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const adminToken = env.FEEDBACK_ADMIN_TOKEN?.trim() ?? "";
  if (adminToken.length < MIN_TOKEN_LENGTH) throw new Error(`FEEDBACK_ADMIN_TOKEN must be set (>= ${MIN_TOKEN_LENGTH} chars)`);

  const devices = new Map<string, string>();
  for (const pair of (env.FEEDBACK_DEVICE_TOKENS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const i = pair.indexOf(":");
    const name = pair.slice(0, i);
    const token = pair.slice(i + 1);
    if (i < 1 || !/^[A-Za-z0-9._-]{1,40}$/.test(name)) throw new Error("FEEDBACK_DEVICE_TOKENS: each entry must be name:token (name A-Z a-z 0-9 . _ -)");
    if (token.length < MIN_TOKEN_LENGTH) throw new Error(`FEEDBACK_DEVICE_TOKENS: token of device "${name}" is shorter than ${MIN_TOKEN_LENGTH} chars`);
    if (token === adminToken || devices.has(token)) throw new Error(`FEEDBACK_DEVICE_TOKENS: token of device "${name}" is not unique`);
    devices.set(token, name);
  }

  const rawPort = env.PORT ?? "3001";
  const port = /^\d{1,5}$/.test(rawPort) ? Number(rawPort) : 0;
  if (port < 1 || port > 65535) throw new Error("PORT must be an integer 1-65535");
  const pageToken = env.FEEDBACK_PAGE_TOKEN?.trim() || null;
  if (pageToken && pageToken.length < MIN_PAGE_TOKEN_LENGTH) throw new Error(`FEEDBACK_PAGE_TOKEN must be at least ${MIN_PAGE_TOKEN_LENGTH} chars when set`);
  return {
    port,
    host: "127.0.0.1",
    dataDir: env.FEEDBACK_DATA_DIR ?? join(process.cwd(), "data"),
    adminToken,
    devices,
    pageToken,
  };
}
