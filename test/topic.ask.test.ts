import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mapLine, newMapState, type UiEvent } from "../src/host/chat.events.ts";
import { ASK_EVERY_MS, hasOpenRequest, namesTopic, NAME_IT, topicAsk } from "../src/host/topic.ask.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";

type Message = Extract<UiEvent, { type: "message" }>;

const note = (msgId: string, text: string, more: Partial<Message> = {}): Message => ({ type: "message", msgId, text, toolUses: [], ...more });
const call = (msgId: string, input: unknown, name = "Agent"): Message => note(msgId, "", { toolUses: [{ id: `t-${msgId}`, name, input }] });
const end: UiEvent = { type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: null };

function rig(open: () => boolean = () => true) {
  const lines: [string, string][] = [];
  const clock = { at: 1_000_000, asked: 0 };
  const ask = topicAsk({ openRequest: () => (clock.asked++, open()), alert: (id, text) => void lines.push([id, text]), now: () => clock.at });
  /** One whole turn of the chat. */
  const turn = (id: string, ...events: UiEvent[]) => [...events, end].forEach((e) => ask.see(id, e));
  return { ask, turn, lines, clock };
}

describe("asking for a note's topic", () => {
  test("a note without a topic brings one line, and at most one in 10 minutes", () => {
    const r = rig();
    r.turn("a", note("m1", "Working on it."));
    expect(r.lines).toEqual([["a", NAME_IT]]);
    r.clock.at += ASK_EVERY_MS - 60_000;
    r.turn("a", note("m2", "Still."));
    expect(r.lines).toHaveLength(1);
    expect(r.clock.asked).toBe(1); // the database only when a line would go
    r.clock.at += 60_000;
    r.turn("a", note("m3", "Still."));
    expect(r.lines).toHaveLength(2);
  });

  test("a named note brings none", () => {
    const named: Message[] = [
      note("m", "Done.", { marks: [{ at: 0, id: 3 }] }),
      note("m", "Yes.", { refs: ["ab12cd"] }),
      note("m", "On it.", { toolUses: [{ id: "1", name: "Agent", input: { prompt: "Task: T-12\nGo." } }] }),
    ];
    for (const ev of named) {
      const r = rig();
      r.turn("a", ev);
      expect(r.lines).toEqual([]);
    }
  });

  test("what a call must say to name a task", () => {
    expect(namesTopic(call("m", { description: "fix (parent: T-4)" }))).toBeTrue();
    expect(namesTopic(call("m", { message: "task: T-4" }))).toBeTrue();
    expect(namesTopic(call("m", { summary: "task: T-4" }))).toBeTrue();
    expect(namesTopic(call("m", { command: "ls", description: "T-4: list the files" }, "Bash"))).toBeTrue();
    expect(namesTopic(call("m", { message: "go on", summary: "T-4: go on" }, "SendMessage"))).toBeTrue();
    expect(namesTopic(call("m", { into: 4 }, "mcp__cm__request_file"))).toBeTrue();
    expect(namesTopic(call("m", { task: 4 }, "mcp__cm__request_decide"))).toBeTrue();
    expect(namesTopic(call("m", { task: 4 }, "Other"))).toBeFalse();
    expect(namesTopic(call("m", { ids: [4] }, "mcp__cm__tasks_close"))).toBeTrue();
    expect(namesTopic(call("m", { ids: [4] }, "mcp__cm__request_file"))).toBeTrue();
    expect(namesTopic(call("m", { ids: [] }, "mcp__cm__tasks_close"))).toBeFalse();
    expect(namesTopic(call("m", { ids: [4] }, "Other"))).toBeFalse();
    expect(namesTopic(call("m", { command: "task: T-4" }, "Bash"))).toBeFalse();
    expect(namesTopic(call("m", null))).toBeFalse();
  });

  test("no words, an error or a refusal bring none", () => {
    const r = rig();
    r.turn("a", call("m1", { command: "ls" }, "Bash"), note("m2", " \n "));
    r.turn("a", note("m3", "API Error: 500", { error: "unknown" }));
    r.turn("a", note("m4", "Prompt is too long"));
    expect(r.lines).toEqual([]);
  });

  test("without an open request nothing goes and the 10 minutes do not start", () => {
    let open = false;
    const r = rig(() => open);
    r.turn("a", note("m1", "Hi."));
    expect(r.lines).toEqual([]);
    open = true;
    r.turn("a", note("m2", "Hi."));
    expect(r.lines).toHaveLength(1);
  });

  test("each chat has its own 10 minutes, also over a restart", () => {
    const r = rig();
    r.turn("a", note("m1", "x"));
    r.turn("b", note("m2", "x"));
    expect(r.lines.map(([id]) => id)).toEqual(["a", "b"]);
    r.ask.drop("a");
    r.turn("a", note("m3", "x"));
    r.turn("b", note("m4", "x"));
    expect(r.lines).toHaveLength(2);
    r.clock.at += ASK_EVERY_MS;
    r.turn("a", note("m5", "x"));
    expect(r.lines.map(([id]) => id)).toEqual(["a", "b", "a"]);
  });

  test("a failing lookup reaches the caller's guard and leaves the watch working", () => {
    let fail = true;
    const r = rig(() => {
      if (fail) throw new Error("database is locked");
      return true;
    });
    r.ask.see("a", note("m1", "x"));
    expect(() => r.ask.see("a", note("m2", "y"))).toThrow("database is locked");
    fail = false;
    r.ask.see("a", end);
    expect(r.lines).toHaveLength(1);
  });

  test("calls that come in a later event of the same message still name it", () => {
    // Claude Code writes one line per block of a message, under one id.
    const st = newMapState();
    const line = (id: string, block: object) => mapLine({ type: "assistant", message: { id, role: "assistant", content: [block] } }, st)!;
    const r = rig();
    r.ask.see("a", line("msg_1", { type: "text", text: "Handing it off." }));
    expect(r.lines).toEqual([]);
    r.ask.see("a", line("msg_1", { type: "tool_use", id: "1", name: "Agent", input: { prompt: "Task: T-12" } }));
    r.ask.see("a", { type: "tool_result", toolUseId: "1", isError: false, preview: "" });
    r.ask.see("a", line("msg_2", { type: "text", text: "Waiting." }));
    r.ask.see("a", end);
    expect(r.lines).toHaveLength(1); // msg_2 only, judged at the turn's end
    expect(r.clock.asked).toBe(1);
  });

  test("a message is judged when the next one begins", () => {
    const r = rig();
    r.ask.see("a", note("m1", "x"));
    r.ask.see("a", call("m2", { command: "ls" }, "Bash"));
    expect(r.lines).toHaveLength(1);
  });

  test("a helper's line is no message of the manager", () => {
    const helper = mapLine({ type: "assistant", parent_tool_use_id: "toolu_1", message: { id: "m", content: [{ type: "text", text: "Report." }] } })!;
    expect(helper.type).toBe("worker");
    const r = rig();
    r.turn("a", helper);
    expect(r.lines).toEqual([]);
  });

  test("an open request is the owner's, of this chat, and not finished", () => {
    const db = openTasksDb(join(mkdtempSync(join(tmpdir(), "topic-")), "tasks.db"));
    try {
      const add = db.query("INSERT INTO tasks (project, cwd, scope, manager_id, title, status, kind, source, created_at, updated_at) VALUES ('p', '/p', 's', ?, 't', ?, ?, ?, 1, 1)");
      add.run("a", "done", "request", "owner");
      add.run("a", "cancelled", "request", "owner");
      add.run("a", "todo", "task", "owner");
      add.run("a", "todo", "request", "manager");
      add.run("b", "todo", "request", "owner");
      expect(hasOpenRequest(db, "a")).toBeFalse();
      expect(hasOpenRequest(db, "b")).toBeTrue();
    } finally {
      db.close();
    }
  });
});
