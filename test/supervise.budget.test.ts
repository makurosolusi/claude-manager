import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WorkerView } from "../src/host/workers.types.ts";
import { drainResult, watchDrainPath } from "../src/policy/policy.drain.ts";
import { writeWatchDrain } from "../src/host/workers.unsafe.ts";
import { BudgetMonitor } from "../src/supervise/budget.monitor.ts";
import { budgetFor, budgetVerdict, DEFAULT_BUDGET_TOKENS } from "../src/supervise/budget.rules.ts";
import { superviseCommand } from "../src/commands/supervise.command.ts";
import { newWasteState, observeWaste, wastedTokens } from "../src/supervise/waste.detect.ts";
import { appendWaste, dailyReport, reportRows, reportText } from "../src/supervise/waste.report.ts";
import { hostWatchDeps, watchdogTicker, watchOf } from "../src/supervise/watchdog.tick.ts";
import { readTrace } from "../src/supervise/worker.trace.ts";
import { WatchLadder, type WatchTarget } from "../src/supervise/watchdog.ladder.ts";
import { budgetFinding } from "../src/supervise/budget.monitor.ts";
import { MID, MIN, recorder, T0, view } from "./watchdog.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const iso = (ms: number) => new Date(ms).toISOString();
let n = 0;

/** One assistant entry of request `id`; a request split over several entries repeats its usage. */
const request = (id: string, u: { input?: number; cc?: number; cr?: number; out?: number }, blocks: object[] = [{ type: "text", text: "ok" }]) =>
  `${JSON.stringify({ type: "assistant", timestamp: iso(T0), message: { id, model: "claude-sonnet-5", content: blocks, usage: { input_tokens: u.input ?? 0, cache_creation_input_tokens: u.cc ?? 0, cache_read_input_tokens: u.cr ?? 0, output_tokens: u.out ?? 0 } } })}\n`;
const bash = (cmd: string) => ({ type: "tool_use", id: `tu${++n}`, name: "Bash", input: { command: cmd } });
const editBlock = () => ({ type: "tool_use", id: `tu${++n}`, name: "Edit", input: { file_path: "/p/a.ts" } });
const path = () => join(ctx.home, "w.jsonl");

describe("work tokens", () => {
  test("input + cache creation + output, no cache reads, once per message id", () => {
    writeFileSync(path(), request("m1", { input: 100, cc: 200, cr: 90_000, out: 50 }) + request("m1", { input: 100, cc: 200, cr: 90_000, out: 50 }) + request("m2", { input: 10, out: 5 }));
    const m = new BudgetMonitor();
    expect(m.step("k", path(), "coder").used).toBe(350 + 15);
    appendFileSync(path(), request("m2", { input: 10, out: 5 })); // a repeat in a later read
    expect(m.step("k", path(), "coder").used).toBe(365);
  });

  test("an entry that reports more for the same id adds only the difference", () => {
    writeFileSync(path(), request("m1", { input: 100 }) + request("m1", { input: 100, out: 40 }));
    expect(new BudgetMonitor().step("k", path(), "coder").used).toBe(140);
  });
});

describe("budget levels", () => {
  test("per-role budgets, 500k for an unknown role", () => {
    expect(budgetFor("coder")).toBe(1_000_000);
    expect(budgetFor("steward")).toBe(150_000);
    expect(budgetFor("mystery")).toBe(DEFAULT_BUDGET_TOKENS);
  });

  test("1x alerts, 2x drains", () => {
    expect(budgetVerdict("reviewer", 249_999).level).toBe("ok");
    expect(budgetVerdict("reviewer", 250_000).level).toBe("alert");
    expect(budgetVerdict("reviewer", 499_999).level).toBe("alert");
    expect(budgetVerdict("reviewer", 500_000).level).toBe("drain");
    expect(budgetFinding(budgetVerdict("reviewer", 300_000))).toMatchObject({ kind: "over-budget", clear: false });
    expect(budgetFinding(budgetVerdict("reviewer", 500_000))).toMatchObject({ kind: "over-budget", clear: true });
    expect(budgetFinding(budgetVerdict("reviewer", 10))).toBeNull();
  });
});

