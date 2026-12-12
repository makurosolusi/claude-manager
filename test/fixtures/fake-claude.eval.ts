#!/usr/bin/env bun
// test-only: stand-in for `claude -p --output-format stream-json` as the eval runner calls it (no model, no network).
// Appends {argv, env flags} to FAKE_EVAL_LOG; with FAKE_EVAL_FIX=1 it "fixes" the task by writing a.txt in its cwd.
// FAKE_EVAL_RESULT sets the final report text. Replies with one tool call (`bun test`) and a result; FAKE_EVAL_TOKENS sets the output tokens of the final message.
import { appendFileSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  console.log("9.9.9 (Fake Code)");
  process.exit(0);
}
const stdin = await Bun.stdin.text();
if (process.env.FAKE_EVAL_LOG) {
  appendFileSync(process.env.FAKE_EVAL_LOG, `${JSON.stringify({ argv, stdin, oneshot: process.env.CLAUDE_MANAGER_ONESHOT, brainRun: process.env.CLAUDE_MANAGER_BRAIN_RUN, cwd: process.cwd(), tmpdir: process.env.TMPDIR })}\n`);
}
if (process.env.FAKE_EVAL_FIX === "1") writeFileSync("a.txt", "fixed\n");
const out = Number(process.env.FAKE_EVAL_TOKENS ?? 40);
const lines = [
  { type: "assistant", message: { id: "m1", usage: { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 9000, output_tokens: 1 }, content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "bun test" } }] } },
  { type: "assistant", message: { id: "m1", usage: { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 9000, output_tokens: 20 }, content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "bun test" } }] } },
  { type: "assistant", message: { id: "m2", usage: { input_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 9100, output_tokens: out }, content: [{ type: "text", text: "done" }] } },
  { type: "result", subtype: "success", is_error: false, num_turns: 2, total_cost_usd: 0.05, result: process.env.FAKE_EVAL_RESULT ?? "done", session_id: "s" },
];
console.log(lines.map((l) => JSON.stringify(l)).join("\n"));
