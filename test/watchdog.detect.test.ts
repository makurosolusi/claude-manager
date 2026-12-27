import { describe, expect, test } from "bun:test";
import { detect, newWatchState, normCmd, noteShellOutput, observe, stepsSinceProgress, type DetectCtx, type WatchState } from "../src/supervise/watchdog.detect.ts";
import { briefCapMs, cmdClass, expectedMs, longCmdMs } from "../src/supervise/watchdog.expect.ts";
import { HANG_NO_PROGRESS_MS, PSEUDO_TOKENS } from "../src/supervise/watchdog.rules.ts";
import type { TraceEvent } from "../src/supervise/worker.trace.ts";
import { MIN, T0 } from "./watchdog.fixture.ts";

let seq = 0;
const call = (at: number, cmd: string, o: Partial<{ name: string; edit: boolean; id: string; path: string }> = {}): TraceEvent =>
  ({ kind: "call", seq: seq++, id: o.id ?? `c${seq}`, name: o.name ?? "Bash", edit: o.edit ?? false, ts: at, ...(cmd ? { cmd } : {}), ...(o.path ? { path: o.path } : {}) });
const result = (id: string, at: number): TraceEvent => ({ kind: "result", id, isError: false, exit: 0, text: "ok", ts: at });
/** A finished call: the call and its result. */
const ran = (at: number, cmd: string): TraceEvent[] => {
  const c = call(at, cmd);
  return [c, result((c as { id: string }).id, at)];
};
/** Feeds events as one read that grew the transcript by one byte per event. */
function feed(s: WatchState, events: TraceEvent[], now: number): void {
  observe(s, { events, offset: s.offset + events.length + 1, seq: s.seq + events.length }, now);
}
const ctx = (now: number, o: Partial<DetectCtx> = {}): DetectCtx => ({ now, startedAt: T0, expectedMs: 45 * MIN, beat: "working", waiting: false, ...o });
const kinds = (s: WatchState, c: DetectCtx) => detect(s, c).map((f) => `${f.kind}${f.clear ? "!" : ""}`);

describe("expected time", () => {
  test("a declared plan beats `time cap:` in the brief, which beats the role default", () => {
    expect(expectedMs("coder")).toBe(45 * MIN);
    expect(expectedMs("Explore")).toBe(10 * MIN);
    expect(expectedMs("custom-role")).toBe(30 * MIN);
    expect(expectedMs("coder", "Goal: x. Time cap: 75 min.")).toBe(75 * MIN);
    expect(expectedMs("coder", "time cap: 1.5h")).toBe(90 * MIN);
    expect(expectedMs("coder", "time cap: 75 min", { expectedMs: 5 * MIN })).toBe(5 * MIN);
    expect(briefCapMs("no cap here")).toBeNull();
  });
  test("command classes: downloads 3m, tests and builds 5m, other 2m; a long command is 3x and at least 10 min", () => {
    expect(cmdClass("curl -LO https://example.test/big.iso")).toBe("download"); // test-only URL
    expect(cmdClass("bun test test/x.test.ts")).toBe("test");
    expect(cmdClass("ls -la")).toBe("other");
    expect(longCmdMs("wget x")).toBe(10 * MIN);
    expect(longCmdMs("bun run build")).toBe(15 * MIN);
    expect(longCmdMs("ls")).toBe(10 * MIN);
  });
});

