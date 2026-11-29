import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { Server } from "bun";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { openDb } from "../src/db/db.schema.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { cleanManagerName } from "../src/host/manager.name.ts";
import { allowlists } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { gatedFetch } from "../src/server/dashboard.serve.ts";
import { resetAgentsCache } from "../src/server/managers.service.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();

const PORT = 5757;
const HOST = `127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64);
const ID = "4b0cf840-1111-4222-8333-444455556666";
const OTHER = "5c1df951-2222-4333-8444-555566667777";
const LOOP: WriteSession = { readOnly: false, token: TOKEN, access: allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", PORT) };

const record = (over: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id: ID, cwd: "/tmp/p", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00Z", lastEventAt: null, pid: null, exit: null, restarts: [], ...over,
});

let db: Database;
let host: { stop(): void } | null = null;
const calls: { verb: string; args: Record<string, unknown> }[] = [];
const rec = <R>(verb: string, result: R | ((args: Record<string, unknown>) => R)) => (args: Record<string, unknown>) => {
  calls.push({ verb, args });
  return typeof result === "function" ? (result as (a: Record<string, unknown>) => R)(args) : result;
};
const HANDLERS = {
  ping: () => ({ pid: process.pid, startedAt: "", uptimeMs: 1, managers: 1, version: "test" }),
  list: rec("list", { managers: [record()] }),
  rename: rec("rename", (a) => {
    if (a.managerId !== ID) throw new CliError(`unknown manager ${a.managerId}`, 1, "not_found");
    return record(a.name === null ? {} : { name: a.name as string });
  }),
} as unknown as HostHandlers;

beforeEach(() => {
  db = openDb();
  calls.length = 0;
  resetAgentsCache();
  process.env.CLAUDE_MANAGER_CLAUDE_BIN = join(home.home, "no-claude"); // test-only: `claude agents` unavailable
  host = serveHost({ handlers: HANDLERS, log: () => {} });
});
afterEach(() => {
  host?.stop();
  host = null;
  db.close();
  delete process.env.CLAUDE_MANAGER_CLAUDE_BIN;
});

const server = (ip: string) => ({ requestIP: () => ({ address: ip }) }) as unknown as Server<unknown>;
const WRITE_HEADERS = { origin: `http://${HOST}`, "x-cm-token": TOKEN, "content-type": "application/json", "sec-fetch-site": "same-origin" };

function req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const base = method === "GET" ? {} : WRITE_HEADERS;
  return new Request(`http://${HOST}${path}`, { method, headers: { host: HOST, ...base, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
}
async function call(r: Request, session = LOOP, ip = "127.0.0.1") {
  const inner = (x: Request) => handleRequest(x, db, PORT, undefined, session) ?? new Response("Not Found", { status: 404 });
  const res = await gatedFetch(inner, session.access!)(r, server(ip));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const lastCall = () => calls.at(-1)!;

describe("managers REST, rename and missing folders", () => {
  test("GET /api/managers: cwdMissing only on rows whose folder is gone", async () => {
    const alive = join(home.home, "alive");
    mkdirSync(alive);
    const original = HANDLERS.list;
    HANDLERS.list = rec("list", { managers: [record({ cwd: alive }), record({ id: OTHER, cwd: join(home.home, "gone") })] });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const r = await call(req("GET", "/api/managers"));
    warn.mockRestore();
    HANDLERS.list = original;
    const rows = r.body.managers as { id: string; cwdMissing?: true }[];
    expect(rows.find((m) => m.id === ID)).not.toHaveProperty("cwdMissing");
    expect(rows.find((m) => m.id === OTHER)?.cwdMissing).toBe(true);
  });

  test("POST /:id/rename → 200 record; null clears; 404 unknown; 400 bad name; 403 read-only", async () => {
    const url = `/api/managers/${ID}/rename`;
    const ok = await call(req("POST", url, { name: "  Shipping  " }));
    expect(ok.status).toBe(200);
    expect(lastCall()).toEqual({ verb: "rename", args: { managerId: ID, name: "  Shipping  ", by: "loopback" } });
    expect((await call(req("POST", url, { name: null }))).status).toBe(200);
    expect((await call(req("POST", `/api/managers/${OTHER}/rename`, { name: "x" }))).status).toBe(404);
    calls.length = 0;
    for (const body of [{ name: "" }, { name: "   " }, { name: "x".repeat(61) }, { name: 5 }, {}]) {
      expect([JSON.stringify(body), (await call(req("POST", url, body))).status]).toEqual([JSON.stringify(body), 400]);
    }
    expect((await call(req("POST", url, { name: "x".repeat(60) }))).status).toBe(200);
    calls.length = 0;
    expect((await call(req("POST", url, { name: "x" }), { readOnly: true, token: null, access: LOOP.access })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("POST /:id/rename: a name that is empty after stripping control and bidi characters is a 400", async () => {
    const url = `/api/managers/${ID}/rename`;
    calls.length = 0;
    for (const name of ["\u0000\u001F\u007F", "‮⁦⁩ ", `‪${" ".repeat(3)}‬`]) {
      expect([JSON.stringify(name), (await call(req("POST", url, { name }))).status]).toEqual([JSON.stringify(name), 400]);
    }
    expect(calls).toEqual([]);
    expect((await call(req("POST", url, { name: `${"x".repeat(60)}‮\u0007` }))).status).toBe(200);
  });

  test("cleanManagerName drops control and bidi override characters, then trims", () => {
    expect(cleanManagerName("a‮b\u0000c⁧d\n e ")).toBe("abcd e");
    expect(cleanManagerName("  Shipping  ")).toBe("Shipping");
    expect(cleanManagerName("\u007F")).toBe("");
  });
});
