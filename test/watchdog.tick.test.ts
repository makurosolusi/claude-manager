import { describe, expect, test } from "bun:test";
import { existsSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BEAT_SWEEP_MS, beatDir, beatSessions, STALE_AFTER_MS, writeBeat, type Beat } from "../src/policy/heartbeat.ts";
import { RegistryWorkers } from "../src/host/manager.workers.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import { waitGraph } from "../src/supervise/wait.graph.ts";
import { assistantCites, hostWatchDeps, watchdogTicker, watchOf, type TickDeps, type WatchManager } from "../src/supervise/watchdog.tick.ts";
import { append, bashLines, MID, MIN, recorder, T0, view } from "./watchdog.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const beat = (o: Partial<Beat>): Beat => ({ v: 1, ts: T0, ev: "tool", type: "coder", ...o });

/** A tick over one manager with `views`, on a fake clock read from `clock.now`. */
function ticker(views: () => WorkerView[], o: Partial<TickDeps> & { mgr?: Partial<WatchManager> } = {}) {
  const { r, deps } = recorder();
  const clock = { now: T0 };
  const tick = watchdogTicker({
    ...deps, managers: () => [{ id: MID, working: false, transcript: null, ...o.mgr }], workers: () => views(), brief: () => null, now: () => clock.now, ...o,
  });
  return { r, clock, tick };
}

describe("hang (the former stall tick)", () => {
  test("a stalled beat alerts once per episode; a new silence alerts again", async () => {
    writeBeat(MID, "ag1aaaaaaa", beat({ ts: T0 - 10 * MIN, tool: "Bash" }));
    writeBeat(MID, "ag2bbbbbbb", beat({ ts: T0 - MIN }));
    const { r, clock, tick } = ticker(() => [view(), view({ taskId: "task-2", agentId: "ag2bbbbbbb" })]);
    await tick();
    await tick();
    expect(r.alerts).toHaveLength(1);
    expect(r.alerts[0]).toMatchObject({ agentId: "ag1aaaaaaa" });
    expect(r.alerts[0]!.text).toStartWith("[watch r-ag1aaaaa coder 0m/45m · hang");
    writeBeat(MID, "ag1aaaaaaa", beat({ ts: T0 + MIN }));
    clock.now = T0 + 2 * MIN;
    await tick(); // working again: the episode closes
    clock.now = T0 + 10 * MIN;
    writeBeat(MID, "ag2bbbbbbb", beat({ ts: clock.now }));
    await tick();
    expect(r.alerts.map((a) => a.agentId)).toEqual(["ag1aaaaaaa", "ag1aaaaaaa"]);
  });

  test("a worker waiting for an answer is left alone, and the wait does not count as silence afterwards", async () => {
    writeBeat(MID, "ag1aaaaaaa", beat({ ts: T0 - 10 * MIN, tool: "Bash" }));
    const asking = new Set(["ag1aaaaaaa"]);
    const { r, clock, tick } = ticker(() => [view()], { asking: () => asking });
    await tick();
    clock.now = T0 + 7 * 60 * MIN;
    await tick();
    asking.clear();
    clock.now += MIN;
    await tick();
    expect([r.alerts.length, r.drains.length, r.stops.length]).toEqual([0, 0, 0]);
  });

  test("a worker that is not running in the registry is never watched", async () => {
    writeBeat(MID, "ag1aaaaaaa", beat({ ts: T0 - 10 * MIN }));
    const { r, tick } = ticker(() => [view({ status: "completed" })]);
    await tick();
    expect(r.alerts).toHaveLength(0);
  });

  test("a 6 h old beat of a worker still listed running is a dead wait, stopped at once, not a hang", async () => {
    writeBeat(MID, "ag1aaaaaaa", beat({ ts: T0 - STALE_AFTER_MS - MIN, tool: "Bash" }));
    const { r, tick } = ticker(() => [view()]);
    await tick();
    expect(r.alerts[0]!.text).toContain("wait-dead");
    expect(r.stops).toEqual(["task-1"]);
  });

  test("a failing alert is logged and retried on the next tick", async () => {
    writeBeat(MID, "ag1aaaaaaa", beat({ ts: T0 - 10 * MIN }));
    const { r, tick } = ticker(() => [view()]);
    r.failAlert = true;
    await tick();
    expect(r.logs.join("\n")).toContain("disk full");
    r.failAlert = false;
    await tick();
    await tick();
    expect(r.alerts).toHaveLength(1);
  });

  test("the tick sweeps old beat dirs at most once an hour", async () => {
    writeBeat("old", "a", beat({}));
    const t = (T0 - BEAT_SWEEP_MS - MIN) / 1000;
    utimesSync(join(beatDir("old"), "a.json"), t, t);
    utimesSync(beatDir("old"), t, t);
    const calls: number[] = [];
    const { clock, tick } = ticker(() => [], { managers: () => [], sweep: (n) => void (calls.push(n), beatSessions(MIN, n, true)) });
    await tick();
    expect(existsSync(beatDir("old"))).toBe(false);
    clock.now += 30 * MIN;
    await tick();
    clock.now += 31 * MIN;
    await tick();
    expect(calls).toHaveLength(2);
  });
});

