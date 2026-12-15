import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evaluateBudget } from "../src/budget/budget.eval.ts";
import { runBudget } from "../src/commands/budget.command.ts";
import { budgetTick, hostBudgetState } from "../src/commands/dashboard.budget.tick.ts";
import { applyConfig, configEtag } from "../src/config/config.apply.ts";
import { smartDefaults } from "../src/config/config.smart.ts";
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { HostBudget } from "../src/host/host.budget.ts";
import { readForgotten } from "../src/host/host.forgotten.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import type { BudgetState, HostCall, HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { readText } from "../src/install/install.target.ts";
import { appendDecision } from "../src/policy/decisions.log.ts";
import { allowlists } from "../src/server/access.guard.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { createFeeds, type Ws } from "../src/server/managers.hub.ts";
import { nameOutside, pathOfId, privatePath, setPrivacy } from "../src/server/privacy.state.ts";
import { putSmart } from "../src/server/smart.settings.api.ts";
import { useTempHome } from "./test.home.ts";

// test-only values
const ctx = useTempHome();
const NOW = new Date(2026, 10, 25, 9, 0);
const plus = (ms: number) => new Date(NOW.getTime() + ms);
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64);
const ID = "4b0cf840-1111-4222-8333-444455556666";
let db: Database;
beforeEach(() => { db = openDb(); });
afterEach(() => { setPrivacy(false); db.close(); });

const NAME = /^\[path [0-9a-f]{8}\]$/;

function budgetHost(clock: () => Date = () => NOW) {
  const shown = new Set<string>();
  const reg = { list: () => [] as ManagerRecord[], interrupt: async () => {}, stop: async () => ({}) as ManagerRecord, quietChild: () => true, stopWhenQuiet: async () => true };
  const b = new HostBudget({ reg, log: () => {}, onEvent: () => {}, writeModState: () => {}, modBase: () => ({ routing: "auto", planGuard: true, tiers: { basic: "b", work: "w", think: "t" } }), now: clock,
    notice: (c: string) => void shown.add(c), withdraw: (c: string) => void shown.delete(c) } as never);
  return { b, shown };
}
const settings = (over: object = {}) => { const s = smartDefaults(); Object.assign(s.budget, over); return s; };
const stateOf = (usd: number, over: object = {}, at = NOW, perManager: Record<string, { today: number; week: number }> = {}) =>
  hostBudgetState(evaluateBudget({ totalToday: usd, totalWeek: usd, perManager }, settings(over), at), settings(over));

describe("M1: a budget turned off caps nothing", () => {
  const off = { enabled: false, perManager: { m1: { dailyUsd: 1 } } };
  test("no per-manager limit is sent, so a turn gets no spend cap", () => {
    const s = stateOf(5, off, NOW, { m1: { today: 5, week: 5 } });
    expect(s.perManager.m1).toEqual({ level: "ok", spentTodayUsd: 5 });
    const { b } = budgetHost();
    b.apply(s);
    expect(b.remainingUsd("m1")).toBeNull();
  });
  test("while it still applies, the limit stays", () => {
    const s = stateOf(5, { enabled: true, perManager: { m1: { dailyUsd: 10 } } }, NOW, { m1: { today: 5, week: 5 } });
    expect(s.perManager.m1!.limitTodayUsd).toBe(10);
  });
});

