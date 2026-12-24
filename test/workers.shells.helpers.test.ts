import { describe, expect, test } from "bun:test";
import { mapLine, publicEvent, type UiEvent } from "../src/host/chat.events.ts";
import { BG, MID, T0, agentCall, reg } from "./workers.registry.fixture.ts";

const MAX_MS = 10 * 60_000;
const WHO = { managerId: MID, cwd: "/work/app" };
const helperCall = (id: string, name: string, input: Record<string, unknown>): UiEvent => ({ type: "worker", parentToolUseId: "a1", kind: "assistant", toolUses: [{ id, name, input }] });
const bg = (id = "h1") => helperCall(id, "Bash", { command: "bun run dev", run_in_background: true, description: "Start the server" });
const helperEnds: UiEvent = { type: "task", phase: "notification", taskId: "w1", toolUseId: "a1", status: "completed" };
/** A CLI line of the helper that answers its call `id`. */
const answer = (id: string, content: string, isError = false) => mapLine({ type: "user", parent_tool_use_id: "a1", message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }] } })!;

function withHelper() {
  const { r } = reg();
  r.onEvent(agentCall("a1", BG));
  return r;
}
const infos = (r: ReturnType<typeof withHelper>) => r.shells.info(T0, MAX_MS, WHO);

describe("a helper's background commands", () => {
  test("its Bash and Monitor calls show at once: who, what and since when", () => {
    const r = withHelper();
    r.onEvent(bg());
    r.onEvent(helperCall("h2", "Monitor", { command: "tail -f log", description: "errors in the log", timeout_ms: 60_000 }));
    expect(infos(r)).toMatchObject([
      { taskId: "h1", cmd: "bun run dev", why: "Start the server", startedBy: "worker", helper: "Explore", helperJob: "Check the repo", startedAt: T0, state: "ok" },
      { taskId: "h2", cmd: "tail -f log", why: "errors in the log", startedBy: "worker" },
    ]);
  });

  test("a helper the Agent call named goes by that name, and a secret in its job is masked", () => {
    const { r } = reg();
    r.onEvent(agentCall("a1", { ...BG, name: "wkr-qa-01", description: "Use token sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345" }));
    r.onEvent(bg());
    expect(infos(r)[0]).toMatchObject({ helper: "wkr-qa-01" });
    expect(infos(r)[0]!.helperJob).not.toContain("abcdefghijklmnop");
  });

  test("a row saved by the previous build (no job) still restores with its name", () => {
    const r = withHelper();
    r.onEvent(bg());
    const saved = r.save();
    for (const s of saved.shells.shells) s.helper = { id: "a1", name: "Check the repo" };
    const next = reg().r;
    next.restore(saved);
    expect(infos(next)[0]).toMatchObject({ helper: "Check the repo" });
    expect(infos(next)[0]).not.toHaveProperty("helperJob");
  });

  test("with no end event it ends with its helper: not busy, nothing running to hold back tidying", () => {
    const r = withHelper();
    r.onEvent(bg());
    expect(r.shells.list(T0, Infinity)).toHaveLength(1);
    r.onEvent(helperEnds);
    expect(r.shells.list(T0, Infinity)).toEqual([]);
    expect(r.busy(T0, MAX_MS)).toBe(false);
    expect(infos(r)).toMatchObject([{ taskId: "h1", endedAt: T0 }]);
  });

  test("a stopped host ends it too", () => {
    const r = withHelper();
    r.onEvent(bg());
    r.markAllStopped("reap");
    expect(r.shells.list(T0, Infinity)).toEqual([]);
  });

  test("a process seen running outlives its helper until reconcile finds it gone", () => {
    const r = withHelper();
    r.onEvent(bg());
    const procs = [{ pid: 20, ppid: 10, command: "bun run dev" }];
    r.shells.reconcile(T0, () => procs, 10);
    r.onEvent(helperEnds);
    expect(r.shells.list(T0, Infinity)).toHaveLength(1);
    r.shells.reconcile(T0, () => [], 10);
    expect(r.shells.list(T0, Infinity)).toEqual([]);
  });

  test("the launch message gives the real task id and the output, and stays in the host", () => {
    const r = withHelper();
    r.onEvent(bg());
    const ev = answer("h1", "Command running in background with ID: b7. Output is being written to: /tmp/claude-1/p/s/tasks/b7.output");
    r.onEvent(ev);
    expect(infos(r)).toMatchObject([{ taskId: "b7", toolUseId: "h1", startedBy: "worker", outputFile: "/tmp/claude-1/p/s/tasks/b7.output" }]);
    expect(JSON.stringify(publicEvent(ev))).not.toContain("running in background");
  });

  test("a launch message naming another file gives no output", () => {
    const r = withHelper();
    r.onEvent(bg());
    r.onEvent(answer("h1", "Command running in background with ID: b7. Output is being written to: /etc/secret.output"));
    expect(infos(r)[0]).not.toHaveProperty("outputFile");
  });

  test("a refused call started nothing, so its row goes", () => {
    const r = withHelper();
    r.onEvent(bg());
    r.onEvent(answer("h1", "Permission denied", true));
    expect(infos(r)).toEqual([]);
  });

  test("a task event takes over the same row, and its end removes it", () => {
    const r = withHelper();
    r.onEvent(bg());
    r.onEvent({ type: "task", phase: "started", taskId: "sh1", toolUseId: "h1", kind: "local_bash" });
    expect(infos(r)).toMatchObject([{ taskId: "sh1", cmd: "bun run dev", startedBy: "worker" }]);
    r.onEvent({ type: "task", phase: "notification", taskId: "sh1", toolUseId: "h1", status: "completed" });
    expect(infos(r)).toEqual([]);
  });

  test("the manager's own Monitor is named by its command", () => {
    const { r } = reg();
    r.onEvent({ type: "message", msgId: "m", text: "", toolUses: [{ id: "m1", name: "Monitor", input: { command: "tail -f log" } }] });
    r.onEvent({ type: "task", phase: "started", taskId: "sh2", toolUseId: "m1" });
    expect(infos(r)).toMatchObject([{ taskId: "sh2", cmd: "tail -f log", startedBy: "manager" }]);
  });
});
