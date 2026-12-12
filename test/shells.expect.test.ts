import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { declaredMs, expectation, HISTORY_KEYS_MAX, HISTORY_MIN_MS, ShellHistory } from "../src/host/shells.expect.ts";
import { parseProgress, readTail, TAIL_MAX_BYTES } from "../src/host/shells.progress.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import { ShellTracker, shellState } from "../src/host/workers.shells.ts";
import { removeTempDir } from "./test.home.ts";

const MIN = 60_000;
/** A folder shaped like the CLI's tasks folder, under `dir`. */
const tasksDir = (dir: string) => {
  const d = join(dir, "claude-501", "proj", "sess", "tasks"); // test-only
  mkdirSync(d, { recursive: true });
  return d;
};
const none = () => new ShellHistory(null);

describe("expected duration", () => {
  test("a trailing # expect: comment wins, in s, m and h", () => {
    expect(declaredMs("bun test # expect: 20m")).toBe(20 * MIN);
    expect(declaredMs("sleep 5\nsleep 5 # expect: 90s  because slow")).toBe(90_000);
    expect(declaredMs("x # expect: 1.5h")).toBe(90 * MIN);
    expect(declaredMs("x # expect: 5m\nls")).toBeNull(); // only the last line
    expect(expectation("bun test # expect: 2m", 9 * MIN, none())).toEqual({ expectedMs: 2 * MIN, source: "declared" });
  });

  test("else the Bash timeout, else the command class", () => {
    expect(expectation("make all", 7 * MIN, none())).toEqual({ expectedMs: 7 * MIN, source: "declared" });
    expect(expectation("bun src/cli.ts eval run --quick", undefined, none())).toEqual({ expectedMs: 20 * MIN, source: "class" });
    expect(expectation("bun test test/a.test.ts", undefined, none())?.source).toBe("class");
    expect(expectation("bunx tsc --noEmit -p .", undefined, none())?.expectedMs).toBe(3 * MIN);
    expect(expectation("bun run build", undefined, none())?.expectedMs).toBe(5 * MIN);
    expect(expectation("bun install", undefined, none())?.expectedMs).toBe(3 * MIN);
    expect(expectation("tail -f app.log", undefined, none())).toBeNull();
  });

  test("history of the same normalized command refines the class once it has enough runs", () => {
    const h = none();
    const cmd = "bun src/cli.ts eval run --trials 3";
    h.record(cmd, 4 * MIN);
    h.record("bun src/cli.ts eval run --trials 8 # expect: 9m", 6 * MIN);
    expect(expectation(cmd, undefined, h)?.source).toBe("class"); // two runs: not enough
    h.record(cmd, 5 * MIN);
    h.record(cmd, 1000); // too short to count
    expect(expectation(cmd, undefined, h)).toEqual({ expectedMs: Math.round(5 * MIN * 1.5), source: "history" });
    expect(HISTORY_MIN_MS).toBeGreaterThan(1000);
  });

  test("history persists in its file and survives a bad file", () => {
    const dir = mkdtempSync(join(tmpdir(), "shells-hist-"));
    try {
      const file = join(dir, "h.json");
      const a = new ShellHistory(file);
      for (const ms of [60_000, 70_000, 80_000]) a.record("bun test", ms);
      expect(new ShellHistory(file).p50("bun test")).toBe(70_000);
      writeFileSync(file, "{not json");
      const logs: string[] = [];
      expect(new ShellHistory(file, (l) => logs.push(l)).p50("bun test")).toBeNull();
      expect(logs[0]).toContain("unreadable");
    } finally {
      removeTempDir(dir);
    }
  });
});

