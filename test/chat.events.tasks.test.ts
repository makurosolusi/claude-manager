import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { COMPACT_SUMMARY_MAX, COMPACT_TEXT, mapLine, newMapState, publicEvent, TASK_SUMMARY_MAX, type UiEvent } from "../src/host/chat.events.ts";

const HEAD = "This session is being continued from a previous conversation. ";
const FIXTURES = join(import.meta.dir, "fixtures", "stream-json");

/** A fixture's lines, cues dropped; each `wait_user` cue numbers the next turn's {{USER_UUID}} u-1, u-2, ... */
async function fixtureLines(name: string): Promise<unknown[]> {
  let turn = 0;
  return (await Bun.file(join(FIXTURES, `${name}.jsonl`)).text())
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .flatMap((m) => {
      if (m.__cue === "wait_user") turn++;
      return m.__cue ? [] : [JSON.parse(JSON.stringify(m).replaceAll("{{USER_UUID}}", `u-${turn}`))];
    });
}

async function fixtureEvents(name = "worker-tasks"): Promise<UiEvent[]> {
  const st = newMapState();
  return (await fixtureLines(name)).map((l) => mapLine(l, st)).filter((e): e is UiEvent => e !== null);
}

const ONE = { taskId: "a2768f008f6627d26", runId: "0mx0ixblm-939a20e6", toolUseId: "toolu_0191UHD43q4mzGJ8FkrBQiSu" }; // test-only
const TWO = { taskId: "a8b24c46f9ec3991a", runId: "0mx0ixggc-6555ae89", toolUseId: "toolu_019Zekc2snhUd4xCJyeBV4fU" }; // test-only
const REVIVED = { taskId: TWO.taskId, runId: "0mx0ixp0c-e42fbcb1", toolUseId: "toolu_01S5AZen7ASKEkDhukM4zpHF" }; // test-only

