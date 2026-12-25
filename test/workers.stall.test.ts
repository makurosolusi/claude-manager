import { describe, expect, test } from "bun:test";
import { existsSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WorkerRegistry } from "../src/host/workers.registry.ts";
import { handleMessage } from "../src/mcp/mcp.server.ts";
import { buildTools } from "../src/mcp/mcp.tools.ts";
import { GROWTH_BYTES, noteContext } from "../src/policy/context.nudge.ts";
import { BEAT_SWEEP_MS, beatDir, STALE_AFTER_MS, beatSessions, writeBeat, type Beat } from "../src/policy/heartbeat.ts";
import { agentCall, answered, bash, BG, MID, result } from "./workers.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = Date.parse("2026-11-29T10:00:00Z"); // test-only
const MIN = 60_000;
const beat = (o: Partial<Beat>): Beat => ({ v: 1, ts: NOW, ev: "tool", type: "coder", ...o });

describe("mcp status", () => {
  const statusText = async (key: string) => {
    const t = buildTools({ managerId: key, call: async () => ({}), loadConfig: () => ({}) as never });
    const r = (await handleMessage(t, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "status", arguments: {} } })) as { result: { content: { text: string }[] } };
    return r.result.content[0]!.text;
  };
  const status = async (key: string) => JSON.parse(await statusText(key)) as { workers: Record<string, unknown>[]; contextPct: number | null; more?: number; moreGoing?: number };
  test("500 past workers: a short answer with every running one, the last 10 ended and the rest counted", async () => {
    for (let i = 0; i < 500; i++) writeBeat(MID, `old${i}`, beat({ ev: "stop", ts: Date.now() - (i + 10) * MIN }));
    writeBeat(MID, "stuck", beat({ ts: Date.now() - 30 * MIN, tool: "Edit" }));
    writeBeat(MID, "busy", beat({ ts: Date.now() - MIN, tool: "mcp__server__".padEnd(100, "x") }));
    writeBeat(MID, "shell", beat({ ts: Date.now() - 3 * MIN, tool: "Bash", waitMs: 20 * MIN }));
    const text = await statusText(MID);
    expect(text.length).toBeLessThan(4000);
    const s = JSON.parse(text) as { workers: { id: string; lastTool: string | null }[]; more?: number; moreGoing?: number };
    expect(s.workers.map((w) => w.id)).toEqual(["busy", "shell", "stuck", ...Array.from({ length: 10 }, (_, i) => `old${i}`)]);
    expect(s.workers[0]!.lastTool).toHaveLength(40);
    expect(s.more).toBe(490);
    expect(s.moreGoing).toBeUndefined();
  });
  test("many still going: capped and counted, the stalled one stays", async () => {
    for (let i = 0; i < 100; i++) writeBeat(MID, `run${i}`, beat({ ts: Date.now() - MIN, tool: "Edit" }));
    writeBeat(MID, "stuck", beat({ ts: Date.now() - 30 * MIN, tool: "Edit" }));
    const s = await status(MID);
    expect(s.workers).toHaveLength(25);
    expect(s.workers.at(-1)!.id).toBe("stuck");
    expect(s.moreGoing).toBe(76);
    expect(s.more).toBeUndefined();
  });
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
  test("contextPct is the pct that noteContext wrote", async () => {
    const tp = join(process.env.HOME!, "t.jsonl");
    const usage = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 130_000 };
    writeFileSync(tp, `${JSON.stringify({ type: "user", pad: "x".repeat(GROWTH_BYTES + 10) })}\n${JSON.stringify({ type: "assistant", message: { model: "claude-sonnet-4-5", usage } })}\n`);
    noteContext({ session_id: MID, transcript_path: tp }, {});
    const t = buildTools({ managerId: MID, call: async () => ({}), loadConfig: () => ({}) as never });
    const r = (await handleMessage(t, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "status", arguments: {} } })) as { result: { content: { text: string }[] } };
    expect(JSON.parse(r.result.content[0]!.text).contextPct).toBe(65);
  });
});

describe("beat sweep", () => {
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
