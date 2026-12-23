import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drainAlerts } from "../src/alerts/alerts.queue.ts";
import { openDb } from "../src/db/db.schema.ts";
import type { ManagerRecord } from "../src/host/manager.record.ts";
import { tokenTick, type TokenTickDeps } from "../src/host/token.tick.ts";
import { governorResult } from "../src/policy/worker.governor.ts";
import { readFindings, saverOn } from "../src/supervise/token.state.ts";
import { judge, type Call } from "../src/supervise/token.watch.ts";

const NOW = new Date(2026, 11, 23, 12, 0, 0).getTime();
const HOUR = 3_600_000;
const PROJECT = "/work/app";
const call = (over: Partial<Call> = {}): Call => ({ chat: "s1", helper: false, ts: NOW - 60_000, model: "claude-sonnet-5-5", context: 50_000, cacheRead: 40_000, cacheWrite: 1_000, cost: 1, ...over });
const calls = (n: number, over: Partial<Call> = {}) => Array.from({ length: n }, () => call(over));
const usual = (hours: number, cost: number) => Array<number>(hours).fill(cost);

describe("rules", () => {
  test("three times the usual hour fires; below it does not", () => {
    expect(judge(calls(30), usual(20, 10))?.numbers).toMatchObject({ hourUsd: 30, usualUsd: 10, busyHours: 20 });
    expect(judge(calls(29), usual(20, 10))).toBeNull();
  });
  test("with fewer than 20 busy hours only the fixed limit counts", () => {
    expect(judge(calls(100), usual(19, 1))).toBeNull();
    expect(judge(calls(20, { context: 260_000 }), [])).toMatchObject({ cause: "context", numbers: { contextTokens: 260_000, usualUsd: null } });
  });
  test("the context average needs the chat's last 20 calls over 250k, each chat on its own", () => {
    expect(judge([...calls(10, { context: 600_000 }), ...calls(20, { context: 100_000, ts: NOW })], [])).toBeNull();
    expect(judge([...calls(20, { context: 400_000 }), ...calls(100, { chat: "s2", context: 20_000 })], [])?.cause).toBe("context");
    expect(judge(calls(9, { context: 600_000 }), [])).toBeNull();
    expect(judge(calls(10, { context: 600_000 }), [])?.cause).toBe("context");
  });
  test("an hour under 5 dollars is never far over usual", () => {
    expect(judge(calls(4, { cost: 1.2 }), usual(20, 0.1))).toBeNull();
    expect(judge(calls(5), usual(20, 0.1))).not.toBeNull();
  });
  test.each([
    ["rewritten", calls(30, { cacheRead: 0, cacheWrite: 180_000 })],
    ["expensive", calls(30, { model: "claude-opus-5-5" })],
    ["helpers", Array.from({ length: 30 }, (_, i) => call({ chat: `a${i}`, helper: true }))],
    ["context", calls(30, { context: 240_000 })],
  ] as const)("names %s as the cause", (cause, list) => {
    expect(judge([...list], usual(20, 1))?.cause).toBe(cause);
  });
});