describe("polling", () => {
  test("normCmd drops cd and sleep prefixes and collapses whitespace", () => {
    expect(normCmd("cd /x &&  sleep 30 && gh run view 123")).toBe("gh run view 123");
    expect(normCmd("sleep 1m; tail  -5 log")).toBe("tail -5 log");
  });
  test("the same command 4x in 10 min alerts, 6x is a clear case; an edit in the window clears it", () => {
    const s = newWatchState(T0);
    feed(s, [0, 1, 2, 3].map((i) => call(T0 + i * MIN, "sleep 30 && gh run view 123")), T0 + 4 * MIN);
    const f = detect(s, ctx(T0 + 4 * MIN));
    expect(f.map((x) => x.kind)).toEqual(["polling"]);
    expect(f[0]!.clear).toBe(false);
    expect(f[0]!.detail).toBe('polling "gh run view 123" ×4/10m');
    feed(s, [4, 5].map((i) => call(T0 + i * MIN, "gh run view 123")), T0 + 6 * MIN);
    expect(kinds(s, ctx(T0 + 6 * MIN))).toEqual(["polling!"]);
    feed(s, [call(T0 + 6.5 * MIN, "", { name: "Edit", edit: true, path: "/p/a.ts" })], T0 + 7 * MIN);
    expect(kinds(s, ctx(T0 + 7 * MIN))).toEqual([]);
  });
  /** Runs `cmds` half a minute apart and returns the polling findings' details. */
  const polled = (cmds: (string | TraceEvent)[]) => {
    const s = newWatchState(T0);
    const now = T0 + (cmds.length * MIN) / 2;
    feed(s, cmds.map((c, i) => (typeof c === "string" ? call(T0 + (i * MIN) / 2, c) : c)), now);
    return detect(s, ctx(now)).filter((f) => f.kind === "polling").map((f) => `${f.clear ? "!" : ""}${f.detail}`);
  };
  const br = (rest: string) => `claude-manager browser ${rest}`;
  test("pictures between other browser steps are different pictures", () => {
    const steps = ["shot", "click e1", "shot", "scroll down", "shot", "click e2", "shot", "set viewport 390 844", "shot", "click e3", "shot"];
    expect(polled(steps.map(br))).toEqual([]);
    expect(polled(steps.map((x) => `bun /repo/src/cli.ts browser --session x ${x}`))).toEqual([]);
  });
  test("looks with no other browser step between them still add up", () => {
    expect(polled(Array(6).fill(br("shot")))).toEqual([`!polling "${br("shot")}" ×6/10m`]);
    const snap = br("snapshot -i");
    const read = () => call(T0, "", { name: "Read" });
    expect(polled([snap, read(), "git status", snap, read(), snap, "git status", snap, snap, snap])).toEqual([`!polling "${snap}" ×6/10m`]);
    expect(polled(Array(4).fill(br("--session x shot")))).toEqual([`polling "${br("--session x shot")}" ×4/10m`]);
  });
  test("a browser click does not reset other commands or sleeps", () => {
    const run = "sleep 30 && gh run view 123";
    expect(polled([run, run, br("click e1"), run, run])).toEqual(['polling "gh run view 123" ×4/10m']);
  });
  test("calls older than the 10 min window do not count", () => {
    const s = newWatchState(T0);
    feed(s, [0, 1, 2, 3].map((i) => call(T0 + i * MIN, "gh pr checks")), T0 + 4 * MIN);
    expect(kinds(s, ctx(T0 + 12 * MIN, { beat: "working" })).filter((k) => k.startsWith("polling"))).toEqual([]);
  });
  test("three sleeps of 10 s or more alert; six output polls are a clear case", () => {
    const s = newWatchState(T0);
    feed(s, [call(T0, "sleep 60"), call(T0 + MIN, "sleep 30; ls"), call(T0 + 2 * MIN, "sleep 2m && pwd")], T0 + 3 * MIN);
    expect(detect(s, ctx(T0 + 3 * MIN))[0]!.detail).toBe("polling sleep ×3/10m");
    const t = newWatchState(T0);
    feed(t, [0, 1, 2, 3, 4, 5].map((i) => call(T0 + i * MIN, "", { name: "TaskOutput" })), T0 + 6 * MIN);
    expect(kinds(t, ctx(T0 + 6 * MIN))).toEqual(["polling!"]);
  });
});

describe("hang", () => {
  test("10 min without transcript growth is a hang; with a stalled beat it is a clear case", () => {
    const s = newWatchState(T0);
    feed(s, ran(T0, "ls"), T0);
    expect(kinds(s, ctx(T0 + 9 * MIN))).toEqual([]);
    expect(kinds(s, ctx(T0 + HANG_NO_PROGRESS_MS))).toEqual(["hang"]);
    expect(kinds(s, ctx(T0 + HANG_NO_PROGRESS_MS, { beat: "stalled" }))).toEqual(["hang!"]);
    expect(kinds(s, ctx(T0 + 6 * MIN, { beat: "stalled" }))).toEqual(["hang"]); // the beat alone alerts, as the stall tick did
  });
  test("never while shell-waiting, waiting on a live child, or blocked in a foreground Agent call", () => {
    const s = newWatchState(T0);
    feed(s, ran(T0, "ls"), T0);
    const late = T0 + 20 * MIN;
    expect(kinds(s, ctx(late, { beat: "waiting-shell" }))).toEqual([]);
    expect(kinds(s, ctx(late, { waiting: true }))).toEqual([]);
    feed(s, [call(T0 + MIN, "", { name: "Agent", id: "nested" })], T0 + MIN);
    expect(kinds(s, ctx(late + 5 * MIN))).toEqual([]);
    feed(s, [result("nested", late + 5 * MIN)], late + 5 * MIN);
    expect(kinds(s, ctx(late + 16 * MIN))).toEqual(["hang"]);
  });
});