function target(unsafe: boolean): WatchTarget {
  return { managerId: MID, agentId: "ag1aaaaaaa", taskId: "task-1", role: "reviewer", rid: "r-ag1aaaaa", unsafe, tokens: 0, line: (f) => `[watch ${f.detail}]`, title: (f) => `${f.kind}: reviewer` };
}

describe("ladder on a budget finding", () => {
  test("alert at 1x, a drain entry at 2x", async () => {
    const { r, deps } = recorder();
    const ladder = new WatchLadder(deps);
    await ladder.step(target(false), [budgetFinding(budgetVerdict("reviewer", 260_000))!], T0);
    expect(r.alerts).toHaveLength(1);
    expect(r.drains).toEqual([]);
    await ladder.step(target(false), [budgetFinding(budgetVerdict("reviewer", 520_000))!], T0 + MIN);
    expect(r.drains).toEqual(["ag1aaaaaaa:over-budget"]);
    expect(r.stops).toEqual([]);
  });

  test("never drains an unsafe worker, the owner hears instead", async () => {
    const { r, deps } = recorder();
    const ladder = new WatchLadder(deps);
    const f = budgetFinding(budgetVerdict("reviewer", 520_000))!;
    await ladder.step(target(true), [f], T0);
    await ladder.step(target(true), [f], T0 + 6 * MIN);
    expect(r.drains).toEqual([]);
    expect(r.stops).toEqual([]);
    expect(r.owner).toHaveLength(1);
  });

  test("the drain file denies the worker's next tool call with STATUS PARTIAL", () => {
    writeWatchDrain(MID, [{ id: "ag1aaaaaaa", kind: "over-budget" }]);
    const res = drainResult({ session_id: MID, agent_id: "ag1aaaaaaa" }, {});
    expect(res?.decision).toBe("deny");
    expect(res?.reason).toContain("token budget");
    expect(res?.reason).toContain("STATUS PARTIAL");
    expect(watchDrainPath(MID)).toContain(MID);
  });
});

describe("tick wiring", () => {
  test("a worker over twice its budget is drained and the row carries used/budget; an unsafe one is not", async () => {
    const tp = path();
    writeFileSync(tp, request("m1", { input: 20_000, out: 100_000 })); // 120k of a 150k steward budget: alert; then past 300k
    const { r, deps } = recorder();
    const views = () => [view({ type: "steward", transcriptPath: tp }), view({ taskId: "task-2", agentId: "ag2bbbbbbb", type: "steward", transcriptPath: tp, unsafe: true })] as WorkerView[];
    const tick = watchdogTicker({ ...deps, managers: () => [{ id: MID, working: false, transcript: null }], workers: views, brief: () => null, now: () => T0 });
    await tick();
    expect(r.alerts).toHaveLength(0);
    appendFileSync(tp, request("m2", { out: 100_000 })); // 220k: over 1x
    await tick();
    expect(r.alerts.map((a) => a.agentId)).toEqual(["ag1aaaaaaa", "ag2bbbbbbb"]);
    expect(r.alerts[0]!.text).toContain("over-budget: 220k/150k");
    appendFileSync(tp, request("m3", { out: 100_000 })); // 320k: over 2x
    await tick();
    expect(r.drains).toEqual(["ag1aaaaaaa:over-budget"]); // the unsafe worker (ag2) is never drained
    expect(watchOf(MID, "ag1aaaaaaa")?.budget).toEqual({ used: 320_000, limit: 150_000 });
  });
});

describe("waste", () => {
  const events = (...blocks: object[][]) => {
    const text = blocks.map((b, i) => request(`w${i}`, { out: 1000 }, b)).join("");
    writeFileSync(path(), text);
    return readTrace(path()).events;
  };

  test("a command run again with no edit between is polling; after an edit it is not", () => {
    const s = newWasteState();
    observeWaste(s, events([bash("bun test")], [bash("cd x && bun test")], [editBlock()], [bash("bun test")], [bash("bun test")]));
    expect(s.hits).toHaveLength(2); // the 2nd run (same as the 1st after normalising) and the 5th (same as the 4th)
    expect(wastedTokens(s)).toBe(2000);
  });

  test("a request's work is split over its calls, counted once", () => {
    const s = newWasteState();
    observeWaste(s, events([bash("ls")], [bash("ls"), bash("ls")]));
    expect(wastedTokens(s)).toBe(1000); // two hits in a 1000-token request that made two calls: 500 each
  });

  test("distinct commands are no waste", () => {
    const s = newWasteState();
    observeWaste(s, events([bash("ls a")], [bash("ls b")], [bash("ls c")]));
    expect(wastedTokens(s)).toBe(0);
  });
});

