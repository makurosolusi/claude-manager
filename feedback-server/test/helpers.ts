import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import type { RelayLimits } from "../src/peers.config.ts";

// test-only tokens
export const ADMIN = "admin-token-0123456789";
export const DEV_A = "device-a-token-0123456789";
export const DEV_B = "device-b-token-0123456789";

/** `relay` overrides relay limits before the app is built (the rate limiters read their limit once, at build). */
export function makeServer(extraEnv: Record<string, string> = {}, relay: Partial<RelayLimits> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "fb-test-"));
  const cfg = loadConfig({ FEEDBACK_ADMIN_TOKEN: ADMIN, FEEDBACK_DEVICE_TOKENS: `phone:${DEV_A},laptop:${DEV_B}`, FEEDBACK_DATA_DIR: dir, PORT: "3001", ...extraEnv });
  Object.assign(cfg.relay, relay);
  const db = openDb(dir);
  const logs: string[] = [];
  const app = createApp(cfg, db, (l) => logs.push(l));
  const call = (method: string, path: string, opts: { token?: string; body?: unknown; raw?: string; ip?: string } = {}) =>
    app.handle(new Request(`http://localhost${path}`, {
      method,
      headers: { ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...(opts.ip ? { "cf-connecting-ip": opts.ip } : {}), "content-type": "application/json" },
      body: opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)),
    }));
  /** Makes a reader token through the admin API and returns the raw token. */
  const reader = async (name: string, projects: string[]) => {
    const r = await call("POST", "/v1/admin/tokens", { token: ADMIN, body: { name, projects } });
    return ((await r.json()) as { token: string }).token;
  };
  return { app, cfg, db, dir, logs, call, reader, close: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}
