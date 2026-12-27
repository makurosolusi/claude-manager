import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { loadConfig } from "../src/config/config.store.ts";
import { addDivision } from "../src/divisions/divisions.service.ts";
import { startJobRun } from "../src/host/job.runner.ts";
import { API_MODULES } from "../src/server/api.routes.ts";
import { jobsModule as mod, makeJobsModule } from "../src/server/jobs.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { createJob, finishRun, getJob, startRun } from "../src/jobs/job.store.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5759;
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "t".repeat(64); // test-only token
const RW: WriteSession = { readOnly: false, token: TOKEN };
const RO: WriteSession = { readOnly: true, token: null };
const db = undefined as never; // the module never touches the database
const MGR = "manager:11111111-2222-4333-8444-555555555555"; // test-only

const get = async (path: string) => (await mod.read(db, new URL(`${BASE}${path}`)))!;
const send = (method: string, path: string, body?: unknown, session = RW) =>
  mod.write(new Request(`${BASE}${path}`, { method, headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), db, path, session, PORT);
const json = async (r: Response | Promise<Response>) => (await (await r).json()) as Record<string, any>;
const body = (over: Record<string, unknown> = {}) => ({ type: "schedule", agent: "researcher", project: "/tmp/proj", brief: "summarise issues", schedule: { at: "09:00", days: [1, 2, 3, 4, 5], tz: "UTC" }, ...over });

describe("jobs API", () => {
  test("is routed and knows its write routes", () => {
    expect(API_MODULES.some((m) => m.matches("/api/jobs/j1/runs"))).toBe(true);
    expect(mod.isWrite("POST", "/api/jobs")).toBe(true);
    expect(mod.isWrite("POST", "/api/jobs/j1/resume")).toBe(true);
    expect(mod.isWrite("DELETE", "/api/jobs/j1")).toBe(true);
    expect(mod.isWrite("GET", "/api/jobs")).toBe(false);
    expect(mod.isWrite("POST", "/api/jobs/j1")).toBe(false);
  });

  test("create as the owner starts active with the default caps; the list shows it with spend 0", async () => {
    const out = await json(send("POST", "/api/jobs", body()));
    expect(out.job).toMatchObject({ id: "j1", status: "active", agent: "researcher", waitingForOk: false, spentToday: 0, caps: { maxRuns: 20, maxRuntimeMin: 30, usdPerDay: 1, failPause: 2 } });
    const list = await json(get("/api/jobs"));
    expect(list.items.map((j: { id: string }) => j.id)).toEqual(["j1"]);
  });

  test("create validates: 400 names the field, a body of another shape is 400", async () => {
    const low = await send("POST", "/api/jobs", body({ schedule: { every: 5, tz: "UTC" } }));
    expect(low.status).toBe(400);
    expect(((await low.json()) as { error: string }).error).toContain("schedule.every");
    const caps = await json(send("POST", "/api/jobs", body({ caps: { maxRuns: 9999 } })));
    expect(caps.error).toContain("caps.maxRuns");
    expect((await send("POST", "/api/jobs", body({ brief: "  " }))).status).toBe(400);
    expect((await send("POST", "/api/jobs", [])).status).toBe(400);
  });

  test("pause, resume and extend change the job; delete hides it; an unknown id is 404", async () => {
    await send("POST", "/api/jobs", body());
    expect((await json(send("POST", "/api/jobs/j1/pause", {}))).job).toMatchObject({ status: "paused", pauseReason: "owner" });
    expect((await json(send("POST", "/api/jobs/j1/resume", {}))).job.status).toBe("active");
    const before = Date.parse((await getJob("j1")).expiresAt);
    const ext = await json(send("POST", "/api/jobs/j1/extend", { days: 3 }));
    expect(Date.parse(ext.job.expiresAt) - before).toBe(3 * 86_400_000);
    expect((await send("POST", "/api/jobs/j1/extend", { days: 0 })).status).toBe(400);
    expect((await send("DELETE", "/api/jobs/j1")).status).toBe(200);
    expect((await json(get("/api/jobs"))).items).toEqual([]);
    expect((await send("POST", "/api/jobs/j9/pause", {})).status).toBe(404);
    expect((await get("/api/jobs/j9")).status).toBe(404);
  });

  test("a manager's job is active at once and not waiting for the owner", async () => {
    await createJob({ type: "schedule", agent: "researcher", project: "/tmp/proj", brief: "x", schedule: { every: 60, tz: "UTC" } }, MGR);
    expect((await json(get("/api/jobs/j1"))).job).toMatchObject({ status: "active", waitingForOk: false, createdBy: MGR });
  });

  test("a manager job that the owner pauses is not waiting for the OK", async () => {
    await createJob({ type: "schedule", agent: "researcher", project: "/tmp/proj", brief: "x", schedule: { every: 60, tz: "UTC" } }, MGR);
    const paused = (await json(send("POST", "/api/jobs/j1/pause", {}))).job;
    expect(paused).toMatchObject({ status: "paused", pauseReason: "owner", waitingForOk: false });
    expect(typeof paused.approvedAt).toBe("string");
  });

  test("runs are paged newest first and spend today sums their cost", async () => {
    await send("POST", "/api/jobs", body({ caps: { maxRuns: 10 } }));
    for (let i = 0; i < 3; i++) {
      const run = await startRun("j1", "m1");
      await finishRun(run.id, { status: "ok", summary: `run ${i + 1}`, costUsd: 0.25 }, "system");
    }
    const page1 = await json(get("/api/jobs/j1/runs?limit=2"));
    expect(page1.items.map((r: { n: number }) => r.n)).toEqual([3, 2]);
    expect(page1.next).toBe(2);
    expect(page1.left).toBe(1); // "Show more (1 left)"
    const page2 = await json(get(`/api/jobs/j1/runs?limit=2&before=${page1.next}`));
    expect(page2.items.map((r: { n: number }) => r.n)).toEqual([1]);
    expect(page2.next).toBeUndefined();
    expect(page2.left).toBe(0);
    expect((await json(get("/api/jobs/j1"))).job.spentToday).toBeCloseTo(0.75);
    expect((await get("/api/jobs/j9/runs")).status).toBe(404);
  });

  test("the list is paged and a bad query is 400", async () => {
    for (let i = 0; i < 3; i++) await send("POST", "/api/jobs", body());
    const page = await json(get("/api/jobs?limit=2"));
    expect(page.items.map((j: { id: string }) => j.id)).toEqual(["j3", "j2"]);
    expect((await json(get(`/api/jobs?limit=2&before=${page.next}`))).items.map((j: { id: string }) => j.id)).toEqual(["j1"]);
    for (const q of ["status=x", "limit=0", "limit=999", "before=abc"]) expect([q, (await get(`/api/jobs?${q}`)).status]).toEqual([q, 400]);
  });

  test("a read-only dashboard answers 403 to every write", async () => {
    expect((await send("POST", "/api/jobs", body(), RO)).status).toBe(403);
    expect((await send("DELETE", "/api/jobs/j1", undefined, RO)).status).toBe(403);
  });
});

describe("jobs API: one sentence", () => {
  const state = { claude: true, telegram: true };
  const probe = { claude: async () => state.claude, telegram: () => state.telegram, folder: () => true };
  const reply = { kind: "job", title: "Berita AI", schedule: { at: "07:00" }, deliver: "telegram", needs: ["web"], project: "shop" };
  let answer: unknown = reply;
  const ask = makeJobsModule({
    probe, folders: () => ["/tmp/work/shop"],
    run: async () => ({ code: 0, stdout: JSON.stringify({ structured_output: answer, total_cost_usd: 0.001 }), stderr: "" }),
  });
  const post = (path: string, payload: unknown, method = "POST", session = RW) =>
    ask.write(new Request(`${BASE}${path}`, { method, headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify(payload) }), db, path, session, PORT);
  const sentence = { type: "ask", brief: "setiap pagi cari berita AI", title: "Berita AI", schedule: { at: "07:00", tz: "UTC" }, needs: ["web"], project: "" };
  const create = async (over: Record<string, unknown> = {}) => (await json(post("/api/jobs", { ...sentence, ...over }))).job;
  beforeEach(() => {
    Object.assign(state, { claude: true, telegram: true });
    answer = reply;
    setPrivacy(false);
  });
  afterAll(() => setPrivacy(false));

  test("read is a write route: it answers the reading with checks and saves nothing", async () => {
    expect(ask.isWrite("POST", "/api/jobs/read")).toBe(true);
    expect((await post("/api/jobs/read", { text: "x" }, "POST", RO)).status).toBe(403);
    const out = await json(post("/api/jobs/read", { text: "setiap pagi cari berita AI untuk shop" }));
    expect(out.reading).toMatchObject({ title: "Berita AI", deliver: "telegram", project: "/tmp/work/shop" });
    expect(out.checks.map((c: { need: string }) => c.need)).toEqual(["claude", "web", "telegram", "project"]);
    expect((await json(get("/api/jobs"))).items).toEqual([]);
    expect((await post("/api/jobs/read", { text: " " })).status).toBe(400);
  });

  test("check is a write route: it answers the checks, calls no model and saves nothing", async () => {
    const want = { deliver: "telegram", needs: ["web"], project: "" };
    expect(ask.isWrite("POST", "/api/jobs/check")).toBe(true);
    expect((await post("/api/jobs/check", want, "POST", RO)).status).toBe(403);
    answer = { kind: "nonsense" }; // a model call would fail the test
    state.telegram = false;
    expect((await json(post("/api/jobs/check", want))).checks).toEqual([{ need: "claude", ok: true }, { need: "web", ok: true }, { need: "telegram", ok: false }]);
    expect((await json(get("/api/jobs"))).items).toEqual([]);
    for (const bad of [null, [], { ...want, deliver: "sms" }, { ...want, needs: "web" }, { ...want, needs: ["mail"] }, { ...want, project: 1 }]) {
      expect([bad, (await post("/api/jobs/check", bad)).status]).toEqual([bad, 400]);
    }
    const gone = makeJobsModule({ probe: { ...probe, folder: () => false } });
    const res = await gone.write(new Request(`${BASE}/api/jobs/check`, { method: "POST", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json" }, body: JSON.stringify({ deliver: "app", needs: ["project"], project: "/tmp/work/gone" }) }), db, "/api/jobs/check", RW, PORT);
    expect((await json(res!)).checks).toContainEqual({ need: "project", ok: false, name: "gone" });
  });

  test("read that can't be understood is one plain error", async () => {
    answer = { kind: "nonsense" };
    const log = spyOn(console, "error").mockImplementation(() => {});
    const res = await post("/api/jobs/read", { text: "halo" });
    log.mockRestore();
    expect(res.status).toBe(502);
    expect((await res.json() as { error: string }).error).toBe("Claude could not read this sentence. Try again.");
  });

  test("privacy mode masks the read project, and the masked name comes back to its folder", async () => {
    setPrivacy(true);
    const out = await json(post("/api/jobs/read", { text: "cek shop tiap pagi" }));
    expect(out.reading.project).toStartWith("[path ");
    await create({ project: out.reading.project, needs: ["project"] });
    expect((await getJob("j1")).project).toBe("/tmp/work/shop");
    const central = await create();
    expect(central.project).toBe("");
  });

  test("create takes title, deliver and needs; nothing missing is active, and a client draft is ignored", async () => {
    const job = await create({ deliver: "app", draft: { missing: ["claude"], saved: true } });
    expect(job).toMatchObject({ status: "active", title: "Berita AI", deliver: "app", needs: ["web"], project: "" });
    expect(job.draft).toBeUndefined();
    const patched = (await json(post("/api/jobs/j1", { title: "Kabar AI", deliver: "telegram", needs: [], draft: { missing: [], saved: false } }, "PATCH"))).job;
    expect(patched).toMatchObject({ title: "Kabar AI", deliver: "telegram", needs: [], status: "active" });
    expect(patched.draft).toBeUndefined();
  });

  test("delivery not given is Telegram when paired, else the app", async () => {
    expect((await create()).deliver).toBe("telegram");
    state.telegram = false;
    expect((await create()).deliver).toBe("app");
  });

  test("something missing saves a draft that waits, and save turns it on once it is there", async () => {
    state.telegram = false;
    const job = await create({ deliver: "telegram" });
    expect(job).toMatchObject({ status: "paused", pauseReason: "draft", draft: { missing: ["telegram"], saved: true } });
    expect((await json(post("/api/jobs/j1/save", {}))).job.draft).toEqual({ missing: ["telegram"], saved: true });
    state.telegram = true;
    const saved = (await json(post("/api/jobs/j1/save", {}))).job;
    expect(saved.status).toBe("active");
    expect(saved.draft).toBeUndefined();
    expect((await post("/api/jobs/j9/save", {})).status).toBe(404);
  });

  test("a trial is an unsaved draft that is made due once; deleted, it leaves no trace in the list", async () => {
    const out = await json(post("/api/jobs", { ...sentence, trial: true }));
    expect(out.job).toMatchObject({ status: "paused", pauseReason: "draft", draft: { missing: [], saved: false } });
    expect(out.ran).toBe(false); // no host in tests: it runs once the host is up
    expect((await getJob("j1")).runNowAt).toBeDefined();
    await post("/api/jobs/j1", {}, "DELETE");
    expect((await json(get("/api/jobs"))).items).toEqual([]);
  });

  test("a run with a kept answer carries its text, but not in privacy mode", async () => {
    await create();
    const run = await startRun("j1", "m1");
    await finishRun(run.id, { status: "ok", answer: "1. Berita" }, "system");
    expect((await json(get("/api/jobs/j1/runs"))).items[0].text).toBe("1. Berita");
    setPrivacy(true);
    const hidden = (await json(get("/api/jobs/j1/runs"))).items[0];
    expect(hidden.answer).toBe(true);
    expect(hidden.text).toBeUndefined();
  });
});

describe("jobs API: an ask job's result in privacy mode", () => {
  afterAll(() => setPrivacy(false));
  test("summary and last result are left out of the runs, the list and the job; other jobs keep theirs", async () => {
    setPrivacy(false);
    await createJob({ type: "ask", agent: "", project: "", brief: "news every morning", title: "News", deliver: "app", needs: [], schedule: { at: "09:00", tz: "UTC" } }, "owner");
    await send("POST", "/api/jobs", body());
    for (const id of ["j1", "j2"]) await finishRun((await startRun(id, "m1")).id, { status: "ok", summary: "the reply", answer: "the reply" }, "system");
    expect((await json(get("/api/jobs/j1"))).job).toMatchObject({ lastResult: "the reply", lastRun: { summary: "the reply" } });
    setPrivacy(true);
    expect(JSON.stringify(await json(get("/api/jobs/j1")))).not.toContain("the reply");
    expect(JSON.stringify(await json(get("/api/jobs/j1/runs")))).not.toContain("the reply");
    const items = (await json(get("/api/jobs"))).items as { id: string; lastResult?: string }[];
    expect(JSON.stringify(items.find((j) => j.id === "j1"))).not.toContain("the reply");
    expect(items.find((j) => j.id === "j2")!.lastResult).toBe("the reply");
  });
});

describe("the runner resolves the job's division to its manager agent", () => {
  const registry = () => {
    const started: Array<Record<string, unknown>> = [];
    return { started, reg: {
      list: () => [], start: async (a: Record<string, unknown>) => (started.push(a), { id: "s1", pid: 1 }) as never,
      send: async () => undefined, forget: async () => undefined, stopWhenQuiet: async () => true,
    } };
  };
  test("with a division the start call names its agent; without, no agent and no division key", async () => {
    const { started, reg } = registry();
    const config = addDivision(await loadConfig(), { id: "growth", template: "frontend" }).config;
    const deps = { registry: reg, log: () => undefined, loadConfig: async () => config };
    await createJob({ type: "schedule", agent: "a", project: "/tmp/proj", brief: "x", division: "growth", schedule: { every: 60, tz: "UTC" } }, "owner");
    await createJob({ type: "schedule", agent: "a", project: "/tmp/proj", brief: "x", schedule: { every: 60, tz: "UTC" } }, "owner");
    await startJobRun(deps, await getJob("j1"), undefined, new Date());
    await startJobRun(deps, await getJob("j2"), undefined, new Date());
    expect(started[0]).toMatchObject({ separate: true, unattended: true, agent: "growth-manager" });
    expect("division" in started[0]!).toBe(false);
    expect("agent" in started[1]!).toBe(false);
  });
});