describe("mapLine: system/task_* (real 2.1.332 capture, PLAN/13 §2.3)", () => {
  test("every task phase maps with its run id; patch.status killed is stopped, completed stays completed", async () => {
    const tasks = (await fixtureEvents()).filter((e) => e.type === "task");
    expect(tasks).toEqual([
      { type: "task", phase: "started", ...ONE, agentId: ONE.taskId },
      { type: "task", phase: "progress", ...ONE },
      { type: "task", phase: "updated", taskId: ONE.taskId, runId: ONE.runId, status: "stopped" },
      { type: "task", phase: "notification", ...ONE, status: "stopped", summary: "sleeper one" },
      { type: "task", phase: "started", ...TWO, agentId: TWO.taskId },
      { type: "task", phase: "progress", ...TWO },
      { type: "task", phase: "updated", taskId: TWO.taskId, runId: TWO.runId, status: "stopped" },
      { type: "task", phase: "notification", ...TWO, status: "stopped", summary: "sleeper two" },
      { type: "task", phase: "started", ...REVIVED, agentId: TWO.taskId },
      { type: "task", phase: "updated", taskId: TWO.taskId, runId: REVIVED.runId, status: "completed" },
      { type: "task", phase: "notification", ...REVIVED, status: "completed", summary: "RESUMED" },
    ]);
  });

  test("statuses normalize to completed, failed or stopped; a non-final one is left out", () => {
    const status = (s: object) => (mapLine({ type: "system", subtype: "task_updated", task_id: "t", ...s }) as { status?: string }).status;
    expect(status({ patch: { status: "killed" } })).toBe("stopped");
    expect(status({ patch: { status: "failed" } })).toBe("failed");
    expect(status({ status: "error" })).toBe("failed");
    expect(status({ status: "completed", patch: { status: "killed" } })).toBe("completed"); // the top level wins
    expect(status({ patch: { status: "running" } })).toBeUndefined();
    expect(status({ patch: { end_time: 1 } })).toBeUndefined();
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

  test("results of turns a task notification triggered have no user message uuid", async () => {
    const ends = (await fixtureEvents()).filter((e) => e.type === "turn_end").map((e) => e.type === "turn_end" && e.userMessageUuid);
    expect(ends).toEqual(["u-1", null, "u-2", "u-3", null, "u-4", null]);
  });
});

describe("mapLine: worker events", () => {
  test("a subagent's tool_use carries agentId and toolUses with input; its tool_result carries the answered ids", async () => {
    const workers = (await fixtureEvents()).filter((e) => e.type === "worker");
    expect(workers.slice(0, 3)).toEqual([
      {
        type: "worker", parentToolUseId: ONE.toolUseId, kind: "assistant", agentId: ONE.taskId,
        toolUses: [{ id: "toolu_01GBeViu3s1qZVSLdRzYUC2E", name: "Bash", input: { command: "sleep 45", description: "Sleep for 45 seconds" } }],
      },
      { type: "worker", parentToolUseId: ONE.toolUseId, kind: "user", agentId: ONE.taskId, toolResults: ["toolu_01GBeViu3s1qZVSLdRzYUC2E"], toolErrors: ["toolu_01GBeViu3s1qZVSLdRzYUC2E"] },
      { type: "worker", parentToolUseId: ONE.toolUseId, kind: "user", agentId: ONE.taskId }, // "[Request interrupted by user]" after the stop
    ]);
    // The revived run's reply keeps the first Agent call as its parent; only its task_started names the SendMessage call.
    expect(workers.slice(-2)).toEqual([0, 1].map(() => ({ type: "worker", parentToolUseId: TWO.toolUseId, kind: "assistant", agentId: TWO.taskId })));
  });

  test("a subagent line without agent_id or tools stays the plain shape", () => {
    expect(mapLine({ type: "stream_event", parent_tool_use_id: "toolu_a1" })).toEqual({ type: "worker", parentToolUseId: "toolu_a1", kind: "stream_event" });
  });

  test("the manager's Agent tool_use and its async_launched result map as usual", async () => {
    const evs = await fixtureEvents();
    const call = evs.find((e) => e.type === "message" && e.toolUses.length);
    expect(call).toMatchObject({ toolUses: [{ id: ONE.toolUseId, name: "Agent", input: { run_in_background: true } }] });
    expect(evs.find((e) => e.type === "tool_result")).toMatchObject({ toolUseId: ONE.toolUseId, isError: false, preview: expect.stringContaining(`agentId: ${ONE.taskId}`) });
  });
});

describe("mapLine: /compact (real 2.1.332 capture, PLAN/13 §2.4)", () => {
  test("one compact row with a summary preview, the /compact user line, no raw XML, and contextPct from post_tokens", async () => {
    const evs = await fixtureEvents("compact");
    const compact = evs.filter((e) => e.type === "system");
    expect(compact).toEqual([
      { type: "system", kind: "compacting", text: "Compacting" },
      { type: "system", kind: "compact", text: COMPACT_TEXT, tidy: "00000000-0000-4000-8000-000000000917" },
      { type: "system", kind: "compact", text: COMPACT_TEXT, tidy: "00000000-0000-4000-8000-000000000917", summary: expect.stringContaining("This session is being continued") },
    ]);
    expect(evs.filter((e) => e.type === "notice")).toEqual([]);
    expect(evs.filter((e) => e.type === "user").map((e) => e.type === "user" && e.text)).toEqual(["Reply with only: ok", "/compact"]);
    expect(JSON.stringify(evs)).not.toContain("<local-command-stdout>");
    expect(JSON.stringify(evs)).not.toContain("<command-name>");
    const ends = evs.filter((e) => e.type === "turn_end");
    expect(ends.map((e) => e.type === "turn_end" && e.userMessageUuid)).toEqual(["u-1", "u-2"]);
    expect(ends[1]).toMatchObject({ contextPct: 0.1 }); // 1,378 post-compact tokens of the reported 1M window, not 0 from the zero usage
  });

  test("a /compact result without post_tokens leaves contextPct out; the summary preview is capped", () => {
    const st = newMapState();
    mapLine({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "auto" } }, st);
    const summary = mapLine({ type: "user", isSynthetic: true, message: { content: `${HEAD}${"s".repeat(COMPACT_SUMMARY_MAX)}` } }, st);
    expect(summary).toMatchObject({ type: "system", kind: "compact", summary: `${HEAD}${"s".repeat(COMPACT_SUMMARY_MAX)}`.slice(0, COMPACT_SUMMARY_MAX) + "…" });
    const end = mapLine({ type: "result", subtype: "success", local_command: "compact", usage: { input_tokens: 0, iterations: [] } }, st);
    expect(end).not.toHaveProperty("contextPct");
    expect(mapLine({ type: "user", isSynthetic: true, message: { content: "hook feedback" } }, st)).toEqual({ type: "notice", text: "hook feedback" }); // no open compaction
    expect(mapLine({ type: "user", isReplay: true, uuid: "u", message: { content: "<command-name>/model</command-name>\n<command-args>opus</command-args>" } })).toEqual({ type: "user", uuid: "u", text: "/model opus" });
    expect(mapLine({ type: "user", isReplay: true, message: { content: "<local-command-stderr>oops</local-command-stderr>" } })).toBeNull();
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

  test("a summary is told by its text: a synthetic CLI message before or after it is a normal row, not swallowed", () => {
    const st = newMapState();
    mapLine({ type: "system", subtype: "compact_boundary", compact_metadata: { post_tokens: 10 } }, st);
    const marked = "[claude-manager] Message sent with the command line by cli:\nAddendum: also check the logs";
    expect(mapLine({ type: "user", isSynthetic: true, message: { content: marked } }, st)).toEqual({ type: "notice", text: marked }); // before the summary
    expect(mapLine({ type: "user", isSynthetic: true, message: { content: `${HEAD}Summary: x` } }, st)).toMatchObject({ kind: "compact", summary: `${HEAD}Summary: x` });
    expect(mapLine({ type: "user", isSynthetic: true, isReplay: true, uuid: "u9", message: { content: marked } }, st)).toEqual({ type: "user", uuid: "u9", text: marked });
  });
});