describe("daily report", () => {
  const line = (project: string, role: string, used: number, wasted: number) => ({ at: "x", project, managerId: "m", agentId: "a", role, used, wasted });
  const DAY1 = Date.parse("2026-12-11T10:00:00Z"); // test-only
  const DAY2 = Date.parse("2026-12-12T00:05:00Z"); // test-only

  test("groups by project and role, most wasted first, flags over-budget workers", () => {
    const rows = reportRows([line("p1", "coder", 1_200_000, 50_000), line("p1", "coder", 100, 0), line("p2", "reviewer", 100_000, 90_000)]);
    expect(rows.map((r) => `${r.project}/${r.role}`)).toEqual(["p2/reviewer", "p1/coder"]);
    expect(rows[1]).toMatchObject({ workers: 2, wasted: 50_000, overBudget: 1 });
    expect(reportText("2026-12-11", [line("p1", "coder", 1_200_000, 50_000)])).toContain("p1 coder: 1 worker(s), 1.2M used, 50k wasted, 1 over budget");
  });

  test("after midnight it publishes the previous day once", async () => {
    appendWaste(line("p1", "coder", 400_000, 30_000), DAY1);
    const sent: string[] = [];
    const publish = async (title: string, text: string) => void sent.push(`${title}|${text}`);
    expect(await dailyReport(DAY2, publish)).toContain("p1 coder");
    expect(await dailyReport(DAY2 + MIN, publish)).toBeNull();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("waste report 2026-12-11: 30k wasted");
  });

  test("a failing publish leaves the day open for the next tick", async () => {
    appendWaste(line("p1", "coder", 400_000, 30_000), DAY1);
    await expect(dailyReport(DAY2, async () => { throw new Error("notify down"); })).rejects.toThrow("notify down");
    expect(await dailyReport(DAY2 + MIN, async () => undefined)).not.toBeNull();
  });

  test("a failed notify leaves the day open and carries the whole report text", async () => {
    appendWaste(line("p1", "coder", 400_000, 30_000), DAY1);
    const reg = { list: () => [], workerList: () => [], managerIdle: () => true, workerControl: () => ({}) as never };
    const logs: string[] = [];
    const deps = hostWatchDeps(reg, ["false"], (l) => void logs.push(l)); // `false` exits 1: a notifier that fails
    await expect(dailyReport(DAY2, deps.publish!)).rejects.toThrow("notify waste report");
    expect(await dailyReport(DAY2 + MIN, async (_t, text) => { expect(text).toContain("p1 coder"); })).not.toBeNull(); // the next tick retries
  });

  test("no workers that day: nothing is published", async () => {
    mkdirSync(ctx.app, { recursive: true });
    expect(await dailyReport(DAY2, async () => { throw new Error("must not publish"); })).toBeNull();
  });

  test("the tick records an ended worker and `supervise report` prints it", async () => {
    const tp = path();
    writeFileSync(tp, request("m1", { out: 1000 }, [bash("ls")]) + request("m2", { out: 1000 }, [bash("ls")]));
    const { deps } = recorder();
    let running = true;
    const wasted: number[] = [];
    const tick = watchdogTicker({
      ...deps, managers: () => [{ id: MID, working: false, transcript: null }], workers: () => (running ? [view({ transcriptPath: tp })] : []), brief: () => null, now: () => T0,
      project: () => "proj-1", waste: (l, now) => (wasted.push(l.wasted), appendWaste(l, now)),
    });
    await tick();
    running = false;
    await tick();
    expect(wasted).toEqual([1000]);
    const out: string[] = [];
    const orig = console.log;
    console.log = (s: string) => void out.push(s);
    try {
      expect(superviseCommand.run(["report", "--day", iso(T0).slice(0, 10)])).toBe(0);
    } finally {
      console.log = orig;
    }
    expect(out[0]).toContain("proj-1 coder: 1 worker(s), 2k used, 1k wasted");
  });
});