describe("progress line and tail", () => {
  test("the last [progress] line wins; eta and label are optional", () => {
    expect(parseProgress("a\n[progress] 1/40 eta 3000s one\n[progress] 7/40 eta 1080s coder trial 2\nnoise")).toEqual({ done: 7, total: 40, etaMs: 1_080_000, label: "coder trial 2" });
    expect(parseProgress("[progress] 3/4")).toEqual({ done: 3, total: 4 });
    expect(parseProgress("[progress] 3/4 no eta label")).toEqual({ done: 3, total: 4, label: "no eta label" });
    expect(parseProgress("progress 3/4\n[progress] x/4\n[progress] 1/0")).toBeUndefined();
  });

  test("readTail reads at most the cap from the end; a missing file is empty", () => {
    const dir = mkdtempSync(join(tmpdir(), "shells-tail-"));
    try {
      const f = join(dir, "t.output");
      writeFileSync(f, `${"a".repeat(TAIL_MAX_BYTES)}END`);
      const t = readTail(f, TAIL_MAX_BYTES);
      expect(t.text.length).toBe(TAIL_MAX_BYTES);
      expect(t.text.endsWith("END")).toBe(true);
      expect(t.size).toBe(TAIL_MAX_BYTES + 3);
      expect(readTail(join(dir, "none"), 10)).toEqual({ text: "", size: 0 });
    } finally {
      removeTempDir(dir);
    }
  });
});

const call = (id: string, input: Record<string, unknown>): UiEvent => ({ type: "message", msgId: "m", text: "", toolUses: [{ id, name: "Bash", input }] });
const started = (toolUseId: string): UiEvent & { type: "task" } => ({ type: "task", phase: "started", taskId: "sh1", toolUseId }) as never;
const launched = (path: string): UiEvent => ({ type: "tool_result", toolUseId: "b1", isError: false, preview: `Command running in background with ID: sh1. Output is being written to: ${path}. You will be notified.` });

