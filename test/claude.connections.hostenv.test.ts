import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeList } from "../src/claude/connection.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeClaudeConnectionModule } from "../src/server/claude.connection.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

// GET /api/claude/connections/host-env and POST /import-host-env: through the host, owner only, never a token value.
useTempHome();
const SECRET = "sk-host-env-secret-token-wxyz"; // test-only: the value the host env holds; must never come back
const FOUND = [{ name: "ANTHROPIC_AUTH_TOKEN", fp: "…wxyz·1a2b3c4d", baseUrlHost: "proxy.example.test" }];
const BASE = "http://127.0.0.1:5791";
const TOKEN = "t".repeat(64); // test-only
const RW: WriteSession = { readOnly: false, token: TOKEN };
const calls: string[] = [];
const HANDLERS = {
  ping: () => ({ pid: process.pid, startedAt: "", uptimeMs: 1, managers: 0, version: "test" }),
  "connections.hostEnv": () => (calls.push("hostEnv"), { found: FOUND }),
  "connections.importHostEnv": () => {
    calls.push("importHostEnv");
    writeList({ version: 2, mode: "auto", setAt: "", source: "ui", entries: [{ id: "host-env", name: "From host env", kind: "token", baseUrl: "https://proxy.example.test", token: SECRET, tokenSetAt: "" }] }, "none");
    return { id: "host-env", name: "From host env", fp: FOUND[0]!.fp };
  },
  "connections.apply": () => (calls.push("apply"), { restarted: 0, pending: 0 }),
  "connections.usedBy": () => ({ usedBy: {} }),
} as unknown as HostHandlers;

let db: Database;
let host: { stop(): void } | null = null;
beforeEach(() => {
  db = openDb();
  calls.length = 0;
  host = serveHost({ handlers: HANDLERS, log: () => {} });
});
afterEach(() => {
  host?.stop();
  db.close();
});
const mod = makeClaudeConnectionModule();
const get = (agent = false) => {
  const r = new Request(`${BASE}/api/claude/connections/host-env`);
  if (agent) markActor(r, "manager:m1");
  return mod.read(db, new URL(r.url), r) as Promise<Response>;
};
const post = (etag: string, agent = false) => {
  const r = new Request(`${BASE}/api/claude/connections/import-host-env`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": etag }, body: "{}" });
  if (agent) markActor(r, "manager:m1");
  return mod.write(r, db, "/api/claude/connections/import-host-env", RW, 5791);
};

describe("host env routes", () => {
  test("GET returns the host's findings: names and fingerprints only; agents get 403", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ found: FOUND });
    expect((await get(true)).status).toBe(403);
  });

  test("POST moves the host env token through the host and answers the list view, never the token", async () => {
    expect((await post("stale")).status).toBe(412);
    const res = await post("none");
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(JSON.parse(text).entries.map((e: { name: string }) => e.name)).toEqual(["From host env"]);
    expect(text).not.toContain(SECRET);
    expect(calls).toEqual(["importHostEnv", "apply"]);
    expect((await post("none", true)).status).toBe(403);
  });

  test("host down: a clear 503 for both", async () => {
    host?.stop();
    host = null;
    const g = await get();
    expect(g.status).toBe(503);
    expect(((await g.json()) as { error: string }).error).toContain("host is not running");
    expect((await post("none")).status).toBe(503);
  });
});