describe("overtime clock", () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const brief = () => "time cap: 20 min";
  /** The alert texts of one tick at T0 for a helper started `startedAgo` min ago, resumed `resumedAgo` min ago. */
  async function alerts(startedAgo: number, resumedAgo?: number) {
    writeBeat(MID, "ag1aaaaaaa", beat({ ts: T0 }));
    const resumed = resumedAgo === undefined ? {} : { resumedAt: iso(T0 - resumedAgo * MIN) };
    const { r, tick } = ticker(() => [view({ startedAt: iso(T0 - startedAgo * MIN), ...resumed })], { brief });
    await tick();
    return r.alerts.map((a) => a.text);
  }

  test("a resumed helper is timed from its latest resume", async () => {
    expect(await alerts(60, 2)).toEqual([]);
    const late = await alerts(60, 25);
    expect(late).toHaveLength(1);
    expect(late[0]).toContain("25m/20m · overtime");
  });

  test("a helper never resumed is timed from its start", async () => {
    expect((await alerts(25))[0]).toContain("25m/20m · overtime");
  });

  test("the listed elapsed minutes, which colour the badge, count from the same moment", () => {
    const ago = (min: number) => iso(Date.now() - min * MIN);
    const views = [view({ startedAt: ago(120), resumedAt: ago(3) }), view({ startedAt: ago(20) })];
    const host = { workerControl: () => ({ workers: { list: () => views, brief: () => null } }) };
    const listed = RegistryWorkers.prototype.workerList.call(host as unknown as RegistryWorkers, MID);
    expect(listed.map((w) => w.elapsedMin)).toEqual([3, 20]);
  });

  test("a wait on the owner before a resume is not taken off the new run", async () => {
    let w = view({ startedAt: iso(T0) });
    const asking = new Set(["ag1aaaaaaa"]);
    const { r, clock, tick } = ticker(() => [w], { brief, asking: () => asking });
    await tick();
    clock.now = T0 + 30 * MIN;
    await tick(); // 30 min waited
    asking.clear();
    w = { ...w, resumedAt: iso(T0 + 40 * MIN) };
    clock.now = T0 + 65 * MIN;
    writeBeat(MID, "ag1aaaaaaa", beat({ ts: clock.now }));
    await tick();
    expect(r.alerts[0]?.text).toContain("25m/20m · overtime");
  });
});

describe("tick over transcripts", () => {
  test("polling in a worker transcript is alerted, drained at 6, shown on the board, and closed when the worker ends", async () => {
    const path = join(process.env.HOME!, "ag1.jsonl");
    writeFileSync(path, "");
    for (let i = 0; i < 4; i++) append(path, bashLines("sleep 30 && gh run view 123", T0 + i * MIN));
    let status: WorkerView["status"] = "running";
    const { r, clock, tick } = ticker(() => [view({ transcriptPath: path, status })]);
    clock.now = T0 + 4 * MIN;
    await tick();
    expect(r.alerts).toHaveLength(1);
    expect(r.alerts[0]!.text).toContain('polling "gh run view 123" ×4/10m');
    expect(watchOf(MID, "ag1aaaaaaa")?.alert).toBe(r.alerts[0]!.text);
    for (let i = 4; i < 6; i++) append(path, bashLines("gh run view 123", T0 + i * MIN));
    clock.now = T0 + 6 * MIN;
    await tick();
    expect(r.drains).toEqual(["ag1aaaaaaa:polling"]);
    status = "completed";
    clock.now = T0 + 7 * MIN;
    await tick();
    expect(r.undrains).toEqual(["ag1aaaaaaa"]);
    expect(watchOf(MID, "ag1aaaaaaa")).toBeUndefined();
  });

  test("a hung manager mid-turn goes to the owner; an idle one is never a hang", async () => {
    const path = join(process.env.HOME!, "mgr.jsonl");
    writeFileSync(path, bashLines("ls", T0));
    const mgr = { id: MID, working: false, transcript: path };
    const { r, clock, tick } = ticker(() => [], { managers: () => [mgr] });
    clock.now = T0 + 20 * MIN;
    await tick();
    expect(r.owner).toEqual([]);
    mgr.working = true;
    await tick();
    expect(r.owner).toEqual([]); // old entries are no silence: the first read only sets the baseline
    clock.now += 10 * MIN;
    await tick();
    expect(r.owner).toEqual(["hang: manager aaaaaaaa"]);
    expect(r.alerts).toEqual([]);
  });
});

