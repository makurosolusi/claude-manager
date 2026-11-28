import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { configEtag } from "../src/config/config.apply.ts";
import { configPath, loadConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { HostCallError, HostDownError } from "../src/host/host.client.ts";
import { saveState } from "../src/host/host.state.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { readText } from "../src/install/install.target.ts";
import { API_MODULES } from "../src/server/api.routes.ts";
import { hostTriageStats, makeSmartModule, type TriageStats } from "../src/server/smart.api.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5759;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const NOW = new Date(2026, 10, 28, 12, 0, 0); // test-only: local noon
const TODAY = "2026-11-28";
const MID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const ELIGIBLE: TriageStats = { decisions: 60, agreement: 0.97, available: true };
let db: Database;
let n = 0;
beforeEach(() => {
  db = openDb();
});
afterEach(() => db.close());

function spend(session: string, usd: number, hoursAgo = 1) {
  const ts = new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString();
  db.run(
    `INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
     VALUES (?, ?, NULL, ?, 'claude-opus-5-5', 1, 0, 0, 0, 1, 0, 0, ?, 'v', 0)`,
    [`m${n++}`, session, ts, usd],
  );
}
const seedManagers = (...ids: string[]) => saveState({ version: 1, managers: ids.map((id) => ({ id })) as never, pins: {} }); // test-only records
const seedConfig = (smart?: unknown) => Bun.write(configPath(), JSON.stringify(smart === undefined ? {} : { smart }));
const etag = async () => configEtag(await readText(configPath()));
const savedSmart = async () => (await loadConfig()).smart as Record<string, any>;

function fakeHost(reply: () => unknown = () => ({ accepted: true }), stats: TriageStats = { decisions: 0, agreement: 0, available: false }) {
  const sent: HostCall[] = [];
  const mod = makeSmartModule({
    call: async (req) => {
      sent.push(req);
      const out = reply();
      if (out instanceof Error) throw out;
      return out;
    },
    stats: async () => stats,
    now: () => NOW,
  });
  return { sent, mod };
}
type Mod = ReturnType<typeof fakeHost>["mod"];

const send = (mod: Mod, method: string, path: string, body: unknown, over: { headers?: Record<string, string>; session?: WriteSession } = {}) =>
  mod.write(
    new Request(`${BASE}${path}`, {
      method,
      headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", ...over.headers },
      body: JSON.stringify(body),
    }),
    db, path, over.session ?? RW, PORT,
  );
const put = async (mod: Mod, body: unknown, over: { headers?: Record<string, string>; session?: WriteSession } = {}) =>
  send(mod, "PUT", "/api/smart", body, { ...over, headers: { "if-match": await etag(), ...over.headers } });
const getBudget = async (mod: Mod) => (await mod.read(db, new URL(`${BASE}/api/budget`)))!;

describe("GET /api/budget", () => {
  test("computes the state from seeded requests with the override and per-manager limit", async () => {
    await seedConfig({ budget: { dailyUsd: 10, perManager: { [MID]: { dailyUsd: 2 } } }, budgetOverride: { date: TODAY, extraUsd: 5 } });
    seedManagers("other");
    spend(MID, 8);
    spend("other", 6);
    spend("owner", 500); // not a manager session: never counted
    spend("old", 100, 30); // yesterday: outside today's window
    const body = await (await getBudget(fakeHost().mod)).json();
    expect(body.state).toMatchObject({ level: "paused", spentTodayUsd: 14, limitTodayUsd: 15 });
    expect(body.state.perManager[MID]).toMatchObject({ level: "paused", spentTodayUsd: 8, limitTodayUsd: 7 });
    expect(body.settings.dailyUsd).toBe(10);
    expect(body.override).toEqual({ date: TODAY, extraUsd: 5 });
    expect(body.etag).toBe(await etag());
  });

  test("works with no config, no spend and a host that is down (never calls it)", async () => {
    const { mod, sent } = fakeHost(() => new HostDownError("down"));
    const body = await (await getBudget(mod)).json();
    expect(body.state).toMatchObject({ level: "ok", spentTodayUsd: 0, limitTodayUsd: 20 });
    expect(sent).toEqual([]);
  });

  test("an override dated another day reads as none", async () => {
    await seedConfig({ budgetOverride: { date: "2026-11-27", extraUsd: 5 } });
    const body = await (await getBudget(fakeHost().mod)).json();
    expect([body.override, body.state.limitTodayUsd]).toEqual([{ date: "", extraUsd: 0 }, 20]);
  });
});

describe("PUT /api/smart", () => {
  test("valid input merges into config.smart and returns the fresh view with a new etag", async () => {
    await seedConfig({ budget: { dailyUsd: 10 }, triage: { dailyCap: 50 } });
    const before = await etag();
    const res = await put(fakeHost().mod, { routing: "saver", planGuard: false, budget: { weeklyUsd: 60, perManager: { [MID]: { dailyUsd: 3 } } }, triage: { mode: "off" } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.smart).toMatchObject({ routing: "saver", planGuard: false, triage: { mode: "off", dailyCap: 50 } });
    expect(body.etag).not.toBe(before);
    expect((await savedSmart()).budget).toEqual({ dailyUsd: 10, weeklyUsd: 60, perManager: { [MID]: { dailyUsd: 3 } } });
  });

  test("weeklyUsd null clears the weekly limit", async () => {
    await seedConfig({ budget: { weeklyUsd: 60 } });
    expect((await put(fakeHost().mod, { budget: { weeklyUsd: null } })).status).toBe(200);
    expect((await savedSmart()).budget.weeklyUsd).toBeUndefined();
  });

  test("400 for unknown keys at every level, wrong types and a non-object body; nothing is written", async () => {
    await seedConfig({});
    const before = await etag();
    const { mod } = fakeHost();
    for (const body of [{ nope: 1 }, { budget: { nope: 1 } }, { triage: { nope: 1 } }, { budget: 5 }, { routing: "turbo" }, { planGuard: "yes" }, { budget: { dailyUsd: "ten" } }, { triage: { dailyCap: 1.5 } }, []]) {
      expect([JSON.stringify(body), (await put(mod, body)).status]).toEqual([JSON.stringify(body), 400]);
    }
    expect(await etag()).toBe(before);
  });

  test("out-of-range numbers are clamped and reported as warnings", async () => {
    await seedConfig({});
    const res = await put(fakeHost().mod, { budget: { dailyUsd: 999_999 }, triage: { dailyCap: 99_999 } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.settings.dailyUsd).toBe(10_000);
    expect(body.warnings).toHaveLength(2);
  });

  test("If-Match: missing is 428, stale is 412", async () => {
    await seedConfig({});
    const { mod } = fakeHost();
    expect((await send(mod, "PUT", "/api/smart", { routing: "off" })).status).toBe(428);
    const stale = await send(mod, "PUT", "/api/smart", { routing: "off" }, { headers: { "if-match": "deadbeef" } });
    expect(stale.status).toBe(412);
    expect((await savedSmart()).routing).toBeUndefined();
  });

  test("triage auto: refused without confirm, refused without stats or eligibility, accepted only with both", async () => {
    await seedConfig({});
    const body = { triage: { mode: "auto" } };
    expect((await put(fakeHost(undefined, ELIGIBLE).mod, body)).status).toBe(400);
    expect((await put(fakeHost().mod, { ...body, confirm: true })).status).toBe(409); // stats unavailable
    expect((await put(fakeHost(undefined, { decisions: 49, agreement: 0.99, available: true }).mod, { ...body, confirm: true })).status).toBe(409);
    expect((await put(fakeHost(undefined, { decisions: 60, agreement: 0.9, available: true }).mod, { ...body, confirm: true })).status).toBe(409);
    expect((await savedSmart()).triage).toBeUndefined();
    expect((await put(fakeHost(undefined, ELIGIBLE).mod, { ...body, confirm: true })).status).toBe(200);
    expect((await savedSmart()).triage.mode).toBe("auto");
  });

  test("write guard: read-only and a missing token are 403", async () => {
    await seedConfig({});
    expect((await put(fakeHost().mod, { routing: "off" }, { session: RO })).status).toBe(403);
    expect((await put(fakeHost().mod, { routing: "off" }, { headers: { "x-cm-token": "" } })).status).toBe(403);
  });
});

describe("POST /api/budget/override", () => {
  test("stacks +$5 on the same day and pushes the fresh state to the host", async () => {
    await seedConfig({ budget: { dailyUsd: 10 } });
    seedManagers("s1");
    spend("s1", 9);
    const { mod, sent } = fakeHost();
    const first = await (await send(mod, "POST", "/api/budget/override", { confirm: true })).json();
    expect(first).toMatchObject({ override: { date: TODAY, extraUsd: 5 }, pushed: true, state: { limitTodayUsd: 15, level: "ok" } });
    const second = await (await send(mod, "POST", "/api/budget/override", { confirm: true })).json();
    expect(second.override.extraUsd).toBe(10);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ verb: "budget.state", args: { state: { limitTodayUsd: 20 } } });
    expect((await savedSmart()).budget.dailyUsd).toBe(10); // the override never rewrites the limit
  });

  test("pushes the same state the tick would: full perManager; a weekly pause survives the +$5 (it only raises the daily limit)", async () => {
    await seedConfig({ budget: { dailyUsd: 10, weeklyUsd: 20 } });
    seedManagers("s1");
    spend("s1", 21, 30); // yesterday: over the weekly limit, nothing today
    const { mod, sent } = fakeHost();
    const body = await (await send(mod, "POST", "/api/budget/override", { confirm: true })).json();
    const pushed = (sent[0]!.args as { state: any }).state;
    expect(pushed).toMatchObject({ level: "paused", limitTodayUsd: 15, perManager: { s1: { level: "paused", spentTodayUsd: 0 } } });
    expect(body.state.level).toBe("paused");
  });

  test("budget off: the pushed state carries limitTodayUsd 0 (no limit) and still every manager", async () => {
    await seedConfig({ budget: { enabled: false, dailyUsd: 10 } });
    seedManagers("s1");
    const { mod, sent } = fakeHost();
    await send(mod, "POST", "/api/budget/override", { confirm: true });
    expect((sent[0]!.args as { state: any }).state).toMatchObject({ level: "ok", limitTodayUsd: 0, perManager: { s1: { level: "ok" } } });
  });

  test("an override from another day starts over; the host being down still saves it (pushed: false)", async () => {
    await seedConfig({ budgetOverride: { date: "2026-11-27", extraUsd: 15 } });
    const res = await send(fakeHost(() => new HostDownError("down")).mod, "POST", "/api/budget/override", { confirm: true });
    expect([res.status, (await res.json()).pushed]).toEqual([200, false]);
    expect((await savedSmart()).budgetOverride).toEqual({ date: TODAY, extraUsd: 5 });
  });

  test("400 without confirm: true; 403 read-only; nothing written or pushed", async () => {
    await seedConfig({});
    const { mod, sent } = fakeHost();
    for (const body of [{}, { confirm: "yes" }, []]) expect((await send(mod, "POST", "/api/budget/override", body)).status).toBe(400);
    expect((await send(mod, "POST", "/api/budget/override", { confirm: true }, { session: RO })).status).toBe(403);
    expect(sent).toEqual([]);
    expect((await savedSmart()).budgetOverride).toBeUndefined();
  });
});

describe("GET /api/triage/stats", () => {
  test("proxies the stats provider; the default reports unavailable", async () => {
    const res = await fakeHost(undefined, ELIGIBLE).mod.read(db, new URL(`${BASE}/api/triage/stats`));
    expect(await res!.json()).toEqual(ELIGIBLE);
    expect(await (await fakeHost().mod.read(db, new URL(`${BASE}/api/triage/stats`)))!.json()).toEqual({ decisions: 0, agreement: 0, available: false });
  });

  test("hostTriageStats: the host verb's numbers are available; a down host or a verb error is unavailable; others throw", async () => {
    const asked: HostCall[] = [];
    const today = { calls: 7, spentUsd: 0.03 };
    const ok = await hostTriageStats(async (req) => (asked.push(req), { decisions: 60, agreement: 0.97, since: "x", today }));
    expect([asked, ok]).toEqual([[{ verb: "triage.stats", args: {} }], { decisions: 60, agreement: 0.97, available: true, today }]);
    const off = { decisions: 0, agreement: 0, available: false };
    expect(await hostTriageStats(async () => Promise.reject(new HostDownError("down")))).toEqual(off);
    expect(await hostTriageStats(async () => Promise.reject(new HostCallError("unknown verb", 501)))).toEqual(off);
    await expect(hostTriageStats(async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  });
});

describe("POST /api/managers/:id/model", () => {
  const PATH = `/api/managers/${MID}/model`;
  const RECORD = { id: MID, model: "haiku" }; // test-only partial record

  test("200 with the host record; a string or null goes to the model verb as loopback", async () => {
    const { mod, sent } = fakeHost(() => RECORD);
    const res = await send(mod, "POST", PATH, { model: " haiku " });
    expect([res.status, await res.json()]).toEqual([200, RECORD]);
    await send(mod, "POST", PATH, { model: null });
    expect(sent.map((s) => s.args)).toEqual([
      { managerId: MID, model: "haiku", by: "loopback" },
      { managerId: MID, model: null, by: "loopback" },
    ]);
  });

  test("400 for a bad body or id (host never called); host 400/404 pass through; host down is 503", async () => {
    const { mod, sent } = fakeHost();
    for (const body of [{}, { model: 3 }, { model: "  " }, []]) expect((await send(mod, "POST", PATH, body)).status).toBe(400);
    expect((await send(mod, "POST", "/api/managers/not-a-uuid/model", { model: "haiku" })).status).toBe(400);
    expect(sent).toEqual([]);
    expect((await send(fakeHost(() => new HostCallError("bad model", 400)).mod, "POST", PATH, { model: "x" })).status).toBe(400);
    expect((await send(fakeHost(() => new HostCallError("no such manager", 404)).mod, "POST", PATH, { model: "haiku" })).status).toBe(404);
    const down = await send(fakeHost(() => new HostDownError("not running")).mod, "POST", PATH, { model: "haiku" });
    expect([down.status, (await down.json()).action]).toEqual([503, "start-host"]);
  });

  test("403 read-only", async () => {
    const { mod, sent } = fakeHost();
    expect((await send(mod, "POST", PATH, { model: "haiku" }, { session: RO })).status).toBe(403);
    expect(sent).toEqual([]);
  });
});

describe("routing", () => {
  test("write routes are claimed here, and the smart module sits before the managers module", () => {
    const { mod } = fakeHost();
    expect(mod.isWrite("PUT", "/api/smart")).toBe(true);
    expect(mod.isWrite("POST", "/api/budget/override")).toBe(true);
    expect(mod.isWrite("POST", `/api/managers/${MID}/model`)).toBe(true);
    expect(mod.isWrite("GET", "/api/smart")).toBe(false);
    expect(mod.isWrite("POST", "/api/budget")).toBe(false);
    expect(mod.matches(`/api/managers/${MID}`)).toBe(false);
    const owner = (p: string, method: string) => API_MODULES.findIndex((m) => m.matches(p) && m.isWrite(method, p));
    const models = owner(`/api/managers/${MID}/model`, "POST");
    expect(models).toBeGreaterThanOrEqual(0);
    expect(models).toBeLessThan(API_MODULES.findIndex((m) => m.matches(`/api/managers/${MID}`)));
    for (const [p, method] of [["/api/smart", "PUT"], ["/api/budget/override", "POST"]] as const) expect(owner(p, method)).toBeGreaterThanOrEqual(0);
  });
});
