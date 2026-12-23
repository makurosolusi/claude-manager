import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { ConnectionFailover } from "../src/host/connection.failover.ts";
import { BROKE_OFF } from "../src/host/connection.goon.ts";
import { CrashResumer } from "../src/host/crash.resume.ts";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import type { ManagerRecord, TurnError } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { memPort } from "./connection.port.fixture.ts";
import { projectIn } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Integration: a real registry, the failover's turn results and the crash resumer, with a stand-in `claude` that fails
// each way the real one does (test/fixtures/fake-claude-fail.ts).

const ctx = useTempHome();
const FAKE = join(import.meta.dir, "fixtures", "fake-claude-fail.ts");
const SECRET = "sk-ant-fake-secret-0123456789abcdef"; // test-only, printed by the fake's "unknown" mode
const stops: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s();
});

function world(modes: string, retryDelayMs = 0) {
  const log = join(ctx.home, "turns.log");
  const logs: string[] = [];
  const reports: { title: string; body: string }[] = [];
  let failover: ConnectionFailover | null = null;
  const reg = new ManagerRegistry({
    claudeBin: ["bun", FAKE], approvals: new Approvals({ timeoutMin: 0, audit: () => null }), settings: { ...MANAGERS_DEFAULTS },
    env: { PATH: process.env.PATH ?? "", FAKE_FAIL: modes, FAKE_FAIL_LOG: log },
    onEvent: (e) => failover?.onEvent(e), loadSnapshot: () => null, save: () => undefined, state: { version: 1, managers: [], pins: {} },
    log: (l) => void logs.push(l), findTranscript: () => null,
  });
  const report = (title: string, body: string) => (reports.push({ title, body }), true);
  const wire = (ms: number) => new ConnectionFailover({ registry: reg, port: memPort([]), notify: () => undefined, log: (l) => void logs.push(l), retryDelayMs: ms, unattended: () => true, report });
  failover = wire(retryDelayMs);
  /** A new host run's failover over the same records. */
  const restart = (ms: number) => (failover!.dispose(), (failover = wire(ms)).boot());
  const resumer = new CrashResumer({ registry: reg, settings: MANAGERS_DEFAULTS, pushHealth: () => undefined, notify: () => undefined, log: (l) => void logs.push(l), unattended: () => true, report, timers: { set: () => 0, clear: () => undefined } });
  stops.push(() => reg.stopAll(), () => failover!.dispose(), () => resumer.dispose());
  const rec = (id: string) => reg.list().find((m) => m.id === id)!;
  const until = async <T>(get: () => T | undefined | false, what: string, ms = 8000): Promise<T> => {
    for (const end = Date.now() + ms; ; await Bun.sleep(20)) {
      const v = get();
      if (v !== undefined && v !== false) return v;
      if (Date.now() > end) throw new Error(`no ${what} within ${ms} ms; log: ${logs.join(" | ")}`);
    }
  };
  const turns = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  const start = async () => (await reg.start({ cwd: projectIn(ctx.home), prompt: "do the thing" })).id;
  /** The settled error: the turn failed and any automatic retry is over. */
  const failed = (id: string) => until(() => { const r = rec(id); return r.lastTurnOk === false && r.lastError && r.lastError.retry?.outcome !== "running" && r.lastError; }, "a failed turn");
  return { reg, rec, until, turns, start, failed, restart, logs, reports };
}

const settledFail = async (modes: string): Promise<{ e: TurnError; w: ReturnType<typeof world>; id: string }> => {
  const w = world(modes);
  const id = await w.start();
  return { e: await w.failed(id), w, id };
};