describe("first read of a long transcript", () => {
  test("a transcript over the read cap is read from its tail, and its hours-old entries never make a hang", async () => {
    const path = join(process.env.HOME!, "big.jsonl");
    writeFileSync(path, `${JSON.stringify({ type: "user", pad: "x".repeat(5 * 1024 * 1024) })}\n${bashLines("ls", T0 - 180 * MIN)}`);
    const mgr = { id: MID, working: true, transcript: path };
    const { r, clock, tick } = ticker(() => [], { managers: () => [mgr] });
    await tick();
    expect(r.owner).toEqual([]);
    clock.now += 9 * MIN;
    await tick();
    expect(r.owner).toEqual([]);
    clock.now += MIN;
    await tick();
    expect(r.owner).toEqual(["hang: manager aaaaaaaa"]); // real silence still counts
  });
});

describe("wait graph", () => {
  test("a parent waits on its live nested worker; a child with an old stop beat is a dead wait of the parent", () => {
    const parent = view({ agentId: "par", taskId: "t-par", toolUseId: "call-par", name: "wkr-coder-01" });
    const child = view({ agentId: "kid", taskId: "t-kid", toolUseId: "call-kid", parentToolUseId: "call-par", name: "wkr-tester-01" });
    const live = waitGraph(MID, [parent, child], new Map([["kid", beat({ ts: T0 })]]), T0 + MIN);
    expect(live.waitsOn.get("par")).toBe("wkr-tester-01");
    expect(live.edges).toEqual([{ from: MID, to: "par" }, { from: "par", to: "kid" }]);
    expect(live.dead).toEqual([]);
    const dead = waitGraph(MID, [parent, child], new Map([["kid", beat({ ts: T0, ev: "stop" })]]), T0 + 3 * MIN);
    expect(dead.dead.map((d) => `${d.waiter}->${d.target.agentId}`)).toEqual(["par->kid"]);
    expect(dead.waitsOn.has("par")).toBe(false);
  });
  test("a worker in a foreground shell waits on the shell", () => {
    const g = waitGraph(MID, [view()], new Map([["ag1aaaaaaa", beat({ ts: T0, waitMs: 5 * MIN })]]), T0 + MIN);
    expect(g.waitsOn.get("ag1aaaaaaa")).toBe("shell");
  });
});

describe("manager acknowledgement", () => {
  test("only assistant entries past the mark count; injected context citing the alert does not", () => {
    const path = join(process.env.HOME!, "ack.jsonl");
    const user = { type: "user", message: { role: "user", content: "[watch r-ag1aaaaa coder] al-1" } };
    writeFileSync(path, `${JSON.stringify(user)}\n`);
    expect(assistantCites(path, 0, ["al-1"])).toBe(false);
    const mark = Bun.file(path).size;
    const reply = { type: "assistant", message: { content: [{ type: "tool_use", id: "x", name: "TaskStop", input: { task_id: "task-1" } }] } };
    append(path, `${JSON.stringify(reply)}\n`);
    expect(assistantCites(path, mark, ["al-1", "task-1"])).toBe(true);
    expect(assistantCites(path, Bun.file(path).size, ["task-1"])).toBe(false);
  });
});

describe("hard stop labelling", () => {
  test("the watchdog's stopTask marks the worker stopped by the host before asking the CLI to stop it", async () => {
    const calls: string[] = [];
    const reg = {
      list: () => [], workerList: () => [], managerIdle: () => true,
      workerControl: () => ({
        workers: { brief: () => null, markControlled: (...a: unknown[]) => void calls.push(`mark ${a.join(" ")}`) },
        stopTask: async (id: string) => void calls.push(`stop ${id}`),
        note: async () => undefined,
      }),
    };
    await hostWatchDeps(reg, null, () => undefined).stopTask(MID, "task-1");
    expect(calls).toEqual(["mark task-1 stopping host stopped", "stop task-1"]);
  });
});
