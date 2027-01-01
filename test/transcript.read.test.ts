import { describe, expect, test } from "bun:test";
import { appendFileSync, closeSync, mkdirSync, openSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHUNK_BYTES, findTranscript, lastLineEnd, MAX_PAGE_LIMIT, readPage, toMessage } from "../src/managers/transcript.read.ts";
import { tasksNamed } from "../src/managers/call.tasks.ts";
import { toolLine } from "../src/web/lib/chat.tool.line.ts";
import { useTempHome } from "./test.home.ts";

const ID = "4b0cf840-1111-4222-8333-444455556666"; // test-only synthetic session id
const home = useTempHome();

const user = (n: number, text = `question ${n}`) => JSON.stringify({ type: "user", uuid: `u${n}`, timestamp: "2026-11-28T10:00:00Z", message: { role: "user", content: text } });
const asst = (n: number, text: string) =>
  JSON.stringify({ type: "assistant", uuid: `a${n}`, message: { model: "m", content: [{ type: "text", text }, { type: "tool_use", id: "t", name: "Read", input: {} }] } });

function writeTranscript(lines: string[], project = "-tmp-proj"): string {
  const dir = join(home.claude, "projects", project);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${ID}.jsonl`);
  writeFileSync(path, lines.map((l) => `${l}\n`).join(""));
  return path;
}

function pageAll(path: string, limit: number) {
  const ids: string[] = [];
  let before: number | null | undefined;
  let skipped = 0;
  do {
    const p = readPage(path, { before, limit, showUserText: true });
    ids.unshift(...p.items.map((i) => i.id));
    skipped += p.skipped;
    before = p.before;
  } while (before !== null);
  return { ids, skipped };
}

describe("findTranscript", () => {
  test("rejects ids that are not UUIDs, including path tricks", () => {
    for (const bad of ["", "../../etc/passwd", `${ID}/../x`, "abc", `${ID}.jsonl`, ID.replace("4b0c", "zzzz")]) expect(findTranscript(bad)).toBeNull();
  });
  test("finds the transcript under any project dir, null when absent or no projects dir", () => {
    expect(findTranscript(ID)).toBeNull();
    const path = writeTranscript([user(1)]);
    expect(findTranscript(ID)).toBe(path);
  });
});

test("a note's task markers come off, and its calls say which task they are for", () => {
  const use = (id: string, name: string, input: object) => ({ type: "tool_use", id, name, input });
  const content = [
    { type: "text", text: "[T-5] one" },
    { type: "text", text: "## [T-6] two" },
    use("a1", "Agent", { description: "fix", prompt: "task: T-7\nparent: T-1" }),
    use("s1", "TaskCreate", { subject: "x", description: "parent: T-8" }),
    use("s2", "mcp__claude-manager__request_file", { ids: [1], action: "merge", into: 9 }),
    use("s3", "Bash", { command: "echo task: T-3" }),
  ];
  const m = toMessage({ type: "assistant", uuid: "a1", message: { model: "m", content } }, 0, true)!;
  expect(m.text).toBe("one\n## two");
  expect(m.marks).toEqual([{ at: 0, id: 5 }, { at: 4, id: 6 }]);
  expect(m.agents!.map((a) => a.task)).toEqual([7]);
  expect(m.steps!.map((s) => s.task)).toEqual([8, 9, undefined]);
});

test("a call names the task its description begins with, else the one its brief gives", () => {
  const named = (description: string, prompt?: string) => tasksNamed(prompt === undefined ? "Bash" : "Agent", { description, prompt });
  expect(named("T-12: run the tests")).toEqual([12]);
  expect(named("T-12 A: the listener", "Task: #7")).toEqual([12]);
  expect(named("T-12, T-13: install both")).toEqual([12, 13]);
  // A step's own list number says nothing here; the number behind it does.
  expect(named("the listener", "Task: #7 (task: T-12)")).toEqual([12]);
  expect(named("the listener", "- **Task:** #7 (parent T-12)")).toEqual([12]);
  expect(named("the listener", "Task: #7 (T-12, a step of T-9)")).toEqual([12]);
  expect(named("the listener", "Task: #7 (the 3rd try)\nIt follows T-9.")).toEqual([]);
  // Words in the middle, or a quoted line, are not a label.
  expect(named("look at T-12")).toEqual([]);
  expect(named("the listener", "Goal: as in T-12")).toEqual([]);
});

test("a reloaded chat keeps which message a text answers, and every task a call names", () => {
  const use = (id: string, name: string, input: object) => ({ type: "tool_use", id, name, input });
  const content = [
    { type: "text", text: "[re:a1b2c3] yes" },
    use("s1", "mcp__claude-manager__tasks_close", { ids: [4, 6, 4, "7"] }),
    use("s2", "mcp__claude-manager__proof_share", { task: 5 }),
    use("s3", "Bash", { task: 5, ids: [1, 2] }),
  ];
  const m = toMessage({ type: "assistant", uuid: "a1", message: { model: "m", content } }, 0, true)!;
  expect(m.refs).toEqual(["a1b2c3"]);
  expect(m.steps!.map((s) => [s.task, s.tasks])).toEqual([[4, [4, 6]], [5, undefined], [undefined, undefined]]);
});

describe("after a compaction", () => {
  const SUMMARY = `This session is being continued from a previous conversation that ran out of context. ${"made up detail ".repeat(60)}`;
  const row = (uuid: string, content: string, more: object = {}) => JSON.stringify({ type: "user", uuid, message: { role: "user", content }, ...more });
  // The rows Claude Code writes, in its order, with made-up content.
  const compaction = (n: number, marked = true) => [
    JSON.stringify({ type: "system", subtype: "compact_boundary", uuid: `b${n}` }),
    row(`s${n}`, SUMMARY, { parentUuid: `b${n}`, ...(marked ? { isCompactSummary: true, isVisibleInTranscriptOnly: true } : {}) }),
    row(`v${n}`, "<local-command-caveat>made up</local-command-caveat>", { isMeta: true }),
    row(`c${n}`, "<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>"),
    row(`o${n}`, "<local-command-stdout>Compacted </local-command-stdout>"),
    row(`e${n}`, "<local-command-stderr>made up</local-command-stderr>"),
  ];
  const seen = (path: string, showUserText = true) => readPage(path, { showUserText }).items.map((m) => [m.role, m.text, m.tidy]);

  test("the summary is one notice keyed by its boundary, never the owner's words; command rows read as the live chat has them", () => {
    for (const marked of [true, false]) {
      const path = writeTranscript([user(1), ...compaction(1, marked)]);
      expect(seen(path)).toEqual([["user", "question 1", undefined], ["notice", "Context compacted", "b1"], ["user", "/compact", undefined]]);
      const notice = readPage(path, { showUserText: true }).items[1]!;
      expect(notice).toMatchObject({ system: "compact", summary: `${SUMMARY.slice(0, 500)}…` });
    }
  });

  test("two compactions are two notices", () => {
    const path = writeTranscript([...compaction(1), ...compaction(2)]);
    expect(readPage(path, { showUserText: true }).items.filter((m) => m.role === "notice").map((m) => m.tidy)).toEqual(["b1", "b2"]);
  });

  test("a message that only quotes the summary's first sentence stays his", () => {
    const text = 'What is "This session is being continued from a previous conversation"?';
    expect(seen(writeTranscript([row("u1", text)]))).toEqual([["user", text, undefined]]);
  });

  test("no summary or command text when user text is not shown", () => {
    const items = readPage(writeTranscript(compaction(1)), { showUserText: false }).items;
    expect(items.map((m) => [m.role, m.text])).toEqual([["notice", "Context compacted"], ["user", ""]]);
    expect(JSON.stringify(items)).not.toContain("made up");
  });
});

describe("readPage", () => {
  test("pages across 64 KiB chunk boundaries with multi-byte text and a line larger than a chunk", () => {
    const lines: string[] = [];
    for (let i = 0; i < 300; i++) lines.push(i % 2 ? asst(i, `réponse ${i} ${"é".repeat(900)}`) : user(i, `日本語 ${i} ${"x".repeat(700)}`));
    lines.splice(150, 0, user(1000, "big ".repeat(CHUNK_BYTES))); // one line of 256 KiB
    const path = writeTranscript(lines);
    const expected = lines.map((l) => JSON.parse(l).uuid);
    for (const limit of [1, 7, 50]) {
      const { ids, skipped } = pageAll(path, limit);
      expect(ids).toEqual(expected);
      expect(skipped).toBe(0);
    }
    const first = readPage(path, { limit: 50, showUserText: true });
    expect(first.items).toHaveLength(50);
    expect(first.items.at(-1)!.id).toBe("a299");
    expect(first.items.find((i) => i.role === "assistant")!.tools).toEqual(["Read"]);
  });

  test("limit is capped at the maximum page size", () => {
    const path = writeTranscript(Array.from({ length: MAX_PAGE_LIMIT + 10 }, (_, i) => user(i)));
    expect(readPage(path, { limit: 9999, showUserText: true }).items).toHaveLength(MAX_PAGE_LIMIT);
  });

  test("cursor stays valid after the file is appended", () => {
    const path = writeTranscript(Array.from({ length: 20 }, (_, i) => user(i)));
    const p1 = readPage(path, { limit: 5, showUserText: true });
    expect(p1.items.map((i) => i.id)).toEqual(["u15", "u16", "u17", "u18", "u19"]);
    appendFileSync(path, `${user(20)}\n${user(21)}\n`);
    const p2 = readPage(path, { before: p1.before, limit: 5, showUserText: true });
    expect(p2.items.map((i) => i.id)).toEqual(["u10", "u11", "u12", "u13", "u14"]);
    expect(readPage(path, { limit: 2, showUserText: true }).items.map((i) => i.id)).toEqual(["u20", "u21"]);
  });

  test("a line still being written is left for the next fetch", () => {
    const path = writeTranscript([user(1), user(2)]);
    appendFileSync(path, user(3).slice(0, 20)); // no newline, cut mid-JSON
    expect(readPage(path, { showUserText: true }).items.map((i) => i.id)).toEqual(["u1", "u2"]);
  });

  test("a partial last line longer than several chunks, or a file with no newline at all, is found chunk by chunk", () => {
    const path = writeTranscript([user(1), user(2)]);
    const head = Bun.file(path).size;
    appendFileSync(path, `{"type":"user","uuid":"u3","message":{"content":"${"z".repeat(CHUNK_BYTES * 3 + 17)}`);
    const fd = openSync(path, "r");
    try {
      expect(lastLineEnd(fd, statSync(path).size)).toBe(head);
      expect(lastLineEnd(fd, head)).toBe(head); // already at a line end
      expect(lastLineEnd(fd, 5)).toBe(0); // no newline before offset 5
    } finally {
      closeSync(fd);
    }
    expect(readPage(path, { showUserText: true }).items.map((i) => i.id)).toEqual(["u1", "u2"]);
    const none = writeTranscript([], "-tmp-none");
    writeFileSync(none, "x".repeat(CHUNK_BYTES * 2));
    expect(readPage(none, { showUserText: true })).toEqual({ items: [], before: null, skipped: 0 });
  });

  test("tool-result lines are skipped before JSON.parse; the key inside a message's text is not mistaken for one", () => {
    const result = JSON.stringify({ type: "user", uuid: "r1", toolUseResult: { stdout: "x".repeat(1000) }, message: { content: "looks like text" } });
    const quoted = user(2, 'he wrote "toolUseResult": in a prompt');
    const path = writeTranscript([user(1), result, quoted]);
    const parse = JSON.parse;
    let parsed = 0;
    JSON.parse = ((...a: Parameters<typeof JSON.parse>) => (parsed++, parse(...a))) as typeof JSON.parse;
    let p: ReturnType<typeof readPage>;
    try {
      p = readPage(path, { showUserText: true });
    } finally {
      JSON.parse = parse;
    }
    expect(p.items.map((i) => i.id)).toEqual(["u1", "u2"]);
    expect(p.items[1]!.text).toBe('he wrote "toolUseResult": in a prompt');
    expect(p.skipped).toBe(1);
    expect(parsed).toBe(2); // the tool result was never parsed
  });

  test("unknown entry types, meta, tool results, sidechains and bad JSON are skipped and counted", () => {
    const toolResult = JSON.stringify({ type: "user", uuid: "r1", message: { content: [{ type: "tool_result", content: "x" }] } });
    const meta = JSON.stringify({ type: "user", uuid: "m1", isMeta: true, message: { content: "hidden" } });
    const side = JSON.stringify({ type: "assistant", uuid: "s1", isSidechain: true, message: { content: [{ type: "text", text: "sub" }] } });
    const path = writeTranscript([user(1), '{"type":"file-history-snapshot"}', "not json {", toolResult, meta, side, '{"type":"future-thing","x":1}', asst(2, "done")]);
    const p = readPage(path, { showUserText: true });
    expect(p.items.map((i) => i.id)).toEqual(["u1", "a2"]);
    expect(p.skipped).toBe(6);
    expect(p.before).toBeNull();
  });

  test("hides user text when showUserText is false, matching storePromptText", () => {
    const path = writeTranscript([user(1, "secret prompt"), asst(2, "answer")]);
    const items = readPage(path, { showUserText: false }).items;
    expect(items[0]!.text).toBe("");
    expect(items[1]!.text).toBe("answer");
  });

  test("a message read mid-turn stands where it was read, once, under the id it was sent with", () => {
    const waited = (uuid: string, attachment: object) => JSON.stringify({ type: "attachment", uuid, timestamp: "2026-11-28T10:00:01Z", attachment: { type: "queued_command", commandMode: "prompt", ...attachment } });
    const path = writeTranscript([
      user(1),
      asst(1, "working"),
      waited("q1", { source_uuid: "sent-1", prompt: "also check the tests" }),
      waited("q2", { source_uuid: "sent-2", prompt: [{ type: "text", text: "and the docs" }] }),
      waited("q3", { source_uuid: "n", prompt: "a background task ended", commandMode: "task-notification" }),
      waited("q4", { source_uuid: "m", prompt: "meta", isMeta: true }),
      waited("q5", { source_uuid: "h", prompt: "from a hook", origin: { kind: "hook" } }),
      user(2, "twice"),
      waited("q6", { source_uuid: "u2", prompt: "twice" }),
      asst(2, "done"),
    ]);
    expect(pageAll(path, 50).ids).toEqual(["u1", "a1", "sent-1", "sent-2", "u2", "a2"]);
    expect(readPage(path, { showUserText: true }).items[2]).toMatchObject({ role: "user", text: "also check the tests" });
  });

  test("an assistant row carries the API message id, the same live and from the file", () => {
    const m = toMessage({ type: "assistant", uuid: "a1", message: { id: "msg_1", model: "m", content: [{ type: "text", text: "hi" }] } }, 0, true)!;
    expect(m.mid).toBe("msg_1");
  });

  test("empty file gives an empty page", () => {
    const path = writeTranscript([]);
    expect(readPage(path, { showUserText: true })).toEqual({ items: [], before: null, skipped: 0 });
  });

  test("an owner image (real capture line 6) and a tool screenshot survive a reload as light refs, never base64", async () => {
    const real = (await Bun.file(join(import.meta.dir, "fixtures", "stream-json", "real", "approval-setmode.jsonl")).text()).split("\n")[5]!;
    const { dir: _d, isReplay: _r, ...entry } = JSON.parse(real);
    const userLine = JSON.stringify(entry);
    const b64 = entry.message.content[0].source.data as string;
    const call = JSON.stringify({ type: "assistant", uuid: "a1", message: { model: "m", content: [{ type: "tool_use", id: "toolu_s", name: "mcp__browser__screenshot", input: { url: "http://x" } }] } });
    const result = JSON.stringify({ type: "user", uuid: "r1", toolUseResult: {}, message: { content: [{ type: "tool_result", tool_use_id: "toolu_s", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: b64 } }] }] } });
    const path = writeTranscript([userLine, call, result]);
    const p = readPage(path, { showUserText: true });
    const resultOffset = Buffer.byteLength(`${userLine}\n${call}\n`);
    expect(p.items[0]).toMatchObject({ id: entry.uuid, role: "user", images: [{ key: `t.${ID}.0.0`, mime: "image/png", size: 70 }] });
    expect(p.items[1]!.steps).toEqual([{ id: "toolu_s", name: "mcp__browser__screenshot", input: { url: "http://x" }, images: [{ key: `t.${ID}.${resultOffset}.0`, mime: "image/png", size: 70 }] }]);
    expect(JSON.stringify(p)).not.toContain(b64);
  });
});

