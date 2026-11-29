import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WorkerRegistry } from "../src/host/workers.registry.ts";
import { stallTicker } from "../src/host/workers.stall.ts";
import { handleMessage } from "../src/mcp/mcp.server.ts";
import { buildTools } from "../src/mcp/mcp.tools.ts";
import { contextNudge, NUDGE_GROWTH_BYTES } from "../src/policy/context.nudge.ts";
import { BEAT_SWEEP_MS, beatDir, STALE_AFTER_MS, beatSessions, writeBeat, type Beat } from "../src/policy/heartbeat.ts";
import { agentCall, answered, bash, BG, MID, result } from "./workers.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = Date.parse("2026-11-29T10:00:00Z"); // test-only
const MIN = 60_000;
const ALL = () => new Set(["ag1", "ag2"]); // test-only: both agents are live
const beat = (o: Partial<Beat>): Beat => ({ v: 1, ts: NOW, ev: "tool", type: "coder", ...o });

describe("mcp status", () => {
  const status = async (key: string) => {
    const t = buildTools({ managerId: key, call: async () => ({}), loadConfig: () => ({}) as never });
    const r = (await handleMessage(t, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "status", arguments: {} } })) as { result: { content: { text: string }[] } };
    return JSON.parse(r.result.content[0]!.text) as { workers: Record<string, unknown>[]; contextPct: number | null };
  };
  test("workers with state and idleMin, contextPct null without a marker", async () => {
    writeBeat(MID, "ag1", beat({ ts: Date.now() - 2 * MIN, tool: "Edit" }));
    const s = await status(MID);
    expect(s.contextPct).toBeNull();
    expect(s.workers).toEqual([{ id: "ag1", type: "coder", state: "working", idleMin: 2, lastTool: "Edit" }]);
  });
  test("a 6 h old tool beat reports ended", async () => {
    writeBeat(MID, "ag1", beat({ ts: Date.now() - STALE_AFTER_MS - MIN, tool: "Edit" }));
    expect((await status(MID)).workers[0]!.state).toBe("ended");
  });
  test("contextPct comes from _context.json", async () => {
    writeBeat(MID, "ag1", beat({}));
    writeFileSync(join(beatDir(MID), "_context.json"), JSON.stringify({ size: 1000, pct: 62, band: "high" }));
    expect((await status(MID)).contextPct).toBe(62);
  });
});

describe("mcp status with a real nudge marker", () => {
  test("contextPct is the pct that contextNudge wrote", async () => {
    const tp = join(process.env.HOME!, "t.jsonl");
    const usage = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 130_000 };
    writeFileSync(tp, `${JSON.stringify({ type: "user", pad: "x".repeat(NUDGE_GROWTH_BYTES + 10) })}\n${JSON.stringify({ type: "assistant", message: { model: "claude-sonnet-4-5", usage } })}\n`);
    contextNudge({ session_id: MID, transcript_path: tp }, {});
    const t = buildTools({ managerId: MID, call: async () => ({}), loadConfig: () => ({}) as never });
    const r = (await handleMessage(t, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "status", arguments: {} } })) as { result: { content: { text: string }[] } };
    expect(JSON.parse(r.result.content[0]!.text).contextPct).toBe(65);
  });
});

