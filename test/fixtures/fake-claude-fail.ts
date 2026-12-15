#!/usr/bin/env bun
// test-only: a stream-json `claude` stand-in whose turns fail the ways the real one does. FAKE_FAIL lists one mode per
// turn this child answers (the last repeats): ok, 529, 500, 400, context, hook, unknown, tool529 (a Bash call, then 529),
// signal (dies by SIGKILL mid-turn), exit1 (stderr lines, exit 1), garbage (non-JSON stdout, exit 1).
// FAKE_FAIL_LOG gets `turn <n> <mode>` per turn read, so a test can count resends.
import { appendFileSync } from "node:fs";

const SAFETY_MS = 60_000;
setTimeout(() => process.exit(70), SAFETY_MS).unref();
const testPid = Number(process.env.CLAUDE_MANAGER_TEST_PID ?? 0);
if (testPid > 0) setInterval(() => { try { process.kill(testPid, 0); } catch { process.exit(71); } }, 1000).unref();

const argv = process.argv.slice(2);
const after = (flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const session = after("--resume") ?? after("--session-id") ?? crypto.randomUUID();
const modes = (process.env.FAKE_FAIL ?? "ok").split(",");
const out = (m: unknown) => process.stdout.write(`${JSON.stringify(m)}\n`);
const API = (status: number, type: string, message: string) => `API Error: ${status} ${JSON.stringify({ type: "error", error: { type, message } })}`;
let n = 0;

function result(uuid: string, isError: boolean, extra: Record<string, unknown> = {}) {
  out({ type: "result", subtype: "success", is_error: isError, total_cost_usd: 0, duration_ms: 1, user_message_uuid: uuid, session_id: session, ...extra });
}

async function turn(uuid: string): Promise<void> {
  const mode = modes[Math.min(n, modes.length - 1)]!;
  n++;
  if (process.env.FAKE_FAIL_LOG) appendFileSync(process.env.FAKE_FAIL_LOG, `turn ${n} ${mode}\n`);
  if (n === 1) out({ type: "system", subtype: "init", cwd: process.cwd(), session_id: session, tools: [], model: "claude-test", capabilities: [], permissionMode: "default" });
  out({ type: "user", message: { role: "user", content: "x" }, session_id: session, parent_tool_use_id: null, uuid, isReplay: true });
  const say = (text: string) => out({ type: "assistant", message: { id: `m-${uuid}`, content: [{ type: "text", text }] }, session_id: session, parent_tool_use_id: null });
  switch (mode) {
    case "ok": return (say("all good"), result(uuid, false, { result: "all good" }));
    case "529": return result(uuid, true, { result: API(529, "overloaded_error", "Overloaded") });
    case "500": return result(uuid, true, { result: API(500, "api_error", "Internal server error") });
    case "400": return result(uuid, true, { result: API(400, "invalid_request_error", "messages.1.content: bad block") });
    case "context": return result(uuid, true, { result: "Prompt is too long" });
    case "hook": return result(uuid, true, { subtype: "error_during_execution", errors: ["Stop hook feedback: [guard.sh]: blocked (exit 2)"] });
    case "unknown":
      process.stderr.write(`warn: something odd\nTOKEN=sk-ant-fake-secret-0123456789abcdef\nlast stderr line\n`);
      await Bun.sleep(50); // the host reads stderr before the result
      return result(uuid, true, { subtype: "error_during_execution" });
    case "tool529":
      out({ type: "assistant", message: { id: `t-${uuid}`, content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "touch x" } }] }, session_id: session, parent_tool_use_id: null });
      out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu1", content: "done" }] }, session_id: session, parent_tool_use_id: null });
      return result(uuid, true, { result: API(529, "overloaded_error", "Overloaded") });
    case "signal": return void process.kill(process.pid, "SIGKILL");
    case "exit1":
      process.stderr.write("Error: boom\n    at main (cli.js:1:1)\nfatal: the CLI gave up\n");
      return process.exit(1);
    case "garbage":
      process.stdout.write("<html>502 Bad Gateway</html>\nnot json either\n");
      return process.exit(1);
  }
}

let buf = "";
const dec = new TextDecoder();
for await (const chunk of Bun.stdin.stream()) {
  buf += dec.decode(chunk);
  for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    const m = line ? (JSON.parse(line) as { type?: string; uuid?: string }) : null;
    if (m?.type === "user") await turn(m.uuid ?? crypto.randomUUID());
  }
}
process.exit(0);