describe("M2, M4: a folder outside HOME has one name, made from its path", () => {
  test("the same on every call, after a toggle, and whatever came before it", () => {
    setPrivacy(true);
    const a = privatePath("/srv/a");
    expect(a).toMatch(NAME);
    expect(privatePath("/srv/a")).toBe(a);
    setPrivacy(false);
    setPrivacy(true);
    expect(privatePath("/srv/b")).not.toBe(a);
    expect(privatePath("/srv/a")).toBe(a);
    expect(pathOfId(a)).toBe("/srv/a");
  });
  test("a name nobody was given, or an old numbered one, is refused", () => {
    for (const id of ["[path]", "[path 2]", "[path 00000000]"]) expect(() => pathOfId(id)).toThrow(/folder/);
    expect(pathOfId("/srv/a")).toBe("/srv/a");
  });
  test("two folders with the same name: neither is picked", () => {
    setPrivacy(true);
    const same = () => "deadbeef";
    expect(nameOutside("/srv/x", same)).toBe("[path deadbeef]");
    expect(pathOfId("[path deadbeef]")).toBe("/srv/x");
    expect(nameOutside("/srv/y", same)).toBe("[path deadbeef]");
    expect(() => pathOfId("[path deadbeef]")).toThrow(/folder/);
    expect(nameOutside("/srv/x", same)).toBe("[path deadbeef]"); // seen again: still refused
    expect(() => pathOfId("[path deadbeef]")).toThrow(/folder/);
  });
  test("the decision log uses the same names, and filters by them", async () => {
    appendDecision({ project: "/srv/a", managerId: "m1", worker: "coder", decision: "declined", reason: "not in the brief at all", riskCheck: { reversible: true, outsideProject: false, touchesSecrets: false, risk: "low" } });
    setPrivacy(true);
    const get = async (p: string) => (await handleRequest(new Request(BASE + p), db, PORT))!;
    expect(((await (await get("/api/decisions/projects")).json()) as { projects: string[] }).projects).toEqual([privatePath("/srv/a")]);
    const q = encodeURIComponent(privatePath("/srv/a"));
    expect(((await (await get(`/api/decisions?project=${q}`)).json()) as { items: unknown[] }).items).toHaveLength(1);
  });
  for (const path of ["/api/sessions?project=", "/api/projects?project=", "/api/decisions?project="]) {
    test(`a list filtered by an unknown name is empty: ${path}`, async () => {
      const row = (id: string, cwd: string) => db.run("INSERT INTO sessions (id, project_cwd, last_ts) VALUES (?, ?, ?)", [id, cwd, new Date().toISOString()]);
      row("l1", "/srv/l1");
      appendDecision({ project: "/srv/l1", managerId: "m1", worker: "coder", decision: "declined", reason: "not in the brief at all", riskCheck: { reversible: true, outsideProject: false, touchesSecrets: false, risk: "low" } });
      for (const id of ["[path 2]", "[path 00000000]"]) {
        const res = (await handleRequest(new Request(BASE + path + encodeURIComponent(id)), db, PORT))!;
        expect([res.status, ((await res.json()) as { items: unknown[] }).items]).toEqual([200, []]);
      }
    });
  }
  for (const path of ["/api/claude/settings?project=", "/api/statusline?project="]) {
    test(`an unknown name is a 400 or 404, never another folder: ${path}`, async () => {
      const res = (await handleRequest(new Request(BASE + path + encodeURIComponent("[path 2]")), db, PORT))!;
      expect([400, 404]).toContain(res.status);
    });
  }
});