describe("review fixes", () => {
  test("the first read sets the growth baseline to now, whatever the entries' age", () => {
    const s = newWatchState(T0);
    feed(s, ran(T0 - 180 * MIN, "ls"), T0);
    expect(kinds(s, ctx(T0 + 9 * MIN))).toEqual([]);
  });
  test("an open Monitor, TaskOutput, BashOutput or Web* call is a legitimate wait: no hang, so no hard stop", () => {
    for (const name of ["Monitor", "TaskOutput", "BashOutput", "WebFetch", "WebSearch"]) {
      const s = newWatchState(T0);
      feed(s, [call(T0, "", { name })], T0);
      expect(kinds(s, ctx(T0 + 30 * MIN, { beat: "stalled" })).filter((k) => k.startsWith("hang"))).toEqual([]);
    }
  });
  test("a background shell whose output still grows past its class expectation is a long command; once it stops growing it is not", () => {
    const s = newWatchState(T0);
    const c = call(T0, "wget https://example.test/big.iso", { id: "bg" }); // test-only URL
    feed(s, [c, { kind: "result", id: "bg", isError: false, exit: 0, text: "Command running in background with ID: b1x. Output is being written to: /t/tasks/b1x.output.", ts: T0 }], T0);
    expect([...s.shells.values()].map((x) => x.path)).toEqual(["/t/tasks/b1x.output"]);
    let size = 0;
    const grow = (now: number) => noteShellOutput(s, () => (size += 100), now);
    grow(T0 + 5 * MIN);
    expect(kinds(s, ctx(T0 + 5 * MIN))).toEqual([]);
    grow(T0 + 11 * MIN);
    const f = detect(s, ctx(T0 + 11 * MIN, { waiting: true }));
    expect(f.map((x) => x.detail)).toEqual(['long-cmd bg "wget https://example.test/big.iso" 11m']);
    expect(kinds(s, ctx(T0 + 14 * MIN, { waiting: true }))).toEqual([]); // no growth for 3 min: ended
    noteShellOutput(s, () => null, T0 + 15 * MIN);
    expect(s.shells.size).toBe(0);
  });
});

describe("overtime, long-cmd and pseudo-work", () => {
  test("past the expected time alerts; past 2x with no progress for 15 min is a clear case", () => {
    const s = newWatchState(T0);
    feed(s, ran(T0 + 40 * MIN, "bun test"), T0 + 40 * MIN);
    expect(kinds(s, ctx(T0 + 46 * MIN, { waiting: true }))).toEqual(["overtime"]);
    expect(kinds(s, ctx(T0 + 91 * MIN, { waiting: true }))).toEqual(["overtime!"]);
    expect(kinds(s, ctx(T0 + 91 * MIN, { waiting: true, expectedMs: null }))).toEqual([]);
  });
  test("an open Bash call past 3x its class (and 10 min) is a long command", () => {
    const s = newWatchState(T0);
    feed(s, [call(T0, "curl -O https://example.test/f", { id: "dl" })], T0); // test-only URL
    expect(kinds(s, ctx(T0 + 10 * MIN, { beat: "waiting-shell" }))).toEqual([]);
    const f = detect(s, ctx(T0 + 11 * MIN, { beat: "waiting-shell" }));
    expect(f.map((x) => x.kind)).toEqual(["long-cmd"]);
    expect(f[0]!.detail).toBe('long-cmd "curl -O https://example.test/f" 11m');
    feed(s, [result("dl", T0 + 12 * MIN)], T0 + 12 * MIN);
    expect(kinds(s, ctx(T0 + 12 * MIN))).toEqual([]);
  });
  test("work tokens past the threshold in 15 min with no progress are pseudo-work; each request counts once", () => {
    const s = newWatchState(T0);
    const big = PSEUDO_TOKENS / 2;
    feed(s, [
      { kind: "usage", id: "m1", work: big, model: null, ts: T0 + MIN },
      { kind: "usage", id: "m1", work: big, model: null, ts: T0 + MIN },
      { kind: "usage", id: "m2", work: big, model: null, ts: T0 + 2 * MIN },
    ], T0 + 2 * MIN);
    expect(kinds(s, ctx(T0 + 5 * MIN))).toEqual([]); // progress at T0 (start) is under 15 min old
    expect(kinds(s, ctx(T0 + 16 * MIN, { waiting: true }))).toEqual(["pseudo-work"]);
    expect(detect(s, ctx(T0 + 16 * MIN, { waiting: true }))[0]!.detail).toBe("pseudo-work: 300k tokens/15m, no progress"); // m1 once
  });
  test("stepsSinceProgress counts repeated calls and resets on a new command; text alone does not reset it", () => {
    const s = newWatchState(T0);
    feed(s, [...ran(T0, "ls"), ...ran(T0, "ls"), ...ran(T0, "ls")], T0);
    expect(stepsSinceProgress(s)).toBe(2);
    feed(s, [{ kind: "text", text: "Waited 30s", ts: T0 }, ...ran(T0, "ls")], T0);
    expect(stepsSinceProgress(s)).toBe(3);
    feed(s, ran(T0, "pwd"), T0);
    expect(stepsSinceProgress(s)).toBe(0);
  });
});
