import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { chatDay } from "../src/control/chat.title.fallback.ts";
import { addDivision, setProjectDefault } from "../src/divisions/divisions.service.ts";
import { writeOwned } from "../src/host/host.owned.ts";
import { STALE_AFTER_MS, STALL_AFTER_MS, writeBeat } from "../src/policy/heartbeat.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { CLEARED, HANDLERS, HOST, ID, NO_CLAUDE, OTHER, TOKEN, UUID, call, calls, h, lastCall, rec, record, req, useManagersApi } from "./managers.api.fixture.ts";
import { CENTRAL_HINT } from "../src/host/central.rules.ts";
import { markActor } from "../src/server/access.guard.ts";
import { resetAgentsCache } from "../src/server/managers.service.ts";
import { resetSessionCache } from "../src/server/managers.id.api.ts";import { useTempHome } from "./test.home.ts";

const home = useTempHome();
useManagersApi();

describe("managers REST, happy path", () => {
  test("GET /api/managers: host list, outside sessions, cap", async () => {
    await saveConfig({ ...(await loadConfig()), hostMaxManagers: 4 }); // pinned: the unset default follows the machine's cores and RAM
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const r = await call(req("GET", "/api/managers"));
    warn.mockRestore();
    expect(r.status).toBe(200);
    // the list titles every chat (chat.title.ts): no session facts yet, so "<project> · <day>"
    expect(r.body).toEqual({ managers: [record({ cwd: "/tmp/p" })].map((m) => ({ ...m, title: `p · ${chatDay(m.createdAt)}`, titleRank: 4, cwdMissing: true, stalledWorkers: 0, workers: 0 })), others: [], max: 4, hostHealth: [], hostStartedAt: expect.any(String) });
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
    expect(lastCall()).toEqual({ verb: "start", args: { cwd: join(import.meta.dir, ".."), agent: "manager", prompt: "hi", owner: true } });
    await call(req("POST", "/api/managers", { cwd: "/tmp/x", separate: true }));
    expect(lastCall().args).toEqual({ cwd: "/tmp/x", separate: true, owner: true });
  });

  test("workspace: true passes to start and continue", async () => {
    await call(req("POST", "/api/managers", { cwd: "/tmp/x", separate: true, workspace: true }));
    expect(lastCall().args).toEqual({ cwd: "/tmp/x", separate: true, workspace: true, owner: true });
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
    expect(lastCall().args).toEqual({ cwd: "/tmp/app", division: "frontend", owner: true });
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
    expect(lastCall()).toEqual({ verb: "send", args: { managerId: ID, text: "hello", uuid: UUID, by: "loopback", owner: true } });
    expect((await call(req("POST", `${base}/messages`, { text: "hello", uuid: UUID, dictated: true }))).status).toBe(202);
    expect(lastCall().args).toMatchObject({ owner: true, dictated: true });
    expect((await call(req("POST", `${base}/messages`, { text: "hello", uuid: UUID, dictated: "yes" }))).status).toBe(400);
    expect((await call(req("POST", `${base}/messages`, { text: "hello", uuid: UUID, dictated: true, aloud: true }))).status).toBe(202);
    expect(lastCall().args).toMatchObject({ owner: true, dictated: true, aloud: true });
    const bad = await call(req("POST", `${base}/messages`, { text: "hello", uuid: UUID, aloud: "yes" }));
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain("aloud: expected true or false");
    const agent = req("POST", `${base}/messages`, { text: "hello", uuid: UUID, dictated: true, aloud: true });
    markActor(agent, "manager:x", { agent: true, id: "x", by: "manager:x" });
    await call(agent);
    expect(lastCall().args).toMatchObject({ owner: false });
    expect(lastCall().args).not.toHaveProperty("aloud");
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
    h.cleared = CLEARED;
    resetSessionCache();
    try {
      const r = await call(req("GET", `/api/managers/${ID}/transcript`));
      expect((r.body.items as { text: string }[]).map((i) => i.text)).toEqual(["new"]);
    } finally {
      h.cleared = undefined;
      resetSessionCache();
    }
  });

  test("GET /:id/transcript pages the transcript without the host; 404 when there is none", async () => {
    h.host?.stop();
    h.host = null;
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

describe("cross-project guard while a Central exists (T-854)", () => {
  // ID and UUID share project k; OTHER is project o; CLEARED is Central.
  const team = (central = true) => [record(), record({ id: UUID }), record({ id: OTHER, cwd: "/tmp/o", projectKey: "o", brainKey: "o" }), ...(central ? [record({ id: CLEARED, cwd: "/tmp/central", projectKey: "c", brainKey: "c", central: true })] : [])];
  /** A request from manager `id`, as the in-process app tools send it. */
  const agentReq = (id: string | null, path: string, body?: unknown, method = "POST") => {
    const r = new Request(`http://${HOST}${path}`, { method, headers: { host: HOST, origin: `http://${HOST}`, "x-cm-token": TOKEN, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    markActor(r, `manager:${id ?? "unknown"}`, { agent: true, id, by: `manager:${id ?? "unknown"}` });
    return r;
  };
  const withList = async <T>(list: ManagerRecord[], fn: () => Promise<T>) => {
    const listed = HANDLERS.list;
    HANDLERS.list = rec("list", { managers: list });
    try { return await fn(); } finally { HANDLERS.list = listed; }
  };

  test("an agent acting on another project's manager gets 403 with the hint; its own project is fine", async () => {
    await withList(team(), async () => {
      const refused = await call(agentReq(ID, `/api/managers/${OTHER}/interrupt`, {}));
      expect(refused).toEqual({ status: 403, body: { error: CENTRAL_HINT } });
      expect(calls.some((c) => c.verb === "interrupt")).toBe(false);
      expect((await call(agentReq(ID, `/api/managers/${UUID}/interrupt`, {}))).status).toBe(202);
      expect((await call(agentReq(CLEARED, `/api/managers/${OTHER}/interrupt`, {}))).status).toBe(202); // Central itself
    });
  });

  test("on Central a project manager may only send a message: forget, stop, interrupt and unpin are refused", async () => {
    await withList(team(), async () => {
      const forbidden = { status: 403, body: { error: CENTRAL_HINT } };
      expect(await call(agentReq(ID, `/api/managers/${CLEARED}`, undefined, "DELETE"))).toEqual(forbidden);
      for (const sub of ["stop", "interrupt"]) expect(await call(agentReq(ID, `/api/managers/${CLEARED}/${sub}`, {}))).toEqual(forbidden);
      expect(await call(agentReq(ID, `/api/managers/${CLEARED}/pin`, { pinned: false }))).toEqual(forbidden);
      expect(calls.some((c) => ["forget", "stop", "interrupt", "pin"].includes(c.verb))).toBe(false);
      expect((await call(agentReq(ID, `/api/managers/${CLEARED}/messages`, { text: "done: checkout fixed", uuid: UUID }))).status).toBe(202);
    });
  });

  test("an agent with no id or an unknown id is refused while a Central exists (fail-closed); the owner is not", async () => {
    await withList(team(), async () => {
      expect((await call(agentReq(null, `/api/managers/${ID}/interrupt`, {}))).status).toBe(403);
      expect((await call(agentReq("e0e0e0e0-0000-4000-8000-000000000000", `/api/managers/${ID}/interrupt`, {}))).status).toBe(403);
      expect((await call(req("POST", `/api/managers/${CLEARED}/stop`, {}))).status).toBe(200);
    });
  });

  test("continue without cwd of a session the host doesn't know: judged by its transcript's folder, refused when there is none", async () => {
    const unknown = "f1f1f1f1-0000-4000-8000-000000000000"; // test-only
    await withList(team(), async () => {
      expect(await call(agentReq(ID, "/api/managers/continue", { sessionId: unknown, mode: "fork" }))).toEqual({ status: 403, body: { error: CENTRAL_HINT } });
      const dir = join(home.claude, "projects", "-tmp-o");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${unknown}.jsonl`), `${JSON.stringify({ type: "user", cwd: "/tmp/o" })}\n`);
      expect(await call(agentReq(ID, "/api/managers/continue", { sessionId: unknown, mode: "fork" }))).toEqual({ status: 403, body: { error: CENTRAL_HINT } });
      writeFileSync(join(dir, `${unknown}.jsonl`), `${JSON.stringify({ type: "user", cwd: "/tmp/p/sub" })}\n`);
      expect((await call(agentReq(ID, "/api/managers/continue", { sessionId: unknown, mode: "fork" }))).status).toBe(201);
      expect(lastCall()).toEqual({ verb: "continue", args: { sessionId: unknown, mode: "fork", cwd: "/tmp/p/sub" } }); // the folder judged is the one used
    });
  });

  test("an agent starting a manager in another project's folder gets 403; inside its own folder it starts", async () => {
    await withList(team(), async () => {
      expect(await call(agentReq(ID, "/api/managers", { cwd: "/tmp/o", separate: true }))).toEqual({ status: 403, body: { error: CENTRAL_HINT } });
      expect(await call(agentReq(ID, "/api/managers", { cwd: "/tmp/elsewhere", separate: true }))).toEqual({ status: 403, body: { error: CENTRAL_HINT } });
      expect(calls.some((c) => c.verb === "start")).toBe(false);
      expect((await call(agentReq(ID, "/api/managers", { cwd: "/tmp/p/sub", separate: true }))).status).toBe(201);
    });
  });

  test("continue: another project's folder or session is refused; its own project's continues", async () => {
    await withList(team(), async () => {
      expect(await call(agentReq(ID, "/api/managers/continue", { sessionId: UUID, mode: "fork", cwd: "/tmp/o" }))).toEqual({ status: 403, body: { error: CENTRAL_HINT } });
      expect(await call(agentReq(ID, "/api/managers/continue", { sessionId: OTHER, mode: "fork" }))).toEqual({ status: 403, body: { error: CENTRAL_HINT } });
      expect(calls.some((c) => c.verb === "continue")).toBe(false);
      expect((await call(agentReq(ID, "/api/managers/continue", { sessionId: UUID, mode: "fork" }))).status).toBe(201);
    });
  });

  test("the owner is never refused, and nobody is while no Central exists", async () => {
    await withList(team(), async () => {
      expect((await call(req("POST", `/api/managers/${OTHER}/interrupt`, {}))).status).toBe(202);
    });
    await withList(team(false), async () => {
      expect((await call(agentReq(ID, `/api/managers/${OTHER}/interrupt`, {}))).status).toBe(202);
    });
  });
});

