import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config/config.store.ts";
import { addDivision } from "../src/divisions/divisions.service.ts";
import { startJobRun } from "../src/host/job.runner.ts";
import { API_MODULES } from "../src/server/api.routes.ts";
import { jobsModule as mod } from "../src/server/jobs.api.ts";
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

  test("a manager's job is flagged as waiting for the owner until it is resumed", async () => {
    await createJob({ type: "schedule", agent: "researcher", project: "/tmp/proj", brief: "x", schedule: { every: 60, tz: "UTC" } }, MGR);
    expect((await json(get("/api/jobs/j1"))).job).toMatchObject({ status: "paused", waitingForOk: true });
    expect((await json(send("POST", "/api/jobs/j1/resume", {}))).job).toMatchObject({ status: "active", waitingForOk: false });
  });

  test("an approved manager job that the owner pauses again is not waiting for the OK", async () => {
    await createJob({ type: "schedule", agent: "researcher", project: "/tmp/proj", brief: "x", schedule: { every: 60, tz: "UTC" } }, MGR);
    await send("POST", "/api/jobs/j1/resume", {});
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
    const page2 = await json(get(`/api/jobs/j1/runs?limit=2&before=${page1.next}`));
    expect(page2.items.map((r: { n: number }) => r.n)).toEqual([1]);
    expect(page2.next).toBeUndefined();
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
