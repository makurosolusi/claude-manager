import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { Server } from "bun";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { addDivision, setProjectDefault } from "../src/divisions/divisions.service.ts";
import { clearStoppedByOwner, isStoppedByOwner, markStoppedByOwner } from "../src/host/host.ensure.ts";
import { writeOwned } from "../src/host/host.owned.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { STALE_AFTER_MS, STALL_AFTER_MS, writeBeat } from "../src/policy/heartbeat.ts";
import { allowlists } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { gatedFetch } from "../src/server/dashboard.serve.ts";
import { resetAgentsCache } from "../src/server/managers.service.ts";
import { resetSessionCache } from "../src/server/managers.id.api.ts";
import { stageImage } from "../src/server/workspace.upload.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
// test-only values
const PORT = 5757;
const HOST = `127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64);
const ID = "4b0cf840-1111-4222-8333-444455556666";
const OTHER = "5c1df951-2222-4333-8444-555566667777";
const UUID = "6d2e0a62-3333-4444-8555-666677778888";
const LOOP: WriteSession = { readOnly: false, token: TOKEN, access: allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", PORT) };
const NO_CLAUDE = "/no/claude";
const CLEARED = "7e3f1b73-4444-4555-8666-777788889999";
let cleared: string | undefined; // the live session the fake host reports for ID (set after a /clear)
const LAN = "192.168.1.20";
const LAN_SESSION: WriteSession = { readOnly: false, token: TOKEN, access: allowlists({ allowedHosts: [], allowedOrigins: [] }, LAN, PORT) };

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
const HANDLERS: HostHandlers = {
  ping: () => ({ pid: process.pid, startedAt: "", uptimeMs: 1, managers: 1, version: "test" }),
  list: rec("list", { managers: [record()] }),
  start: rec("start", (a) => {
    if (a.cwd === NO_CLAUDE) throw new CliError("chat: failed to start claude", 1, "conflict", "claude-missing");
    return record({ cwd: a.cwd as string });
  }),
  status: rec("status", (a) => {
    if (a.managerId !== ID) throw new CliError(`unknown manager ${a.managerId}`, 1, "not_found");
    return { manager: record({ sessionId: cleared }), events: [], openCalls: [], approvals: [] } as never;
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

beforeEach(() => {
  resetSessionCache();
  db = openDb();
  calls.length = 0;
  resetAgentsCache(async () => []); // test-only: no live sessions
  host = serveHost({ handlers: HANDLERS, log: () => {} });
});
afterEach(() => {
  host?.stop();
  host = null;
  db.close();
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

describe("managers REST, happy path", () => {
  test("GET /api/managers: host list, outside sessions, cap", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const r = await call(req("GET", "/api/managers"));
    warn.mockRestore();
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ managers: [record({ cwd: "/tmp/p" })].map((m) => ({ ...m, cwdMissing: true, stalledWorkers: 0, workers: 0 })), others: [], max: 4, hostHealth: [] });
  });

  test("GET /api/managers: stalledWorkers counts stalled workers of that manager, never ended ones", async () => {
    const at = (agent: string, ageMs: number) => writeBeat(ID, agent, { v: 1, ts: Date.now() - ageMs, ev: "tool", type: "wkr", tool: "Edit" });
    at("stalled", STALL_AFTER_MS + 60_000);
    at("ended", STALE_AFTER_MS + 60_000);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const r = await call(req("GET", "/api/managers"));
    warn.mockRestore();
    expect((r.body.managers as { stalledWorkers: number }[])[0]?.stalledWorkers).toBe(1);
  });

  test("GET /api/managers/outside: live sessions not owned by the host; the scan is cached for AGENTS_CACHE_MS", async () => {
    let entries = [{ id: "ab12", sessionId: OTHER, status: "busy", cwd: "/w", pid: 4242 }, { sessionId: ID }];
    resetAgentsCache(async () => entries); // test-only runner: a fake process scan
    writeOwned({ [ID]: process.pid });
    const r = await call(req("GET", "/api/managers/outside"));
    expect(r.status).toBe(200);
    const items = r.body.items as { sessionId: string; status: string; continueOptions: string[] }[];
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ sessionId: OTHER, status: "busy", agentId: "ab12", pid: 4242, continueOptions: ["fork"] });
    entries = [];
    expect(((await call(req("GET", "/api/managers/outside"))).body.items as unknown[]).length).toBe(1); // cached
  });

  test("POST /api/managers → 201 start; cwd defaults to the dashboard's git root", async () => {
    const r = await call(req("POST", "/api/managers", { prompt: "hi", agent: "manager" }));
    expect(r.status).toBe(201);
    expect(lastCall()).toEqual({ verb: "start", args: { cwd: join(import.meta.dir, ".."), agent: "manager", prompt: "hi" } });
    await call(req("POST", "/api/managers", { cwd: "/tmp/x", separate: true }));
    expect(lastCall().args).toEqual({ cwd: "/tmp/x", separate: true });
  });

  test("workspace: true passes to start and continue", async () => {
    await call(req("POST", "/api/managers", { cwd: "/tmp/x", separate: true, workspace: true }));
    expect(lastCall().args).toEqual({ cwd: "/tmp/x", separate: true, workspace: true });
    await call(req("POST", "/api/managers/continue", { sessionId: ID, mode: "fork", workspace: true }));
    expect(lastCall().args).toEqual({ sessionId: ID, mode: "fork", workspace: true });
  });

  test("divisions: choices endpoint, division passes to the host start, a division manager row names its division", async () => {
    await saveConfig(addDivision(await loadConfig(), { id: "frontend", template: "frontend" }).config);
    const c = (await call(req("GET", "/api/managers/divisions"))).body as { divisions: { id: string; name: string; roster: string[] }[]; projectDefault?: string };
    expect(c.divisions.map((d) => [d.id, d.roster.includes("coder")])).toEqual([["frontend", true]]);
    expect(c.projectDefault).toBeUndefined();
    await saveConfig(setProjectDefault(await loadConfig(), "frontend", "/tmp/app"));
    expect(((await call(req("GET", "/api/managers/divisions?cwd=/tmp/app/src"))).body).projectDefault).toBe("frontend");
    expect((await call(req("POST", "/api/managers", { cwd: "/tmp/app", division: "frontend" }))).status).toBe(201);
    expect(lastCall().args).toEqual({ cwd: "/tmp/app", division: "frontend" });
    expect((await call(req("POST", "/api/managers", { cwd: "/tmp/app", division: "../x" }))).status).toBe(400);
    const listed = HANDLERS.list;
    HANDLERS.list = rec("list", { managers: [record({ agent: "frontend-manager" }), record({ id: OTHER, agent: "coder" })] });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const list = (await call(req("GET", "/api/managers")).finally(() => { HANDLERS.list = listed; })).body.managers as { id: string; division?: string }[];
    warn.mockRestore();
    expect(list.map((m) => m.division)).toEqual(["Frontend", undefined]);
  });

  test("GET /api/managers/:id → status view with health; unknown id keeps the host's 404", async () => {
    const r = await call(req("GET", `/api/managers/${ID}`));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ manager: record(), events: [], openCalls: [], approvals: [], health: [] });
    setPrivacy(true);
    const hidden = await call(req("GET", `/api/managers/${ID}`)).finally(() => setPrivacy(false));
    expect((hidden.body.manager as ManagerRecord).cwd).toMatch(/^\[path [0-9a-f]{8}\]$/);
    expect((await call(req("GET", `/api/managers/${OTHER}`))).status).toBe(404);
    expect((await call(req("GET", "/api/managers/not-an-id"))).status).toBe(404);
  });

  test("GET /api/managers/:id: a host view without approvals reads as an empty list, not a 500", async () => {
    const status = HANDLERS.status;
    HANDLERS.status = rec("status", { manager: record(), events: [], openCalls: [] } as never);
    const r = await call(req("GET", `/api/managers/${ID}`)).finally(() => { HANDLERS.status = status; });
    expect(r.status).toBe(200);
    expect(r.body.approvals).toEqual([]);
  });

  test("actions: messages 202, interrupt 202, stop 200, pin 200, recover 201, checkpoint 200 (brain module), DELETE 200", async () => {
    const base = `/api/managers/${ID}`;
    expect((await call(req("POST", `${base}/messages`, { text: "hello", uuid: UUID }))).status).toBe(202);
    expect(lastCall()).toEqual({ verb: "send", args: { managerId: ID, text: "hello", uuid: UUID, by: "loopback" } });
    expect((await call(req("POST", `${base}/interrupt`, {}))).status).toBe(202);
    expect(lastCall().verb).toBe("interrupt");
    const stopped = await call(req("POST", `${base}/stop`, {}));
    expect([stopped.status, stopped.body.status]).toEqual([200, "suspended"]);
    const pinned = await call(req("POST", `${base}/pin`, { on: true }));
    expect([pinned.status, pinned.body.pinned]).toEqual([200, true]);
    expect(lastCall().args).toEqual({ managerId: ID, pinned: true });
    expect((await call(req("POST", `${base}/recover`, { how: "vault" }))).status).toBe(201);
    expect(lastCall().args).toEqual({ managerId: ID, how: "vault" });
    calls.length = 0;
    const cp = await call(req("POST", `${base}/checkpoint`, {}));
    expect([cp.status, cp.body]).toEqual([200, { queued: true }]);
    expect(calls).toEqual([{ verb: "checkpoint", args: { managerId: ID } }]);
    const gone = await call(req("DELETE", base));
    expect([gone.status, gone.body]).toEqual([200, { forgotten: true }]);
    expect(lastCall()).toEqual({ verb: "forget", args: { managerId: ID } });
  });

  test("approvals: `always: true` with an allow reaches the host; the old decision \"always\" and a false flag are 400", async () => {
    expect((await call(req("POST", "/api/approvals/ap1", { decision: "allow", always: true }))).status).toBe(200);
    expect(lastCall().args).toEqual({ approvalId: "ap1", decision: "allow", always: true, by: "loopback" });
    calls.length = 0;
    for (const body of [{ decision: "always" }, { decision: "allow", always: false }]) expect((await call(req("POST", "/api/approvals/ap1", body))).status).toBe(400);
    expect(calls).toEqual([]);
  });

  test("a start that failed with a code (Claude missing) answers with that code, not only the text", async () => {
    const r = await call(req("POST", "/api/managers", { cwd: NO_CLAUDE }));
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: "claude-missing" });
  });

  test("after /clear the transcript is the new session's, not the record id's", async () => {
    const dir = join(home.claude, "projects", "-tmp-p");
    mkdirSync(dir, { recursive: true });
    const line = (text: string) => `${JSON.stringify({ type: "user", uuid: text, timestamp: "2026-11-28T10:00:00Z", message: { role: "user", content: text } })}\n`;
    writeFileSync(join(dir, `${ID}.jsonl`), line("old"));
    writeFileSync(join(dir, `${CLEARED}.jsonl`), line("new"));
    cleared = CLEARED;
    resetSessionCache();
    try {
      const r = await call(req("GET", `/api/managers/${ID}/transcript`));
      expect((r.body.items as { text: string }[]).map((i) => i.text)).toEqual(["new"]);
    } finally {
      cleared = undefined;
      resetSessionCache();
    }
  });

  test("GET /:id/transcript pages the transcript without the host; 404 when there is none", async () => {
    host?.stop();
    host = null;
    const dir = join(home.claude, "projects", "-tmp-p");
    mkdirSync(dir, { recursive: true });
    const line = (n: number) => JSON.stringify({ type: "user", uuid: `u${n}`, timestamp: "2026-11-28T10:00:00Z", message: { role: "user", content: `q${n}` } });
    writeFileSync(join(dir, `${ID}.jsonl`), [1, 2, 3].map((n) => `${line(n)}\n`).join(""));
    mkdirSync(home.app, { recursive: true });
    writeFileSync(join(home.app, "config.json"), JSON.stringify({ storePromptText: false })); // analytics only: the chat still shows text
    const r = await call(req("GET", `/api/managers/${ID}/transcript?limit=2`));
    expect(r.status).toBe(200);
    expect((r.body.items as { id: string; text: string }[]).map((i) => [i.id, i.text])).toEqual([["u2", "q2"], ["u3", "q3"]]);
    const older = await call(req("GET", `/api/managers/${ID}/messages?before=${r.body.before}`));
    expect((older.body.items as { id: string }[]).map((i) => i.id)).toEqual(["u1"]);
    expect((await call(req("GET", `/api/managers/${ID}/transcript?limit=0`))).status).toBe(400);
    expect((await call(req("GET", `/api/managers/${ID}/transcript?before=-1`))).status).toBe(400);
    expect((await call(req("GET", `/api/managers/${OTHER}/transcript`))).status).toBe(404);
  });

  test("approvals: GET pending and history; POST answers with `by`", async () => {
    expect(await call(req("GET", "/api/approvals"))).toEqual({ status: 200, body: { items: [] } });
    expect(lastCall().args).toEqual({});
    await call(req("GET", "/api/approvals/history"));
    expect(lastCall().args).toEqual({ history: true });
    const r = await call(req("POST", "/api/approvals/ap1", { decision: "allow", payload: { message: "ok" } }));
    expect(r).toEqual({ status: 200, body: { id: "ap1" } });
    expect(lastCall().args).toEqual({ approvalId: "ap1", decision: "allow", message: "ok", by: "loopback" });
  });

  test("POST /api/managers/continue → 201 record; the host's 409 comes through", async () => {
    const r = await call(req("POST", "/api/managers/continue", { sessionId: ID, mode: "resume" }));
    expect([r.status, r.body.id]).toEqual([201, ID]);
    expect(lastCall()).toEqual({ verb: "continue", args: { sessionId: ID, mode: "resume" } });
    await call(req("POST", "/api/managers/continue", { sessionId: ID, mode: "fork", cwd: "/tmp/x" }));
    expect(lastCall().args).toEqual({ sessionId: ID, mode: "fork", cwd: "/tmp/x" });
    expect(await call(req("POST", "/api/managers/continue", { sessionId: OTHER, mode: "resume" })))
      .toEqual({ status: 409, body: { error: `session ${OTHER} is running in the background; use Fork` } });
  });

  test("POST /api/managers/host: ensures the host (already running → started false)", async () => {
    const r = await call(req("POST", "/api/managers/host", {}));
    expect(r).toEqual({ status: 200, body: { started: false, pid: process.pid } });
  });
});

describe("managers REST, errors", () => {
  test("host down → GETs answer 200 + hostDown, writes keep 503, both with the cause and action start-host", async () => {
    host?.stop();
    host = null;
    for (const r of [req("GET", "/api/managers"), req("GET", `/api/managers/${ID}`), req("GET", "/api/approvals")]) {
      const res = await call(r);
      expect(res.status).toBe(200);
      expect(res.body.hostDown).toBe(true);
      expect(res.body.action).toBe("start-host");
      expect(String(res.body.error)).toContain("claude-manager host");
    }
    for (const r of [req("POST", `/api/managers/${ID}/stop`, {}), req("POST", "/api/managers/continue", { sessionId: ID, mode: "fork" })]) {
      const res = await call(r);
      expect(res.status).toBe(503);
      expect(res.body.action).toBe("start-host");
      expect(res.body.hostDown).toBeUndefined();
      expect(String(res.body.error)).toContain("claude-manager host");
    }
  });

  test("after `host stop` the 503 and the list carry hostStoppedByOwner; an owner action clears the marker", async () => {
    markStoppedByOwner();
    expect((await call(req("GET", "/api/managers"))).body.hostStoppedByOwner).toBe(true);
    expect((await call(req("POST", "/api/managers/continue", { sessionId: ID, mode: "resume" }))).body.hostStoppedByOwner).toBeUndefined(); // continue cleared it
    expect(isStoppedByOwner()).toBe(false);
    markStoppedByOwner();
    host?.stop();
    host = null;
    const down = await call(req("GET", "/api/managers"));
    expect([down.status, down.body.hostDown, down.body.action, down.body.hostStoppedByOwner]).toEqual([200, true, "start-host", true]);
    clearStoppedByOwner();
    expect((await call(req("GET", "/api/managers"))).body.hostStoppedByOwner).toBeUndefined();
  });

  test("a host error status comes through: 404 unknown manager, 409 already answered", async () => {
    const unknown = await call(req("GET", `/api/managers/${OTHER}`));
    expect([unknown.status, unknown.body.error]).toEqual([404, `unknown manager ${OTHER}`]);
    const r = await call(req("POST", "/api/approvals/gone", { decision: "deny" }));
    expect(r).toEqual({ status: 409, body: { error: "already answered by loopback" } });
  });

  test("messages with staged attachments pass their ids to the host; unknown ids never reach it", async () => {
    const id = stageImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]));
    const r = await call(req("POST", `/api/managers/${ID}/messages`, { text: "look", uuid: UUID, attachments: [id] }));
    expect(r.status).toBe(202);
    expect(lastCall()).toEqual({ verb: "send", args: { managerId: ID, text: "look", uuid: UUID, by: "loopback", imageIds: [id] } });
  });

  test("bad input → 400 and the host is not called", async () => {
    const base = `/api/managers/${ID}`;
    const bad: [string, unknown][] = [
      [`${base}/messages`, { text: "", uuid: UUID }],
      [`${base}/messages`, { text: "x", uuid: "nope" }],
      [`${base}/messages`, { text: "x", uuid: UUID, attachments: ["6d2e0a62-3333-4444-8555-000000000000"] }],
      [`${base}/messages`, { text: "x", uuid: UUID, attachments: "nope" }],
      [`${base}/permission-mode`, { mode: "yolo" }],
      [`${base}/permission-mode`, {}],
      [`${base}/pin`, {}],
      [`${base}/recover`, { how: "magic" }],
      ["/api/managers", { cwd: "relative/dir" }],
      ["/api/managers", { separate: "yes" }],
      ["/api/managers", { workspace: "yes" }],
      ["/api/managers/continue", { sessionId: ID, mode: "fork", workspace: 1 }],
      ["/api/managers", { agent: "--dangerously-skip-permissions x" }],
      ["/api/managers", { agent: "a".repeat(65) }],
      ["/api/managers", { agent: "../evil" }],
      ["/api/managers", []],
      ["/api/managers/continue", { sessionId: "nope", mode: "resume" }],
      ["/api/managers/continue", { sessionId: ID, mode: "takeover" }],
      ["/api/managers/continue", { sessionId: ID, mode: "fork", cwd: "relative" }],
      ["/api/approvals/ap1", { decision: "maybe" }],
      ["/api/approvals/ap1", { decision: "allow", extra: 1 }],
    ];
    for (const [path, body] of bad) {
      calls.length = 0;
      const r = await call(req("POST", path, body));
      expect([path, r.status]).toEqual([path, 400]);
      expect(calls).toEqual([]);
    }
  });

  test("405 for a method no route serves", async () => {
    expect((await call(req("PUT", `/api/managers/${ID}`, {}))).status).toBe(405);
    expect((await call(req("POST", `/api/managers/${ID}/explode`, {}))).status).toBe(405);
  });
});

describe("managers REST, guards", () => {
  const post = (headers: Record<string, string>) => req("POST", `/api/managers/${ID}/stop`, {}, headers);

  test("write guard: CSRF origin, missing token, read-only → 403; host untouched", async () => {
    calls.length = 0;
    expect((await call(post({ origin: "http://evil.example" }))).status).toBe(403);
    expect((await call(post({ "x-cm-token": "nope" }))).status).toBe(403);
    expect((await call(post({ "sec-fetch-site": "cross-site" }))).status).toBe(403);
    expect((await call(req("POST", "/api/approvals/ap1", { decision: "allow" }, { origin: "http://evil.example" }))).status).toBe(403);
    expect((await call(post({}), { readOnly: true, token: null, access: LOOP.access })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("Host allowlist: a foreign Host → 403", async () => {
    expect((await call(req("GET", "/api/managers", undefined, { host: "evil.example:5757" }))).status).toBe(403);
  });

  test("non-loopback without a device cookie → 401", async () => {
    const lanHost = `${LAN}:${PORT}`;
    const r = new Request(`http://${lanHost}/api/managers`, { headers: { host: lanHost } });
    expect((await call(r, LAN_SESSION, "192.168.1.30")).status).toBe(401);
    const a = new Request(`http://${lanHost}/api/approvals`, { headers: { host: lanHost } });
    expect((await call(a, LAN_SESSION, "192.168.1.30")).status).toBe(401);
  });
});
