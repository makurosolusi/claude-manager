import { describe, expect, spyOn, test } from "bun:test";
import { type Health, type HealthAnswer, readHealth } from "../src/update/update.health.ts";
import { ANSWER_WAIT_MS, awakeTimer, ensureRunning, type WaitDeps, waitHealthy } from "../src/update/update.wait.ts";

const FROM = "3.35.0"; // test-only
const TO = "3.36.0"; // test-only
const MIN = 60_000;
const health = (version: string): Health => ({ ok: true, version, checks: [{ id: "engine", ok: true }, { id: "data", ok: true }, { id: "page", ok: true }] });

/** A clock moved by `sleep`; `asleep` = the computer sleeps that long during the poll with that number. */
function clock(asleep: Record<number, number> = {}) {
  let t = 0;
  let polls = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms + (asleep[++polls] ?? 0)), polls: () => polls };
}

const deps = (c: ReturnType<typeof clock>, over: Partial<WaitDeps> = {}): WaitDeps => ({
  answers: async () => true, health: async () => health(TO), restartService: async () => {}, stopped: async () => false, resetFailed: async () => {}, now: c.now, sleep: c.sleep, ...over,
});

describe("waitHealthy", () => {
  test("a dashboard that hangs or answers 500 at the health is never healthy, and the reason says so", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("no", { status: 500 }) });
    try {
      const why = await waitHealthy(deps(clock(), { health: () => readHealth(`http://127.0.0.1:${server.port}`) }), TO, health(FROM));
      expect(why).toEqual({ why: `${TO} started, but it did not say whether it works` });
    } finally {
      await server.stop(true);
    }
    expect(await waitHealthy(deps(clock(), { health: async () => null }), TO, null)).toMatchObject({ why: expect.stringContaining("did not say") });
  });

  test("one lost answer is asked again", async () => {
    const answers: HealthAnswer[] = [null, null, health(TO)];
    expect(await waitHealthy(deps(clock(), { health: async () => answers.shift()! }), TO, health(FROM))).toBeNull();
  });

  test("going back, a version without the route is accepted because it answers", async () => {
    const noRoute = () => deps(clock(), { health: async () => "no-route" });
    expect(await waitHealthy(noRoute(), FROM, health(TO), true)).toBeNull();
    expect(await waitHealthy(noRoute(), FROM, health(TO))).toMatchObject({ why: expect.stringContaining("did not say") });
  });

  test("40 min asleep do not use up the wait; a dashboard that never comes still ends it", async () => {
    const c = clock({ 3: 40 * MIN });
    expect(await waitHealthy(deps(c, { answers: async () => c.polls() >= 30 }), TO, health(FROM))).toBeNull();
    const never = clock({ 3: 40 * MIN, 9: 8 * 60 * MIN });
    expect(await waitHealthy(deps(never, { answers: async () => false }), TO, null)).toEqual({ why: `${TO} did not answer within 60 s` });
    expect(never.polls()).toBe(ANSWER_WAIT_MS / 1000);
  });
});

test("awakeTimer: slow polls count in full, a sleep or a clock set back as one poll", () => {
  let t = 0;
  const waited = awakeTimer(() => t, 1000);
  t += 8_000;
  expect(waited()).toBe(8_000);
  t += 40 * MIN;
  expect(waited()).toBe(9_000);
  t -= 60 * MIN;
  expect(waited()).toBe(10_000);
});

describe("ensureRunning", () => {
  test("nothing to do when it answers by itself, even late", async () => {
    let started = 0;
    const c = clock();
    await ensureRunning(deps(c, { answers: async (v) => v === FROM && c.polls() >= 20, restartService: async () => void started++ }), FROM);
    expect(started).toBe(0);
  });

  test("stopped on purpose: returns at once, without the wait or a restart", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    let started = 0;
    const c = clock();
    await ensureRunning(deps(c, { answers: async () => false, stopped: async () => true, restartService: async () => void started++ }), FROM);
    expect([started, c.polls()]).toEqual([0, 0]);
    log.mockRestore();
  });

  test("restarts the service once when nothing answers, and never throws", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    let started = 0;
    await ensureRunning(deps(clock(), { answers: async () => false, restartService: async () => { started++; throw new Error("no bus"); } }), FROM);
    expect(started).toBe(1);
    expect(log.mock.calls.at(-1)![0]).toContain("no bus");
    log.mockRestore();
  });
});
