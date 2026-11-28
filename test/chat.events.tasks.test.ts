import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { mapLine, newMapState, publicEvent, TASK_SUMMARY_MAX, type UiEvent } from "../src/host/chat.events.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "stream-json", "worker-tasks.jsonl");

async function fixtureEvents(): Promise<UiEvent[]> {
  const st = newMapState();
  const lines = (await Bun.file(FIXTURE).text()).trim().split("\n").map((l) => JSON.parse(l));
  return lines.filter((l) => !l.__cue).map((l) => mapLine(l, st)).filter((e): e is UiEvent => e !== null);
}

describe("mapLine: system/task_* (synthetic fixture)", () => {
  test("each task phase maps with its ids, status and summary", async () => {
    const tasks = (await fixtureEvents()).filter((e) => e.type === "task");
    expect(tasks).toEqual([
      { type: "task", phase: "started", taskId: "agent1", toolUseId: "toolu_a1", agentId: "agent1" },
      { type: "task", phase: "progress", taskId: "agent1", toolUseId: "toolu_a1", summary: "Running git status" },
      { type: "task", phase: "updated", taskId: "agent1", status: "stopped" },
      { type: "task", phase: "notification", taskId: "agent1", toolUseId: "toolu_a1", status: "stopped", summary: "Stopped by request" },
    ]);
  });

  test("a task line without task_id is dropped as unknown; a long summary is capped", () => {
    const st = newMapState();
    expect(mapLine({ type: "system", subtype: "task_progress" }, st)).toBeNull();
    expect(st.unknown).toBe(1);
    const e = mapLine({ type: "system", subtype: "task_notification", task_id: "t", summary: "x".repeat(TASK_SUMMARY_MAX + 10) });
    expect(e).toMatchObject({ type: "task", summary: "x".repeat(TASK_SUMMARY_MAX) + "…" });
  });

  test("a task line that carries parent_tool_use_id is still a task event", () => {
    expect(mapLine({ type: "system", subtype: "task_started", task_id: "t2", parent_tool_use_id: "toolu_x" })).toMatchObject({ type: "task", taskId: "t2" });
  });
});

describe("mapLine: worker events", () => {
  test("a subagent's tool_use carries agentId and toolUses with input; its tool_result carries the answered ids", async () => {
    const workers = (await fixtureEvents()).filter((e) => e.type === "worker");
    expect(workers).toEqual([
      {
        type: "worker", parentToolUseId: "toolu_a1", kind: "assistant", agentId: "agent1",
        toolUses: [{ id: "toolu_w1", name: "Bash", input: { command: "git status" } }],
      },
      { type: "worker", parentToolUseId: "toolu_a1", kind: "user", agentId: "agent1", toolResults: ["toolu_w1"] },
    ]);
  });

  test("a subagent line without agent_id or tools stays the plain shape", () => {
    expect(mapLine({ type: "stream_event", parent_tool_use_id: "toolu_a1" })).toEqual({ type: "worker", parentToolUseId: "toolu_a1", kind: "stream_event" });
  });

  test("the manager's Agent tool_use and its async_launched result map as usual", async () => {
    const evs = await fixtureEvents();
    const call = evs.find((e) => e.type === "message" && e.toolUses.length);
    expect(call).toMatchObject({ toolUses: [{ id: "toolu_a1", name: "Agent", input: { run_in_background: true } }] });
    expect(evs.find((e) => e.type === "tool_result")).toMatchObject({ toolUseId: "toolu_a1", isError: false, preview: expect.stringContaining("agentId: agent1") });
  });
});

describe("publicEvent", () => {
  test("drops worker tool inputs and leaves the original untouched", () => {
    const ev: UiEvent = { type: "worker", parentToolUseId: "p", kind: "assistant", toolUses: [{ id: "t", name: "Bash", input: { command: "cat .env" } }] };
    expect(publicEvent(ev)).toEqual({ type: "worker", parentToolUseId: "p", kind: "assistant", toolUses: [{ id: "t", name: "Bash" }] });
    expect(JSON.stringify(publicEvent(ev))).not.toContain(".env");
    expect(ev.type === "worker" && ev.toolUses?.[0]?.input).toEqual({ command: "cat .env" });
  });

  test("other events pass through as the same object", () => {
    const msg: UiEvent = { type: "message", msgId: "m", text: "", toolUses: [{ id: "a", name: "Agent", input: { prompt: "p" } }] };
    expect(publicEvent(msg)).toBe(msg);
  });
});
