#!/usr/bin/env bun
// test-only: stand-in for `claude -p` whose turns do what their text says, for the condensing tests (host.condense.ts). The lines have the
// shape of the real capture in stream-json/compact.jsonl. Every message read is a `user <text>` line in FAKE_LOG.
//   BIG       the conversation now holds 300,000 tokens      HEAVY  122,000 tokens
//   HELPER    leaves a background Agent running        SHELL  leaves a background shell running
//             (both until the file FAKE_LOG.done exists)
//   LONG      refused as "prompt is too long" until a /compact went through       ENDLESS  always refused so
//   HIDDEN    as LONG, though the tokens it reports stay small
//   WORKED    changes a file first, then as LONG       HOLD   goes on until FAKE_GATE exists
//   MOVED     refused in a chat that took over from no other              SLOW   its turn begins only after a pause
//   FLAKY     the API is overloaded the first time it is not refused
//   QUOTA     refused while the file FAKE_LOG.quota-<token> exists: a connection that wrongly says "too long"
//   LIMIT     a real 429, before the message is taken, while the file FAKE_LOG.limit-<token> exists
// Any message gets a 403 while the file FAKE_LOG.denied-<token> exists: no access to the chat's model there.
// `/compact` goes by FAKE_COMPACT, one word per try, the last one stays: ok, fail, hold (ok once FAKE_GATE exists), die.
// With a file FAKE_LOG.cut it fails, as an interrupted one does. FAKE_CONDENSED=1: this child resumes a condensed conversation.
import { appendFileSync, existsSync } from "node:fs";

const testPid = Number(process.env.CLAUDE_MANAGER_TEST_PID ?? 0);
setInterval(() => {
  try {
    if (testPid > 0) process.kill(testPid, 0);
  } catch {
    process.exit(71); // the test process is gone
  }
}, 1000).unref();

type Json = Record<string, any>;
const out = (m: Json) => process.stdout.write(`${JSON.stringify(m)}\n`);
const log = (line: string) => appendFileSync(process.env.FAKE_LOG!, `${line}\n`);
const gate = async () => { while (!existsSync(process.env.FAKE_GATE!)) await Bun.sleep(10); };
const plan = (process.env.FAKE_COMPACT ?? "ok").split(",");
let tokens = 1000, condensed = process.env.FAKE_CONDENSED === "1", tookOver = false, flaked = false, n = 0;
/** Messages read whose turn has not begun, and those taken back. */
const waiting = new Set<string>(), dropped = new Set<string>();

const usage = (used: number) => ({ input_tokens: used, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 1 });
const say = (content: Json[], extra: Json = {}) => out({ type: "assistant", parent_tool_use_id: null, message: { id: `msg_${++n}`, role: "assistant", model: "claude-opus-5-6", content, usage: usage(tokens) }, ...extra });
const end = (uuid: string, extra: Json = {}) => out({ type: "result", subtype: "success", is_error: false, user_message_uuid: uuid, total_cost_usd: 0.01, usage: usage(tokens), modelUsage: { "claude-opus-5-6": { contextWindow: 1_000_000 } }, ...extra });

async function compact(uuid: string): Promise<void> {
  const how = plan.length > 1 ? plan.shift()! : plan[0]!;
  out({ type: "system", subtype: "status", status: "compacting" });
  if (how === "die") process.exit(1);
  if (how === "hold") await gate();
  const ok = how !== "fail" && !existsSync(`${process.env.FAKE_LOG!}.cut`);
  out({ type: "system", subtype: "status", status: null, compact_result: ok ? "success" : "error" });
  if (ok) {
    out({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: tokens, post_tokens: 20_000 } });
    out({ type: "user", isSynthetic: true, uuid: crypto.randomUUID(), message: { role: "user", content: "This session is being continued from a previous conversation that ran out of context.\nSummary: x" } });
    condensed = true;
    tokens = 20_000;
  }
  out({ type: "user", isReplay: true, uuid: crypto.randomUUID(), message: { role: "user", content: `<local-command-${ok ? "stdout" : "stderr"}>${ok ? "Compacted" : "Error during compaction"}</local-command-${ok ? "stdout" : "stderr"}>` } });
  out({ type: "user", isReplay: true, uuid, message: { role: "user", content: "<command-name>/compact</command-name>\n<command-args></command-args>" } });
  end(uuid, { local_command: "compact", usage: { ...usage(0), iterations: [] } });
}

/** The background work `task` ends once the file FAKE_LOG.done exists. */
function finishLater(task: string): void {
  const timer = setInterval(() => {
    if (!existsSync(`${process.env.FAKE_LOG!}.done`)) return;
    clearInterval(timer);
    out({ type: "system", subtype: "task_notification", task_id: task, status: "completed" });
  }, 10);
}

