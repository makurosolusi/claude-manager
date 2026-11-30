import { afterEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readBeats, writeBeat } from "../src/policy/heartbeat.ts";
import { hookEnv } from "./hook.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const CLI = join(import.meta.dir, "../src/cli.ts");
const USE = "toolu_01";
let e: ReturnType<typeof hookEnv>;
let transcript = "";
afterEach(() => e.cleanup());

function setup(): void {
  e = hookEnv();
  mkdirSync(ctx.app, { recursive: true });
  transcript = join(e.root, "t.jsonl");
  writeFileSync(transcript, "");
  writeBeat("s1", "w1", { v: 1, ts: Date.now() - 60_000, ev: "tool", type: "coder", tool: "Bash", cwd: "/w" });
  writeBeat("s2", "w2", { v: 1, ts: Date.now() - 60_000, ev: "tool", type: "coder" });
}
async function hook(event: string, over: object = {}): Promise<void> {
  const stdin = JSON.stringify({ session_id: "s1", cwd: e.project, transcript_path: transcript, ...over });
  const proc = Bun.spawn(["bun", CLI, "hook", event], { env: { ...e.env, CLAUDE_MANAGER_HOME: ctx.app }, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
  expect(await proc.exited).toBe(0);
  expect(await new Response(proc.stderr).text()).not.toContain("skipped");
}
const call = (task_id: unknown, over: object = {}) => hook("pre-tool-use", { tool_name: "TaskStop", tool_input: { task_id }, tool_use_id: USE, ...over });
const result = (is_error = false, ts = Date.now()) =>
  appendFileSync(transcript, `${JSON.stringify({ type: "user", timestamp: new Date(ts).toISOString(), message: { content: [{ type: "tool_result", tool_use_id: USE, is_error, content: "x" }] } })}\n`);
const marks = () => readdirSync(join(ctx.app, "heartbeat", "s1")).filter((f) => f.startsWith("_taskstop"));
const ev = (key = "s1", id = "w1") => readBeats(key).get(id)?.ev;

test("a main session's TaskStop ends the worker at turn end, only once its result is in", async () => {
  setup();
  await call("w1");
  expect(ev()).toBe("tool");
  await hook("stop"); // transcript lags: kept for the next turn end
  expect(ev()).toBe("tool");
  result();
  await hook("stop");
  expect(readBeats("s1").get("w1")).toEqual({ v: 1, ts: expect.any(Number), ev: "stop", type: "coder", cwd: "/w" });
  expect(marks()).toEqual([]);
});

test("a failed call leaves the worker as it was", async () => {
  setup();
  await call("w1");
  expect(marks()).toHaveLength(1);
  result(true);
  await hook("stop");
  expect(ev()).toBe("tool");
  expect(marks()).toEqual([]);
});

test("a worker resumed after the stop keeps its newer beat", async () => {
  setup();
  await call("w1");
  result(false, Date.now() - 30_000);
  writeBeat("s1", "w1", { v: 1, ts: Date.now(), ev: "tool", type: "coder" });
  expect(marks()).toHaveLength(1);
  await hook("stop");
  expect(ev()).toBe("tool");
  expect(marks()).toEqual([]);
});

test("unknown ids, another session's worker, bad ids and subagents do nothing", async () => {
  setup();
  for (const id of ["nope", "w2", "../s2/w2", "", 7, null]) await call(id);
  await call("w1", { agent_id: "w9", agent_type: "coder" });
  await call("w1", { tool_use_id: "../x" });
  expect(marks()).toEqual([]);
  await call("w1");
  result();
  await hook("stop", { agent_id: "w9" }); // never a subagent's event
  expect(ev()).toBe("tool");
  await hook("stop");
  expect(ev()).toBe("stop");
  expect(ev("s2", "w2")).toBe("tool");
  expect(existsSync(join(ctx.app, "heartbeat", "s1", "nope.json"))).toBe(false);
});
