import { describe, expect, test } from "bun:test";
import type { UiEvent } from "../src/host/chat.events.ts";
import { SHELL_CMD_MAX, ShellTracker } from "../src/host/workers.shells.ts";
import { T0, reg } from "./workers.registry.fixture.ts";

const MAX_MS = 10 * 60_000;
const bashCall = (id: string, input: Record<string, unknown>): UiEvent => ({ type: "message", msgId: "m", text: "", toolUses: [{ id, name: "Bash", input }] });
const task = (phase: "started" | "progress", o: Record<string, unknown> = {}): UiEvent => ({ type: "task", phase, taskId: "sh1", ...o }) as UiEvent;
const ended = (status: "completed" | "failed" | "stopped"): UiEvent => ({ type: "task", phase: "notification", taskId: "sh1", status });

describe("background shells (registry)", () => {
  test("a run_in_background Bash call and its task event give the command; no worker appears", () => {
    const { r } = reg();
    r.onEvent(bashCall("b1", { command: "bun test --watch", run_in_background: true }));
    r.onEvent(task("started", { toolUseId: "b1", description: "other text", kind: "local_bash" }));
    expect(r.shells.list(T0, MAX_MS)).toEqual([{ taskId: "sh1", cmd: "bun test --watch", startedAt: T0 }]);
    expect(r.list()).toEqual([]);
  });

  test("without a linked call the event's description, then its summary, then the task id names it", () => {
    const { r } = reg();
    r.onEvent(task("started", { description: "sleep 30" }));
    expect(r.shells.list(T0, MAX_MS)[0]?.cmd).toBe("sleep 30");
    const b = reg().r;
    b.onEvent(task("started", { summary: "from the summary" }));
    expect(b.shells.list(T0, MAX_MS)[0]?.cmd).toBe("from the summary");
    const c = reg().r;
    c.onEvent(task("started"));
    expect(c.shells.list(T0, MAX_MS)[0]?.cmd).toBe("sh1");
  });

  test("a foreground Bash call is not remembered as a shell command", () => {
    const { r } = reg();
    r.onEvent(bashCall("b1", { command: "ls", run_in_background: false }));
    r.onEvent(task("started", { toolUseId: "b1" }));
    expect(r.shells.list(T0, MAX_MS)[0]?.cmd).toBe("sh1");
  });

  test("a final status removes the shell; progress keeps the command and the first start time", () => {
    const { r } = reg();
    r.onEvent(bashCall("b1", { command: "npm run dev", run_in_background: true }));
    r.onEvent(task("started", { toolUseId: "b1" }));
    r.onEvent(task("progress"));
    expect(r.shells.list(T0, MAX_MS)).toEqual([{ taskId: "sh1", cmd: "npm run dev", startedAt: T0 }]);
    r.onEvent(ended("completed"));
    expect(r.shells.list(T0, MAX_MS)).toEqual([]);
  });

  test("busy() is unchanged: a shell counts within the window and not past it, and its end clears it", () => {
    const { r } = reg();
    expect(r.busy(T0, MAX_MS)).toBe(false);
    r.onEvent(task("started", { toolUseId: "x" }));
    expect(r.busy(T0 + MAX_MS - 1, MAX_MS)).toBe(true);
    expect(r.busy(T0 + MAX_MS, MAX_MS)).toBe(false);
    r.onEvent(ended("failed"));
    expect(r.busy(T0, MAX_MS)).toBe(false);
  });
});

describe("ShellTracker", () => {
  test("a long command is cut to SHELL_CMD_MAX and only shells within the window are listed", () => {
    const t = new ShellTracker();
    t.noteCall({ id: "b1", name: "Bash", input: { command: "x".repeat(500), run_in_background: true } });
    t.onTask({ type: "task", phase: "started", taskId: "s", toolUseId: "b1" }, 1000);
    expect(t.list(1000, MAX_MS)[0]?.cmd).toHaveLength(SHELL_CMD_MAX);
    expect(t.list(1000 + MAX_MS, MAX_MS)).toEqual([]);
  });

  test("remembered calls are bounded, oldest first", () => {
    const t = new ShellTracker();
    for (let i = 0; i < 60; i++) t.noteCall({ id: `b${i}`, name: "Bash", input: { command: `cmd${i}`, run_in_background: true } });
    t.onTask({ type: "task", phase: "started", taskId: "old", toolUseId: "b0" }, 1);
    t.onTask({ type: "task", phase: "started", taskId: "new", toolUseId: "b59" }, 1);
    expect(t.list(1, MAX_MS).map((s) => s.cmd)).toEqual(["old", "cmd59"]);
  });
});