async function turn(uuid: string, text: string, content: unknown): Promise<void> {
  if (dropped.has(uuid)) return;
  if (text.includes("SLOW")) await Bun.sleep(100);
  waiting.delete(uuid);
  out({ type: "command_lifecycle", command_uuid: uuid, state: "started" });
  if ((text.includes("LIMIT") || text === "/compact") && existsSync(`${process.env.FAKE_LOG!}.limit-${process.env.ANTHROPIC_AUTH_TOKEN ?? ""}`)) {
    // A compaction that hits a used-up quota says so; a plain 429 does not.
    const error = text === "/compact" ? "API Error: 429 Token quota exceeded (used: 100, in-flight: 0, limit: 100). Resets in 3600s" : "API Error: 429";
    out({ type: "assistant", parent_tool_use_id: null, error: "rate_limit", message: { id: `msg_${++n}`, role: "assistant", model: "<synthetic>", content: [{ type: "text", text: error }], usage: usage(0) } });
    end(uuid, { is_error: true, result: error, usage: { ...usage(0), iterations: [] } });
  } else if (existsSync(`${process.env.FAKE_LOG!}.denied-${process.env.ANTHROPIC_AUTH_TOKEN ?? ""}`)) {
    out({ type: "assistant", parent_tool_use_id: null, error: "authentication_failed", message: { id: `msg_${++n}`, role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "API Error: 403" }], usage: usage(0) } });
    end(uuid, { is_error: true, result: "API Error: 403", usage: { ...usage(0), iterations: [] } });
  } else if (text === "/compact") await compact(uuid);
  else if (text === "/reload-plugins") {
    out({ type: "user", isReplay: true, uuid, message: { role: "user", content } });
    say([{ type: "text", text: "Reloaded: 1 plugin" }]);
    end(uuid, { num_turns: 0 });
  } else {
    if (text.includes("BIG")) tokens = 300_000;
    else if (text.includes("HEAVY")) tokens = 122_000;
    // A chat that is refused for its size holds a lot: under the host's own condensing size, over what every model takes.
    else if (!condensed && /LONG|WORKED|ENDLESS|MOVED/.test(text)) tokens = Math.max(tokens, 110_000);
    out({ type: "user", isReplay: true, uuid, message: { role: "user", content } });
    if (text.includes("taking over")) tookOver = true;
    if (text.includes("HOLD")) await gate();
    if (text.includes("HELPER")) {
      say([{ type: "tool_use", id: "toolu_1", name: "Agent", input: { subagent_type: "coder", prompt: "p", run_in_background: true } }]);
      out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "async_launched agentId: a1" }] } });
      out({ type: "system", subtype: "task_started", task_id: "a1", tool_use_id: "toolu_1", agent_id: "a1", task_type: "local_agent" });
    }
    if (text.includes("SHELL")) {
      say([{ type: "tool_use", id: "toolu_2", name: "Bash", input: { command: "sleep 9", run_in_background: true } }]);
      out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_2", content: "Command running in background with ID: b1" }] } });
      out({ type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "toolu_2", task_type: "local_bash", description: "sleep 9" });
    }
    if (text.includes("HELPER") || text.includes("SHELL")) finishLater(text.includes("HELPER") ? "a1" : "b1");
    const refused = (text.includes("QUOTA") && existsSync(`${process.env.FAKE_LOG!}.quota-${process.env.ANTHROPIC_AUTH_TOKEN ?? ""}`)) || text.includes("ENDLESS") ||(text.includes("MOVED") && !tookOver) || ((text.includes("LONG") || text.includes("WORKED") || text.includes("HIDDEN")) && !condensed);
    if (refused && text.includes("WORKED")) {
      say([{ type: "tool_use", id: "toolu_3", name: "Edit", input: { file_path: "/x" } }]);
      out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_3", content: "ok" }] } });
    }
    if (!refused && text.includes("FLAKY") && !flaked) {
      flaked = true;
      end(uuid, { is_error: true, result: 'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}' });
    } else if (refused) {
      // As the real CLI: a refused request counts no tokens, so the chat keeps its last count. These tests begin with the refused message,
      // so the count of the big chat they stand for comes with its end.
      out({ type: "assistant", parent_tool_use_id: null, error: "invalid_request", message: { id: `msg_${++n}`, role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "Prompt is too long" }], usage: usage(0) } });
      end(uuid, { is_error: true, result: "Prompt is too long", usage: { ...usage(0), iterations: /LONG|WORKED|ENDLESS|MOVED/.test(text) ? [usage(tokens)] : [] } });
    } else {
      say([{ type: "text", text: "done" }]);
      end(uuid);
    }
  }
  out({ type: "command_lifecycle", command_uuid: uuid, state: "completed" });
}

let line: Promise<void> = Promise.resolve();
process.on("SIGINT", () => process.exit(0));
for await (const raw of console) {
  const m = JSON.parse(raw) as Json;
  if (m.type === "control_request" && m.request?.subtype === "cancel_async_message") {
    const cancelled = waiting.delete(m.request.message_uuid);
    if (cancelled) dropped.add(m.request.message_uuid);
    out({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { cancelled } } });
  } else if (m.type === "control_request") out({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { mode: m.request?.mode } } });
  if (m.type !== "user") continue;
  const text = typeof m.message.content === "string" ? m.message.content : m.message.content.map((b: Json) => b.text ?? "").join("");
  log(`user ${text}`);
  waiting.add(m.uuid);
  line = line.then(() => turn(m.uuid, text, m.message.content));
}