describe("a step's outcome after a reload", () => {
  const call = (id: string, name = "Bash", input: object = { command: "false" }) => JSON.stringify({ type: "assistant", uuid: `a-${id}`, message: { model: "m", content: [{ type: "tool_use", id, name, input }] } });
  const result = (id: string, over: object) => JSON.stringify({ type: "user", uuid: `r-${id}`, toolUseResult: "x", message: { content: [{ type: "tool_result", tool_use_id: id, content: "Exit code 1", ...over }] } });
  const stepsOf = (lines: string[], opts = {}) => readPage(writeTranscript(lines), { showUserText: true, ...opts }).items.flatMap((m) => m.steps ?? []);

  test("a failed call reads as failed, with its result line", () => {
    expect(stepsOf([call("c1"), result("c1", { is_error: true })])[0]).toMatchObject({ status: "error", preview: "Exit code 1" });
  });
  test("a long error is cut", () => {
    expect(stepsOf([call("c1"), result("c1", { is_error: true, content: "e".repeat(5000) })])[0]!.preview).toHaveLength(2048);
  });
  test("is_error false or absent, or no result at all, reads as finished", () => {
    const steps = stepsOf([call("c1"), result("c1", { is_error: false }), call("c2"), result("c2", {}), call("c3")]);
    expect(steps.map((s) => [s.status, s.preview])).toEqual([[undefined, undefined], [undefined, undefined], [undefined, undefined]]);
  });
  test("a result outside the page leaves its call as it was", () => {
    const path = writeTranscript([call("c1"), user(1), result("c1", { is_error: true })]);
    const newest = readPage(path, { limit: 1, showUserText: true });
    const older = readPage(path, { before: newest.before, limit: 1, showUserText: true });
    expect(older.items[0]!.steps![0]!.status).toBeUndefined();
  });
  test("a to-do list keeps its item count, not its words", () => {
    const todos = [{ content: "private one", status: "pending" }, { content: "private two", status: "completed" }];
    const step = stepsOf([call("c1", "TodoWrite", { todos })])[0]!;
    expect(toolLine({ ...step, status: "done" }).text).toBe("Updated the to-do list (2 items)");
    expect(JSON.stringify(step)).not.toContain("private");
  });
});