describe("ShellTracker detail", () => {
  test("late at the expectation, very late at twice it", () => {
    expect(shellState(0, undefined)).toBe("ok");
    expect(shellState(9 * MIN, 10 * MIN)).toBe("ok");
    expect(shellState(10 * MIN, 10 * MIN)).toBe("late");
    expect(shellState(19 * MIN, 10 * MIN)).toBe("late");
    expect(shellState(20 * MIN, 10 * MIN)).toBe("very-late");
  });

  test("info carries the masked full command, why, expectation, state, progress and output file", () => {
    const dir = mkdtempSync(join(tmpdir(), "shells-info-"));
    try {
      const out = join(tasksDir(dir), "sh1.output");
      writeFileSync(out, "noise\n[progress] 7/40 eta 600s trial\n");
      const t = new ShellTracker(none);
      const cmd = `curl -H "Authorization: Bearer abcdef0123456789abcdef0123456789" x && ${"y".repeat(300)} # expect: 10m`;
      t.noteCall({ id: "b1", name: "Bash", input: { command: cmd, run_in_background: true, description: "fetch it", timeout: 99 } });
      t.noteResult(launched(out) as never);
      t.onTask(started("b1"), 1000);
      const at = (ms: number) => t.info(1000 + ms, 60 * MIN, { managerId: "m1", cwd: "/work" })[0]!;
      const i = at(11 * MIN);
      expect(i).toMatchObject({ taskId: "sh1", toolUseId: "b1", cwd: "/work", startedBy: "manager", managerId: "m1", why: "fetch it", startedAt: 1000, expectedMs: 10 * MIN, expectSource: "declared", state: "late", outputFile: out, progress: { done: 7, total: 40, etaMs: 600_000, label: "trial" } });
      expect(i.cmd).not.toContain("abcdef0123456789abcdef0123456789");
      expect(i.cmd.length).toBeGreaterThan(300);
      expect(at(21 * MIN).state).toBe("very-late");
      expect(t.list(1000, 60 * MIN)[0]?.cmd.length).toBe(120); // the board row keeps its short form
    } finally {
      removeTempDir(dir);
    }
  });

  test("tail is capped and masked; an unrelated or forged launch message gives no file", () => {
    const dir = mkdtempSync(join(tmpdir(), "shells-tail2-"));
    try {
      const out = join(tasksDir(dir), "sh1.output");
      writeFileSync(out, `${"x".repeat(TAIL_MAX_BYTES * 2)}\nTOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789\n`);
      const t = new ShellTracker(none);
      t.noteCall({ id: "b1", name: "Bash", input: { command: "x", run_in_background: true } });
      t.noteResult({ toolUseId: "b1", preview: `Command running in background with ID: sh1. Output is being written to: ${join(dir, "other.output")}.` });
      t.onTask(started("b1"), 0);
      expect(t.tail("sh1")).toEqual({ text: "", size: 0 });
      t.noteResult(launched(out) as never);
      const r = t.tail("sh1");
      expect(r.text.length).toBeLessThanOrEqual(TAIL_MAX_BYTES);
      expect(r.text).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
      expect(r.size).toBeGreaterThan(TAIL_MAX_BYTES * 2);
    } finally {
      removeTempDir(dir);
    }
  });

  test("a completed shell feeds history; a declared one and a short one do not", () => {
    const h = none();
    const t = new ShellTracker(() => h);
    for (let n = 0; n < 3; n++) {
      t.noteCall({ id: `b${n}`, name: "Bash", input: { command: "bun test", run_in_background: true } });
      t.onTask({ type: "task", phase: "started", taskId: `s${n}`, toolUseId: `b${n}` } as never, 0);
      t.onTask({ type: "task", phase: "notification", taskId: `s${n}`, status: "completed" } as never, 2 * MIN);
    }
    expect(h.p50("bun test")).toBe(2 * MIN);
    t.noteCall({ id: "q", name: "Bash", input: { command: "bun test # expect: 1m", run_in_background: true } });
    t.onTask({ type: "task", phase: "started", taskId: "q1", toolUseId: "q" } as never, 0);
    t.onTask({ type: "task", phase: "notification", taskId: "q1", status: "completed" } as never, 9 * MIN);
    expect(h.p50("bun test")).toBe(2 * MIN);
  });

  test("output paths are contained: forged results, .. escapes, links and other tools' results never reach the tail", () => {
    const dir = mkdtempSync(join(tmpdir(), "shells-forge-"));
    try {
      const tasks = tasksDir(dir);
      writeFileSync(join(dir, "s.output"), "SECRET OUTSIDE");
      writeFileSync(join(tasks, "s.output"), "inside");
      const msg = (p: string) => `Command running in background with ID: s. Output is being written to: ${p}.`;
      const tail = (call: boolean, id: string, p: string) => {
        const t = new ShellTracker(none);
        if (call) t.noteCall({ id: "b1", name: "Bash", input: { command: "x", run_in_background: true } });
        t.noteResult({ toolUseId: id, preview: msg(p) });
        t.onTask({ type: "task", phase: "started", taskId: "s" } as never, 0);
        return t.tail("s").text;
      };
      expect(tail(true, "b1", join(tasks, "s.output"))).toBe("inside");
      expect(tail(true, "b1", `${tasks}/../../../../s.output`)).toBe(""); // .. out of the tasks folder
      expect(tail(true, "b1", join(dir, "s.output"))).toBe(""); // not a tasks folder
      expect(tail(false, "b1", join(tasks, "s.output"))).toBe(""); // no noted background call
      expect(tail(true, "other", join(tasks, "s.output"))).toBe(""); // the result of another call
      symlinkSync(join(dir, "s.output"), join(tasks, "link-target"));
      const linkDir = join(dir, "claude-501", "proj", "sess2");
      mkdirSync(linkDir, { recursive: true });
      symlinkSync(join(dir), join(linkDir, "tasks")); // tasks folder that is a link out
      expect(tail(true, "b1", join(linkDir, "tasks", "s.output"))).toBe("");
      const fileLink = join(tasksDir(join(dir, "x")), "s.output");
      symlinkSync(join(dir, "s.output"), fileLink);
      expect(tail(true, "b1", fileLink)).toBe(""); // the file itself is a link
    } finally {
      removeTempDir(dir);
    }
  });

  test("history keys carry no secrets and their number is capped, least recent dropped", () => {
    const h = none();
    h.record("deploy API_KEY=sk_live_abcdefghijklmnopqrstuvwxyz0123456789 now", 60_000);
    expect(JSON.stringify([...Object.keys((h as unknown as { load(): object }).load())])).not.toContain("sk_live_abcdefghijklmnopqrstuvwxyz0123456789");
    for (let n = 0; n < HISTORY_KEYS_MAX + 5; n++) h.record(`job-${"x".repeat(n)}`, 60_000);
    const keys = Object.keys((h as unknown as { load(): Record<string, number[]> }).load());
    expect(keys.length).toBe(HISTORY_KEYS_MAX);
    expect(keys.some((k) => k.startsWith("deploy"))).toBe(false);
  });
});