describe("stall tick", () => {
  test("warns once per (agent, beat ts); a new silence warns again", async () => {
    writeBeat(MID, "ag1", beat({ ts: NOW - 10 * MIN, tool: "Bash" }));
    writeBeat(MID, "ag2", beat({ ts: NOW - MIN }));
    const notes: string[] = [];
    let now = NOW;
    const tick = stallTicker({ managers: () => [MID], live: ALL, note: async (_id, t) => void notes.push(t), log: () => {}, now: () => now });
    await tick();
    await tick();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("ag1");
    expect(notes[0]).not.toContain("ag2");
    writeBeat(MID, "ag1", beat({ ts: NOW }));
    now = NOW + 10 * MIN;
    await tick();
    expect(notes).toHaveLength(2);
    expect(notes[1]).toContain("ag1");
  });
  test("an ended worker is never warned about", async () => {
    writeBeat(MID, "ag1", beat({ ts: NOW - STALE_AFTER_MS - MIN, tool: "Bash" }));
    const notes: string[] = [];
    await stallTicker({ managers: () => [MID], live: ALL, note: async (_id, t) => void notes.push(t), log: () => {}, now: () => NOW })();
    expect(notes).toHaveLength(0);
  });
  test("a failing note is logged, does not stop the tick, and is retried on the next one", async () => {
    mkdirSync(beatDir(MID), { recursive: true });
    writeBeat(MID, "ag1", beat({ ts: NOW - 10 * MIN }));
    const logs: string[] = [];
    const notes: string[] = [];
    let fail = true;
    const note = async (_id: string, t: string) => { if (fail) throw new Error("boom"); notes.push(t); };
    const tick = stallTicker({ managers: () => [MID], live: ALL, note, log: (l) => void logs.push(l), now: () => NOW });
    await tick();
    expect(logs[0]).toContain("boom");
    expect(logs[0]).toContain(MID);
    fail = false;
    await tick();
    expect(notes).toHaveLength(1);
    await tick();
    expect(notes).toHaveLength(1); // delivered once: warned only after success
  });
  test("a worker that is not live in the registry is never warned about", async () => {
    writeBeat(MID, "dead1", beat({ ts: NOW - 10 * MIN }));
    writeBeat(MID, "ag1", beat({ ts: NOW - 10 * MIN }));
    const notes: string[] = [];
    await stallTicker({ managers: () => [MID], live: () => new Set(["ag1"]), note: async (_i, t) => void notes.push(t), log: () => {}, now: () => NOW })();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("ag1");
    expect(notes[0]).not.toContain("dead1");
  });
  test("warned entries of finished or vanished workers are pruned, so the same ts warns again later", async () => {
    writeBeat(MID, "ag1", beat({ ts: NOW - 10 * MIN }));
    const notes: string[] = [];
    const tick = stallTicker({ managers: () => [MID], live: ALL, note: async (_i, t) => void notes.push(t), log: () => {}, now: () => NOW });
    await tick();
    writeBeat(MID, "ag1", beat({ ts: NOW - 10 * MIN, ev: "stop" })); // done: entry pruned
    await tick();
    writeBeat(MID, "ag1", beat({ ts: NOW - 10 * MIN })); // same ts, stalled again: not remembered any more
    await tick();
    expect(notes).toHaveLength(2);
  });
  test("the tick sweeps old beat dirs at most once an hour; beatSessions alone never does", async () => {
    writeBeat("old", "a", beat({}));
    const t = (NOW - BEAT_SWEEP_MS - 60_000) / 1000;
    utimesSync(join(beatDir("old"), "a.json"), t, t);
    utimesSync(beatDir("old"), t, t);
    beatSessions(60_000, NOW);
    expect(existsSync(beatDir("old"))).toBe(true); // read-only
    let now = NOW;
    const calls: number[] = [];
    const tick = stallTicker({ managers: () => [], live: ALL, note: async () => {}, sweep: (n) => void (calls.push(n), beatSessions(60_000, n, true)), log: () => {}, now: () => now });
    await tick();
    expect(existsSync(beatDir("old"))).toBe(false);
    now += 30 * MIN;
    await tick();
    now += 31 * MIN;
    await tick();
    expect(calls).toHaveLength(2);
  });
  test("a marker written by the nudge counts as activity for the sweep", () => {
    writeBeat("sess", "a", beat({}));
    const t = (NOW - BEAT_SWEEP_MS - 60_000) / 1000;
    utimesSync(join(beatDir("sess"), "a.json"), t, t);
    utimesSync(beatDir("sess"), t, t);
    writeFileSync(join(beatDir("sess"), "_context.json"), "{}"); // fresh mtime
    beatSessions(60_000, Date.now(), true);
    expect(existsSync(beatDir("sess"))).toBe(true);
  });
});

describe("reaper", () => {
  test("busy() stays true for a silent worker in waiting-shell, false once stalled", () => {
    const r = new WorkerRegistry({ managerId: MID, now: () => NOW, writeUnsafe: () => {}, transcriptOf: () => null });
    r.onEvent(agentCall("toolu_1", BG));
    r.onEvent(result("toolu_1", "async_launched agentId: ag1"));
    r.onEvent({ type: "task", taskId: "task-1", toolUseId: "toolu_1", agentId: "ag1", phase: "started" } as never);
    r.onEvent(bash("toolu_1", "b1", "sleep 100"));
    r.onEvent(answered("toolu_1", "b1"));
    const later = NOW + 30 * MIN; // the events are old: the idle window alone says not busy
    expect(r.busy(later, 10 * MIN)).toBe(false);
    writeBeat(MID, "ag1", beat({ ts: later - MIN, tool: "Bash", waitMs: 20 * MIN }));
    expect(r.busy(later, 10 * MIN)).toBe(true);
    writeBeat(MID, "ag1", beat({ ts: later - 60 * MIN, tool: "Bash", waitMs: 20 * MIN }));
    expect(r.busy(later, 10 * MIN)).toBe(false);
    writeBeat(MID, "ag1", beat({ ts: later - STALE_AFTER_MS - MIN, tool: "Bash", waitMs: 20 * MIN }));
    expect(r.busy(later, 10 * MIN)).toBe(false); // ended
  });
});