describe("the tick", () => {
  let dir: string;
  let home: string | undefined;
  let logs: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "token-watch-"));
    home = process.env.CLAUDE_MANAGER_HOME;
    process.env.CLAUDE_MANAGER_HOME = dir;
    logs = [];
  });
  afterEach(() => {
    if (home === undefined) delete process.env.CLAUDE_MANAGER_HOME;
    else process.env.CLAUDE_MANAGER_HOME = home;
    rmSync(dir, { recursive: true, force: true });
  });

  /** `n` requests of one chat, spread backwards from `end` by `step` ms. */
  function seed(n: number, o: { session?: string; end?: number; step?: number; context?: number; cost?: number } = {}): void {
    const { session = "s1", end = NOW - 1000, step = 1000, context = 300_000, cost = 0.5 } = o;
    const db = openDb();
    db.query("INSERT OR IGNORE INTO sessions (id, project_cwd) VALUES (?, ?)").run(session, `${PROJECT}/.claude/worktrees/x`);
    const add = db.query(`INSERT INTO requests (message_id, session_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
      VALUES (?, ?, ?, 'claude-sonnet-5-5', 0, 0, 0, ?, 0, 0, 0, ?, 'v', 0)`);
    db.transaction(() => {
      for (let i = 0; i < n; i++) add.run(`${session}-${end}-${i}`, session, new Date(end - i * step).toISOString(), context, cost);
    })();
    db.close();
  }
  const manager = { id: "m1", cwd: PROJECT, pid: 1 } as ManagerRecord;
  const deps = (over: Partial<TokenTickDeps> = {}): TokenTickDeps => ({
    managers: () => [manager], log: (line) => void logs.push(line), now: () => NOW, ...over,
  });
  /** The notes queued for the manager, to ride along with its next turn. */
  const notes = () => drainAlerts("m1", 10, 10_000);
  const agent = (role: string, prompt = "do it", cwd = PROJECT) => ({ tool_name: "Agent", cwd, tool_input: { model: "opus", subagent_type: role, prompt } });

  test("keeps the finding, tells the project's manager once a day, and the hook refuses opus until midnight", async () => {
    seed(25);
    await tokenTick(deps());
    await tokenTick(deps());
    expect(logs).toEqual([]);
    const queued = notes();
    expect(queued.length).toBe(1);
    expect(queued[0]).toContain("300k");
    expect(queued[0]).toContain("give helpers smaller jobs; the chat condenses by itself");
    expect(queued[0]).toEndWith("Don't ask him."); // not cut by the queue
    expect(readFindings()).toMatchObject([{ project: PROJECT, cause: "context", day: "2026-12-23", told: true, numbers: { contextTokens: 300_000 } }]);
    expect(saverOn(`${PROJECT}/src`, NOW)).toBe(true);
    expect(saverOn("/work/app-two", NOW)).toBe(false);
    expect(saverOn(PROJECT, NOW + 12 * HOUR)).toBe(false);

    const env = {};
    expect(governorResult(agent("general-purpose"), env, NOW)?.decision).toBe("deny");
    expect(governorResult(agent("architect"), env, NOW)).toBeNull();
    expect(governorResult(agent("reviewer"), env, NOW)).toBeNull();
    expect(governorResult(agent("general-purpose", "Why opus: a hard race in the host"), env, NOW)).toBeNull();
    expect(governorResult(agent("general-purpose", "do it", "/work/other"), env, NOW)).toBeNull();
  });

  test("a note that could not be delivered is sent on a later tick", async () => {
    seed(25);
    await tokenTick(deps({ managers: () => [] }));
    expect(readFindings()).toMatchObject([{ told: false }]);
    await tokenTick(deps());
    expect(notes().length).toBe(1);
    expect(readFindings()).toMatchObject([{ told: true }]);
  });

  test("usage older than 15 minutes is not judged: nobody keeps the database up to date", async () => {
    seed(25, { end: NOW - 16 * 60_000 });
    await tokenTick(deps());
    expect(readFindings()).toEqual([]);
    expect(notes()).toEqual([]);
  });

  test("a damaged state file is replaced, not a reason to stop watching", async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "token-watch.json"), "{");
    seed(25);
    await tokenTick(deps());
    expect(notes().length).toBe(1);
    expect(logs.join()).toContain("token watch");
  });

  test("one run over 200,000 rows stays short", async () => {
    for (let s = 0; s < 40; s++) seed(5_000, { session: `s${s}`, end: NOW - 1000 - s, step: 120_000, context: 50_000, cost: 0.01 });
    const t0 = performance.now();
    await tokenTick(deps());
    const ms = performance.now() - t0;
    console.log(`token tick over 200k rows: ${Math.round(ms)} ms`);
    expect(ms).toBeLessThan(1500);
  }, 60_000);
});
