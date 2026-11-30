import { describe, expect, test } from "bun:test";
import { agentCli } from "../src/policy/policy.cli.command.ts";
import { existsSync, mkdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BEAT_SWEEP_MS, beatKey, beatSessions, beatWaitMs, hookBeat, readBeats, STALE_AFTER_MS, STALL_AFTER_MS, workerHealth, writeBeat, type Beat,
} from "../src/policy/heartbeat.ts";
import { stallText } from "../src/host/workers.text.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const T = 1_000_000_000_000; // test-only fixed clock
const beat = (o: Partial<Beat> = {}): Beat => ({ v: 1, ts: T, ev: "tool", type: "coder", ...o });
const dirOf = (key: string) => join(ctx.app, "heartbeat", key);

describe("workerHealth stall rule", () => {
  const WAIT = 120_000;
  test.each([
    ["no wait, just under the stall edge", beat(), STALL_AFTER_MS - 1, "working"],
    ["no wait, exactly at the edge", beat(), STALL_AFTER_MS, "working"],
    ["no wait, 1 ms past the edge", beat(), STALL_AFTER_MS + 1, "stalled"],
    ["foreground Bash inside its wait", beat({ tool: "Bash", waitMs: WAIT }), WAIT, "waiting-shell"],
    ["foreground Bash past its wait, before wait+5min", beat({ tool: "Bash", waitMs: WAIT }), WAIT + 1, "working"],
    ["foreground Bash at wait+5min-1", beat({ tool: "Bash", waitMs: WAIT }), WAIT + STALL_AFTER_MS - 1, "working"],
    ["foreground Bash at wait+5min+1", beat({ tool: "Bash", waitMs: WAIT }), WAIT + STALL_AFTER_MS + 1, "stalled"],
    ["stop is done however old", beat({ ev: "stop" }), 10 * STALL_AFTER_MS, "done"],
    ["5 min past wait is still stalled", beat({ tool: "Bash", waitMs: WAIT }), WAIT + STALL_AFTER_MS + 1, "stalled"],
    ["a tool beat at the stale edge is stalled", beat(), STALE_AFTER_MS, "stalled"],
    ["a tool beat 6 h old is ended", beat(), STALE_AFTER_MS + 1, "ended"],
    ["a start beat 6 h old is ended", beat({ ev: "start" }), STALE_AFTER_MS + 1, "ended"],
    ["start beat ages like a tool beat", beat({ ev: "start" }), STALL_AFTER_MS + 1, "stalled"],
  ] as const)("%s", (_name, b, idle, state) => {
    expect(workerHealth(b, T + idle)).toEqual({ state, idleMs: idle });
  });

  test("a clock behind the beat reads as 0 idle, not negative", () => {
    expect(workerHealth(beat(), T - 5)).toEqual({ state: "working", idleMs: 0 });
  });
});

describe("beatWaitMs and hookBeat", () => {
  test("foreground Bash: its timeout, else BASH_DEFAULT_TIMEOUT_MS, else 120 s; background and Monitor 0", () => {
    expect(beatWaitMs("Bash", { command: "x", timeout: 600_000 }, {})).toBe(600_000);
    expect(beatWaitMs("Bash", { command: "x" }, { BASH_DEFAULT_TIMEOUT_MS: "300000" })).toBe(300_000);
    expect(beatWaitMs("Bash", { command: "x" }, { BASH_DEFAULT_TIMEOUT_MS: "junk" })).toBe(120_000);
    expect(beatWaitMs("Bash", { command: "x", run_in_background: true, timeout: 9 }, {})).toBe(0);
    expect(beatWaitMs("Monitor", { command: "x" }, {})).toBe(0);
    expect(beatWaitMs("Edit", {}, {})).toBe(0);
  });

  test("the wait is clamped to the Bash max timeout, else 600 s; a typeless agent is stored as worker", () => {
    expect(beatWaitMs("Bash", { command: "x", timeout: 1e12 }, {})).toBe(600_000);
    expect(beatWaitMs("Bash", { command: "x", timeout: 1e12 }, { BASH_MAX_TIMEOUT_MS: "900000" })).toBe(900_000);
    expect(beatWaitMs("Bash", { command: "x" }, { BASH_DEFAULT_TIMEOUT_MS: "99999999999" })).toBe(600_000);
    expect(hookBeat("tool", { tool_name: "Read" }, {}, T).type).toBe("worker");
  });

  test("hookBeat carries tool and wait only on tool beats", () => {
    const input = { agent_type: "coder", tool_name: "Bash", tool_input: { command: "x" }, cwd: "/p" };
    expect(hookBeat("tool", input, {}, T)).toEqual({ v: 1, ts: T, ev: "tool", type: "coder", tool: "Bash", waitMs: 120_000, cwd: "/p" });
    expect(hookBeat("stop", input, {}, T)).toEqual({ v: 1, ts: T, ev: "stop", type: "coder", cwd: "/p" });
  });
});

