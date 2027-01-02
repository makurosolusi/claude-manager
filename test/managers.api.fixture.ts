import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, spyOn } from "bun:test";
import type { Server } from "bun";
import { CliError } from "../src/cli.error.ts";
import { openDb } from "../src/db/db.schema.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { allowlists } from "../src/server/access.guard.ts";
import { atOnce } from "../src/server/at.once.wire.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { gatedFetch } from "../src/server/dashboard.serve.ts";
import { resetAgentsCache } from "../src/server/managers.service.ts";
import { resetSessionCache } from "../src/server/managers.id.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";

// Shared by the managers REST tests; the fake host and the temp home are set up per test by the hooks below.
// test-only values
export const PORT = 5757;
export const HOST = `127.0.0.1:${PORT}`;
export const TOKEN = "t".repeat(64);
export const ID = "4b0cf840-1111-4222-8333-444455556666";
export const OTHER = "5c1df951-2222-4333-8444-555566667777";
export const UUID = "6d2e0a62-3333-4444-8555-666677778888";
export const LOOP: WriteSession = { readOnly: false, token: TOKEN, access: allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", PORT) };
export const NO_CLAUDE = "/no/claude";
export const CLEARED = "7e3f1b73-4444-4555-8666-777788889999";
export const LAN = "192.168.1.20";
export const LAN_SESSION: WriteSession = { readOnly: false, token: TOKEN, access: allowlists({ allowedHosts: [], allowedOrigins: [] }, LAN, PORT) };

export const record = (over: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id: ID, cwd: "/tmp/p", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: "2026-11-28T10:00:00Z", lastEventAt: null, pid: null, exit: null, restarts: [], ...over,
});

/** Per-test state: the open db, the fake host, and the live session it reports for ID (set after a /clear). */
export const h: { db: Database; host: { stop(): void } | null; cleared: string | undefined } = { db: undefined as never, host: null, cleared: undefined };
export const calls: { verb: string; args: Record<string, unknown> }[] = [];
export const rec = <R>(verb: string, result: R | ((args: Record<string, unknown>) => R)) => (args: Record<string, unknown>) => {
  calls.push({ verb, args });
  return typeof result === "function" ? (result as (a: Record<string, unknown>) => R)(args) : result;
};
export const HANDLERS: HostHandlers = {
  ping: () => ({ pid: process.pid, startedAt: "", uptimeMs: 1, managers: 1, version: "test" }),
  list: rec("list", { managers: [record()] }),
  start: rec("start", (a) => {
    if (a.cwd === NO_CLAUDE) throw new CliError("chat: failed to start claude", 1, "conflict", "claude-missing");
    return record({ cwd: a.cwd as string });
  }),
  status: rec("status", (a) => {
    if (a.managerId !== ID) throw new CliError(`unknown manager ${a.managerId}`, 1, "not_found");
    return { manager: record({ sessionId: h.cleared }), events: [], openCalls: [], approvals: [] } as never;
  }),
  send: rec("send", { accepted: true as const }),
  interrupt: rec("interrupt", { accepted: true as const }),
  stop: rec("stop", record({ status: "suspended" })),
  checkpoint: rec("checkpoint", { queued: true }),
  pin: rec("pin", (a) => record({ pinned: a.pinned as boolean })),
  recover: rec("recover", record()),
  rename: rec("rename", (a) => {
    if (a.managerId !== ID) throw new CliError(`unknown manager ${a.managerId}`, 1, "not_found");
    return record(a.name === null ? {} : { name: a.name as string });
  }),
  forget: rec("forget", { forgotten: true as const }),
  permissionMode: rec("permissionMode", (a) => ({ manager: record({ permissionMode: a.mode as never }), applied: "live" as const })),
  continue: rec("continue", (a) => {
    if (a.sessionId === OTHER) throw new CliError(`session ${OTHER} is running in the background; use Fork`, 1, "conflict");
    return record({ id: a.sessionId as string });
  }),
  approvals: rec("approvals", { items: [] }),
  "approval.answer": rec("approval.answer", (a) => {
    if (a.approvalId === "gone") throw new CliError("already answered by loopback", 1, "conflict");
    return { id: a.approvalId } as never;
  }),
};

export const server = (ip: string) => ({ requestIP: () => ({ address: ip }) }) as unknown as Server<unknown>;
export const WRITE_HEADERS = { origin: `http://${HOST}`, "x-cm-token": TOKEN, "content-type": "application/json", "sec-fetch-site": "same-origin" };

export function req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const base = method === "GET" ? {} : WRITE_HEADERS;
  return new Request(`http://${HOST}${path}`, { method, headers: { host: HOST, ...base, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
}
export async function call(r: Request, session = LOOP, ip = "127.0.0.1") {
  const inner = (x: Request) => handleRequest(x, h.db, PORT, undefined, session) ?? new Response("Not Found", { status: 404 });
  const res = await gatedFetch(inner, session.access!)(r, server(ip));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
export const lastCall = () => calls.at(-1)!;


/** Registers the per-test hooks: a fresh db and a fake host serving HANDLERS. Call once at the top of each managers REST test file. */
export function useManagersApi(): void {
  let quiet: { mockRestore(): void };
  beforeEach(() => {
    resetSessionCache();
    h.db = openDb();
    calls.length = 0;
    resetAgentsCache(async () => []); // test-only: no live sessions
    h.host = serveHost({ handlers: HANDLERS, log: () => {} });
    quiet = spyOn(atOnce, "sent").mockImplementation(() => {}); // his message starts nothing behind the route
  });
  afterEach(async () => {
    await new Promise((r) => setImmediate(r)); // it is told after the answer
    quiet.mockRestore();
    h.host?.stop();
    h.host = null;
    h.db.close();
  });
}
