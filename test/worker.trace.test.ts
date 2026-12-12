import { describe, expect, test } from "bun:test";
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTrace, TRACE_INPUT_MAX, workTokens, type TraceEvent } from "../src/supervise/worker.trace.ts";

const FIXTURE = join(import.meta.dir, "fixtures/verify/subagent-bash.jsonl"); // real claude 2.1.345 transcript, sanitized
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "trace-"));
  dirs.push(d);
  return d;
};
import { afterAll } from "bun:test";
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const kinds = (ev: TraceEvent[], k: TraceEvent["kind"]) => ev.filter((e) => e.kind === k);

describe("readTrace on a real worker transcript", () => {
  const r = readTrace(FIXTURE);

  test("pairs Bash calls with exit codes: success 0, failure from 'Exit code N'", () => {
    const calls = kinds(r.events, "call") as Extract<TraceEvent, { kind: "call" }>[];
    expect(calls.map((c) => c.cmd)).toEqual(["echo hello && exit 0", "ls /nonexistent_s0", "echo S0_SENTINEL_42"]);
    expect(calls.map((c) => c.seq)).toEqual([0, 1, 2]);
    const results = kinds(r.events, "result") as Extract<TraceEvent, { kind: "result" }>[];
    expect(results.map((x) => x.id)).toEqual(calls.map((c) => c.id));
    expect(results.map((x) => [x.isError, x.exit])).toEqual([[false, 0], [true, 1], [false, 0]]);
    expect(results[1]!.text).toContain("No such file");
    expect(r.seq).toBe(3);
  });

  test("the brief and the final report are the first user text and the last assistant text; no handback tool exists", () => {
    expect((kinds(r.events, "brief")[0] as { text: string }).text).toContain("Do the following two Bash tool calls");
    const texts = kinds(r.events, "text") as { text: string }[];
    expect(texts.at(-1)!.text.startsWith("STATUS: DONE")).toBe(true);
    expect(r.events.some((e) => e.kind === "call" && e.name === "SubagentHandback")).toBe(false);
  });

  test("work tokens = input + cache creation + output, counted once per request, no cache reads", () => {
    // 4 requests; the first is written as two entries sharing one usage and must count once.
    expect(workTokens(r.events)).toBe(2 + 10437 + 293 + (2 + 846 + 113) + (2 + 380 + 180) + (2 + 126 + 159));
  });
});

describe("readTrace is incremental by offset", () => {
  test("two reads over a growing file equal one read; a torn last line waits for its newline", () => {
    const path = join(tmp(), "agent.jsonl");
    const lines = readFileSync(FIXTURE, "utf8").split("\n").filter(Boolean);
    writeFileSync(path, `${lines.slice(0, 5).join("\n")}\n${lines[5]!.slice(0, 40)}`);
    const a = readTrace(path);
    expect(a.offset).toBe(Buffer.byteLength(`${lines.slice(0, 5).join("\n")}\n`));
    appendFileSync(path, `${lines[5]!.slice(40)}\n${lines.slice(6).join("\n")}\n`);
    const b = readTrace(path, a.offset, a.seq);
    expect([...a.events, ...b.events]).toEqual(readTrace(FIXTURE).events);
    expect(b.offset).toBe(readFileSync(path).length);
    expect(readTrace(path, b.offset, b.seq)).toEqual({ events: [], offset: b.offset, seq: b.seq });
  });

  test("a malformed line is skipped and the rest still reads", () => {
    const path = join(tmp(), "agent.jsonl");
    copyFileSync(FIXTURE, path);
    appendFileSync(path, "{not json\n");
    expect(readTrace(path).events).toEqual(readTrace(FIXTURE).events);
  });

  test("a missing file throws with the path", () => {
    expect(() => readTrace("/nonexistent/agent.jsonl")).toThrow(/read worker transcript \/nonexistent\/agent.jsonl/);
  });

  test("edits are marked with their path; test output is parsed on the result", () => {
    const path = join(tmp(), "agent.jsonl");
    const row = (o: object) => `${JSON.stringify(o)}\n`;
    writeFileSync(path, row({ type: "assistant", message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Edit", input: { file_path: "/p/a.ts" } }, { type: "tool_use", id: "t2", name: "Bash", input: { command: "bun test" } }], usage: { input_tokens: 1, output_tokens: 2 } } })
      + row({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: " 7 pass\n 0 fail\n" }] }] } }));
    const ev = readTrace(path).events;
    expect(ev.find((e) => e.kind === "call" && e.name === "Edit")).toMatchObject({ edit: true, path: "/p/a.ts" });
    expect(ev.find((e) => e.kind === "result")).toMatchObject({ exit: 0, tests: { runner: "bun", pass: 7, fail: 0 } });
    expect(workTokens(ev)).toBe(3);
  });
});

describe("tool input on call events", () => {
  const callOf = (name: string, input: object) => {
    const path = join(tmp(), "agent.jsonl");
    writeFileSync(path, `${JSON.stringify({ type: "assistant", message: { id: "m1", content: [{ type: "tool_use", id: "t1", name, input }] } })}\n`);
    return readTrace(path).events.find((e) => e.kind === "call") as Extract<TraceEvent, { kind: "call" }>;
  };

  test("kept for TaskCreate and TaskUpdate only", () => {
    expect(callOf("TaskCreate", { subject: "s", description: "d" }).input).toEqual({ subject: "s", description: "d" });
    expect(callOf("TaskUpdate", { taskId: "1", status: "completed" }).input).toEqual({ taskId: "1", status: "completed" });
    expect(callOf("TodoWrite", { todos: [] }).input).toBeUndefined();
    expect(callOf("Bash", { command: "ls" }).input).toBeUndefined();
  });

  test("dropped when its JSON is over TRACE_INPUT_MAX", () => {
    const fits = { subject: "x".repeat(TRACE_INPUT_MAX - 20) };
    expect(JSON.stringify(fits).length).toBeLessThanOrEqual(TRACE_INPUT_MAX);
    expect(callOf("TaskCreate", fits).input).toEqual(fits);
    expect(callOf("TaskCreate", { subject: "x".repeat(TRACE_INPUT_MAX) }).input).toBeUndefined();
  });
});