describe("a failed turn says why, what happens next, and keeps the raw error", () => {
  test("529: overloaded, sent again once; the retry goes through: 'retried, ok' stays with a good turn", async () => {
    const w = world("529,ok");
    const id = await w.start();
    const r = await w.until(() => w.rec(id).lastTurnOk === true && w.rec(id).lastError?.retry?.outcome === "ok" && w.rec(id), "the good retry");
    expect(r.lastError).toMatchObject({ class: "overloaded", next: "retried", retry: { outcome: "ok" } });
    expect(r.lastError!.message).toContain("overloaded (529 overloaded_error)");
    expect(r.lastError!.raw).toContain("API Error: 529");
    expect(w.turns()).toEqual(["turn 1 529", "turn 2 ok"]);
  });

  test("500 twice: one retry only, then 'retry failed' and the owner acts", async () => {
    const { e, w } = await settledFail("500");
    expect(e).toMatchObject({ class: "server", next: "owner", retry: { outcome: "failed" } });
    expect(e.message).toContain("automatic retry failed too");
    await Bun.sleep(200); // no third send arrives
    expect(w.turns()).toEqual(["turn 1 500", "turn 2 500"]);
  });

  test("dropped after a Bash call: never resent; one app note, then a good answer", async () => {
    const w = world("tool529,ok");
    const id = await w.start();
    await w.until(() => w.rec(id).lastTurnOk === true, "the good turn after the note");
    await Bun.sleep(200); // no second note follows
    expect(w.turns()).toEqual(["turn 1 tool529", "turn 2 ok"]);
    expect(w.rec(id).note).toBeUndefined();
    expect(w.logs.filter((l) => l.includes("check its work and go on"))).toHaveLength(1);
  });

  test("it breaks off twice: one note, then the error as the owner knows it", async () => {
    const w = world("tool529");
    const id = await w.start();
    const e = await w.until(() => w.rec(id).lastError?.next === "owner" && w.rec(id).lastError, "the second break");
    expect(e.message).toContain("check its work, then send it again");
    await Bun.sleep(200);
    expect(w.turns()).toEqual(["turn 1 tool529", "turn 2 tool529"]);
    expect(w.rec(id).note).toBeUndefined();
  });

  test("Stop in the pause: the note is dropped, not sent along later", async () => {
    const w = world("tool529,ok", 60_000);
    const id = await w.start();
    await w.until(() => w.rec(id).note?.includes(BROKE_OFF), "the waiting note");
    await w.reg.stop(id, "owner");
    expect(w.rec(id).note).toBeUndefined();
  });

  test("a host restart before the note went: the next run sends it, once", async () => {
    const w = world("tool529,ok", 60_000);
    const id = await w.start();
    await w.until(() => w.rec(id).note?.includes(BROKE_OFF), "the waiting note");
    w.restart(0);
    await w.until(() => w.rec(id).lastTurnOk === true, "the good turn after the note");
    w.restart(0);
    await Bun.sleep(200);
    expect(w.turns()).toEqual(["turn 1 tool529", "turn 2 ok"]);
  });

  test.each([
    ["400", "api", "refused the request (400 invalid_request_error)"],
    ["context", "context", "too long for the model's context window"],
    ["hook", "hook", "A hook failed: Stop hook feedback"],
  ])("%s: class %s, no retry", async (mode, cls, words) => {
    const { e, w } = await settledFail(mode);
    expect(e).toMatchObject({ class: cls, next: cls === "context" ? "ignore" : "owner", retry: null }); // a chat that is too long repairs itself (host.condense.ts)
    expect(e.message).toContain(words);
    expect(w.turns()).toHaveLength(1);
  });

  test("unknown: the raw error carries the stderr tail (redacted) and the child's state; the node gets an alert", async () => {
    const { e, w } = await settledFail("unknown");
    expect(e.class).toBe("unknown");
    expect(e.raw).toContain("last stderr line");
    expect(e.raw).toContain("claude child: still running");
    expect(e.raw).not.toContain(SECRET);
    expect(w.reports).toHaveLength(1);
    expect(w.reports[0]!.title).toContain("had a turn fail for an unknown reason");
    expect(JSON.stringify(w.logs)).not.toContain(SECRET);
  });

  test("repeated unknown failures file one node alert until a turn ends well", async () => {
    const w = world("unknown,unknown,ok,unknown");
    const id = await w.start();
    const turn = async (n: number) => {
      await w.reg.send(id, `message ${n}`, crypto.randomUUID());
      await w.until(() => w.turns().length === n && w.rec(id).status === "waiting" && w.rec(id).lastTurnOk !== undefined, `turn ${n}`);
      await Bun.sleep(100); // the turn's result is recorded
    };
    await w.failed(id);
    expect(w.reports).toHaveLength(1);
    await turn(2);
    expect(w.rec(id).lastError).toMatchObject({ class: "unknown", alerted: true });
    expect(w.reports).toHaveLength(1);
    await turn(3);
    expect(w.rec(id).lastTurnOk).toBe(true);
    await turn(4);
    expect(w.rec(id).lastError?.class).toBe("unknown");
    expect(w.reports).toHaveLength(2);
  });

  test.each([
    ["signal", "exit", "signal SIGKILL"],
    ["exit1", "exit", "exit code 1): fatal: the CLI gave up"],
    ["garbage", "stream", "2 lines the host could not read"],
  ])("%s: the dead child's turn is class %s with its exit", async (mode, cls, words) => {
    const { e } = await settledFail(mode);
    expect(e.class as string).toBe(cls);
    expect(e.message).toContain(words);
    expect(e.raw).toMatch(/claude child: exit code (1|none), signal (SIGKILL|none)/);
    if (mode === "exit1") expect(e.raw).toContain("Error: boom");
  });

  test("managers show --json (the status verb) carries lastError {class, message, at, retry}", async () => {
    const { w, id } = await settledFail("context");
    const handlers = buildHandlers({ registry: w.reg, approvals: {} as never, subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => null });
    const shown = (await handlers.status!({ managerId: id }, {} as HandlerContext)) as { manager: ManagerRecord };
    const last = shown.manager.lastError!;
    expect(Object.keys(last)).toEqual(expect.arrayContaining(["class", "message", "at", "retry", "next", "raw"]));
    expect(last).toMatchObject({ class: "context", retry: null });
    expect(Date.parse(last.at)).toBeGreaterThan(0);
  });
});