describe("write replies and questions through the host", () => {
  const calls: HostCall[] = [];
  let host: { stop(): void };
  const record = () => ({ id: ID, cwd: "/srv/demo/app", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: true, status: "waiting", transcriptPath: `${ctx.home}/t.jsonl`, createdAt: "2026-11-28T10:00:00Z", lastEventAt: null, pid: null, exit: null, restarts: [] });
  const Q = () => `Delete ${ctx.home}/app/old?`;
  const L = () => `Keep ${ctx.home}/app`;
  const approval = () => ({ id: "a1", managerId: ID, requestId: "r", tool: "AskUserQuestion", kind: "question", input: { questions: [{ question: Q(), header: "h", options: [{ label: L(), description: `in ${ctx.home}/app` }] }] }, createdAt: "", expiresAt: null, status: "pending" });
  const reply = (verb: string, r: () => unknown) => (args: unknown) => { calls.push({ verb, args } as HostCall); return r(); };
  beforeEach(() => {
    calls.length = 0;
    const rec = (v: string) => [v, reply(v, record)] as const;
    host = serveHost({ handlers: Object.fromEntries([
      ...["start", "continue", "stop", "pin", "rename", "recover", "model"].map(rec),
      ["list", reply("list", () => ({ managers: [] }))], // the start guard reads the list first
      ["approvals", reply("approvals", () => ({ items: [approval()] }))], ["approval.answer", reply("approval.answer", approval)],
      ["status", reply("status", () => ({ manager: record(), events: [], openCalls: [], approvals: [approval()] }))],
      ["brain.put", reply("brain.put", () => ({ key: "k", cwd: "/srv/demo/app", meta: { cwd: "/srv/demo/app" }, sections: {} }))],
    ]) as unknown as HostHandlers, log: () => {} });
    setPrivacy(true);
  });
  afterEach(() => host.stop());
  const session = { readOnly: false, token: TOKEN, access: allowlists({ allowedHosts: [], allowedOrigins: [] }, "127.0.0.1", PORT) };
  const send = (method: string, path: string, body: unknown) => handleRequest(new Request(BASE + path, { method, headers: { host: `127.0.0.1:${PORT}`, origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(body) }), db, PORT, undefined, session)!;
  const M = `/api/managers/${ID}`;
  const WRITES: [string, string, unknown][] = [
    ["POST", "/api/managers", { cwd: "/srv/demo/app" }], ["POST", "/api/managers/continue", { sessionId: ID, mode: "fork" }], ["POST", `${M}/stop`, {}], ["POST", `${M}/pin`, { on: true }],
    ["POST", `${M}/rename`, { name: "n" }], ["POST", `${M}/recover`, { how: "resume" }], ["POST", `${M}/model`, { model: "opus" }], ["PUT", "/api/brain/k", { sections: {}, etag: "e" }],
  ];
  for (const [method, path, body] of WRITES) {
    test(`M7: the answer of ${method} ${path.replace(ID, ":id")} carries no path`, async () => {
      const res = await send(method, path, body);
      const text = await res.text();
      expect(res.status).toBeLessThan(300);
      expect(text).not.toContain("/srv/demo");
      expect(text).not.toContain(ctx.home);
    });
  }
  test("M2: an unknown folder name starts no manager", async () => {
    for (const cwd of ["[path 2]", "[path 00000000]"]) expect((await send("POST", "/api/managers", { cwd })).status).toBe(400);
    expect((await send("POST", "/api/managers/continue", { sessionId: ID, mode: "fork", cwd: "[path 2]" })).status).toBe(400);
    expect((await send("PUT", "/api/projects/hidden", { add: ["[path 2]"] })).status).toBeGreaterThanOrEqual(400);
    expect(calls).toEqual([]);
  });
  test("M2: the name of a folder that was shown starts the manager there", async () => {
    await send("POST", "/api/managers", { cwd: privatePath("/srv/demo/app") });
    expect((calls.find((c) => c.verb === "start")!.args as { cwd: string }).cwd).toBe("/srv/demo/app");
  });
  test("M3: what an answer is matched by is not masked; the rest is", async () => {
    const sent: string[] = [];
    createFeeds().send({ readyState: 1, send: (s: string) => void sent.push(s), getBufferedAmount: () => 0 } as unknown as Ws, { type: "approval", managerId: ID, approval: approval() } as unknown as HostEvent);
    const listed = JSON.stringify(((await (await handleRequest(new Request(`${BASE}/api/approvals`), db, PORT))!.json()) as { items: unknown[] }).items[0]);
    const detail = JSON.stringify(((await (await handleRequest(new Request(BASE + M), db, PORT))!.json()) as { approvals: unknown[] }).approvals[0]);
    for (const json of [JSON.stringify((JSON.parse(sent[0]!) as { approval: unknown }).approval), listed, detail]) {
      const q = (JSON.parse(json) as { input: { questions: { question: string; options: { label: string; description: string }[] }[] } }).input.questions[0]!;
      expect([q.question, q.options[0]!.label, q.options[0]!.description]).toEqual([Q(), L(), "in ~/app"]);
    }
  });
});

describe("M5: an older budget state never replaces a newer one", () => {
  test("a push that was computed before the owner's save is ignored", () => {
    const { b } = budgetHost(() => plus(5_000));
    b.apply(stateOf(10, { enabled: true, dailyUsd: 50 }, plus(1_000)));
    b.apply(stateOf(10, { enabled: true, dailyUsd: 5 }, plus(500)));
    expect(b.current()!.limitTodayUsd).toBe(50);
    b.apply(stateOf(10, { enabled: true, dailyUsd: 5 }, plus(1_000))); // the same moment is not older
    expect(b.current()!.limitTodayUsd).toBe(5);
  });
  test("a clock that went back does not freeze updates: a state from the future gives way", () => {
    let now = plus(3_600_000);
    const { b } = budgetHost(() => now);
    b.apply(stateOf(10, { enabled: true, dailyUsd: 50 }, now));
    now = NOW;
    b.apply(stateOf(10, { enabled: true, dailyUsd: 5 }, now));
    expect(b.current()!.limitTodayUsd).toBe(5);
  });
  test("every save is stamped after its config was written, so a tick that read the old one is older", async () => {
    let t = 0;
    const clock = () => plus(++t * 1000);
    const sent: BudgetState[] = [];
    const call = async (r: HostCall) => void sent.push((r.args as { state: BudgetState }).state);
    const during: number[] = [];
    const spy = async (fn: () => Promise<unknown>) => {
      const before = t;
      await fn();
      during.push(before);
    };
    const put = async () => putSmart(new Request("http://x/", { method: "PUT", headers: { "if-match": configEtag(await readText(configPath())) } }), db, { budget: { dailyUsd: 9 } }, { now: clock, call });
    await spy(put);
    await spy(() => runBudget(["set", "--daily", "7"], { now: clock, out: () => {}, call }));
    await spy(() => runBudget(["add"], { now: clock, out: () => {}, call }));
    // The first clock read of a save (validation) is never its stamp.
    sent.forEach((s, i) => expect(Date.parse(s.at)).toBeGreaterThan(plus((during[i]! + 1) * 1000).getTime()));
    expect(sent).toHaveLength(3);
  });
  test("a tick is stamped before it reads the config", async () => {
    let read = 0;
    const sent: BudgetState[] = [];
    const before = Date.now();
    await budgetTick(db, false, undefined, { call: async (r) => void sent.push((r.args as { state: BudgetState }).state), managerIds: () => [], loadConfig: async () => { await Bun.sleep(20); read = Date.now(); return {}; } });
    expect(Date.parse(sent[0]!.at)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(sent[0]!.at)).toBeLessThan(read);
  });
  test("the hook runs under the config lock, also when nothing changed", async () => {
    const order: string[] = [];
    const slow = applyConfig((c) => c, { skipUnchanged: true, underLock: async () => { order.push("a1"); await Bun.sleep(20); order.push("a2"); } });
    const next = applyConfig((c) => (order.push("b"), c), { skipUnchanged: true });
    await Promise.all([slow, next]);
    expect(order).toEqual(["a1", "a2", "b"]);
  });
});

describe("M6: 'Nothing was paused' is never said while the budget can pause", () => {
  test("off: one guide notice over the guide; on: no guide notice, the pause speaks", () => {
    const off = budgetHost();
    off.b.apply(stateOf(25, { perManager: { m1: { dailyUsd: 5 } } }, NOW, { m1: { today: 6, week: 6 } }));
    expect([...off.shown]).toEqual(["budget-over-guide"]);
    const on = budgetHost();
    on.b.apply(stateOf(25, { enabled: true, perManager: { m1: { dailyUsd: 5 } } }, NOW, { m1: { today: 6, week: 6 } }));
    expect([...on.shown]).toEqual([]);
  });
});

test("M8: a broken forgotten.json is reported once, not on every poll", () => {
  const dir = join(ctx.app, "host");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "forgotten.json"), "{nope");
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  for (let i = 0; i < 5; i++) expect(readForgotten()).toEqual({});
  expect(warn).toHaveBeenCalledTimes(1);
  warn.mockRestore();
});