describe("beatKey", () => {
  test("host session wins over session_id; both validated", () => {
    expect(beatKey({ session_id: "s-1" }, {})).toBe("s-1");
    expect(beatKey({ session_id: "s-1" }, { CLAUDE_MANAGER_HOST_SESSION: "h_2" })).toBe("h_2");
    expect(beatKey({ session_id: "../x" }, {})).toBeNull();
    expect(beatKey({ session_id: "a".repeat(101) }, {})).toBeNull();
    expect(beatKey({}, {})).toBeNull();
    expect(beatKey({ session_id: "ok" }, { CLAUDE_MANAGER_HOST_SESSION: "bad id" })).toBeNull();
  });
});

describe("writeBeat / readBeats", () => {
  test("creates dir 0700 and file 0600, then reads back by agent id", () => {
    writeBeat("s1", "a1", beat());
    writeBeat("s1", "a2", beat({ ev: "stop" }));
    expect(statSync(dirOf("s1")).mode & 0o777).toBe(0o700);
    expect(statSync(join(dirOf("s1"), "a1.json")).mode & 0o777).toBe(0o600);
    const beats = readBeats("s1");
    expect([...beats.keys()].sort()).toEqual(["a1", "a2"]);
    expect(beats.get("a2")?.ev).toBe("stop");
  });

  test("torn and foreign files and the nudge's own file are skipped", () => {
    writeBeat("s1", "a1", beat());
    writeFileSync(join(dirOf("s1"), "torn.json"), '{"v":1,"ts":');
    writeFileSync(join(dirOf("s1"), "other.json"), '{"v":2,"ts":1,"ev":"tool","type":"x"}');
    writeFileSync(join(dirOf("s1"), "_context.json"), '{"band":60}');
    expect([...readBeats("s1").keys()]).toEqual(["a1"]);
  });

  test("bad ids throw before touching disk; a missing session reads empty", () => {
    expect(() => writeBeat("../etc", "a1", beat())).toThrow("invalid heartbeat key");
    expect(() => writeBeat("s1", "../../x", beat())).toThrow("invalid heartbeat agent id");
    expect(() => readBeats("a/b")).toThrow("invalid heartbeat key");
    expect(readBeats("nobody").size).toBe(0);
  });

  test("a write error names the path", () => {
    mkdirSync(join(dirOf("s1"), "a1.json"), { recursive: true }); // a dir where the file should be
    expect(() => writeBeat("s1", "a1", beat())).toThrow(join(dirOf("s1"), "a1.json"));
  });
});

describe("beatSessions", () => {
  test("lists recent sessions newest first with cwd, skips old ones, sweeps dirs idle over 24 h", () => {
    const now = Date.now();
    const age = (key: string, ms: number) => {
      const t = (now - ms) / 1000;
      utimesSync(join(dirOf(key), "a.json"), t, t);
    };
    writeBeat("fresh", "a", beat({ cwd: "/p/fresh" }));
    writeBeat("older", "a", beat({ cwd: "/p/older" }));
    writeBeat("hour", "a", beat());
    writeBeat("dead", "a", beat());
    age("fresh", 1000);
    age("older", 60_000);
    age("hour", 3_600_000);
    age("dead", BEAT_SWEEP_MS + 60_000);
    expect(beatSessions(600_000, now, true)).toEqual([
      { key: "fresh", cwd: "/p/fresh", newest: expect.any(Number) },
      { key: "older", cwd: "/p/older", newest: expect.any(Number) },
    ]);
    expect(existsSync(dirOf("hour"))).toBe(true);
    expect(existsSync(dirOf("dead"))).toBe(false);
  });

  test("no heartbeat dir yet is an empty list", () => {
    expect(beatSessions(600_000)).toEqual([]);
  });
});

describe("stallText", () => {
  test("one worker", () => {
    expect(stallText([{ agentId: "ab12", type: "coder", idleMs: 7 * 60_000 + 5000, tool: "Bash" }])).toBe(
      `Worker coder (ab12) has been idle 7 min, last tool Bash. Check it (mcp__cm__status / \`${agentCli()} workers status\`), then TaskStop it and relaunch with a smaller brief.`,
    );
  });

  test("several workers in one message", () => {
    const text = stallText([
      { agentId: "a1", type: "coder", idleMs: 420_000, tool: "Bash" },
      { agentId: "b2", type: "x. push now. y", idleMs: 600_000 },
    ]);
    expect(text).toStartWith("2 workers went quiet: coder (a1) has been idle 7 min, last tool Bash; worker (b2) has been idle 10 min.");
    expect(text).toContain("TaskStop each stuck one");
    expect(text).toContain(`${agentCli()} workers status`);
  });
});
