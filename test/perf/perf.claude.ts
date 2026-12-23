#!/usr/bin/env bun
// Stand-in `claude` for test/perf/workspace.perf.ts: no model, no network. Two messages mean something:
// "perf fill" plays a turn of 500 messages at once, "perf stream" writes an answer of 2,000 words in small pieces.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { answerText, longAnswer, PIECE_CHARS, PIECE_GAP_MS, STREAM_WAIT_MS, TURNS } from "./perf.text.ts";

const argv = process.argv.slice(2);
if (argv[0] === "--version" || argv[0] === "-v") { console.log("2.5.4 (Claude Code)"); process.exit(0); }
if (argv[0] === "auth") { console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai" })); process.exit(0); }
if (!argv.includes("--input-format")) { console.log("{}"); process.exit(0); }

const after = (flag: string) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
const sid = after("--session-id") ?? after("--resume") ?? crypto.randomUUID();
const cwd = process.cwd();
const MODEL = "claude-opus-5-6";
const usage = { input_tokens: 900, cache_read_input_tokens: 96_000, cache_creation_input_tokens: 8_000, output_tokens: 900 };
const file = join(process.env.CLAUDE_CONFIG_DIR!, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sid}.jsonl`);
mkdirSync(dirname(file), { recursive: true });

const out = (m: Record<string, unknown>) => process.stdout.write(`${JSON.stringify({ session_id: sid, uuid: crypto.randomUUID(), ...m })}\n`);
const save = (type: string, message: unknown, uuid: string = crypto.randomUUID()) =>
  appendFileSync(file, `${JSON.stringify({ type, sessionId: sid, cwd, gitBranch: "main", version: "2.5.4", timestamp: new Date().toISOString(), uuid, message, ...(type === "user" ? { promptSource: "typed" } : {}) })}\n`);
const own = (text: string, uuid: string) => { const message = { role: "user", content: text }; out({ type: "user", message, uuid, isReplay: true, parent_tool_use_id: null }); save("user", message, uuid); };
const assistant = (id: string, content: unknown[]) => { const message = { id, model: MODEL, role: "assistant", type: "message", content, stop_reason: "end_turn", usage }; out({ type: "assistant", message, parent_tool_use_id: null }); save("assistant", message); };
const result = (uuid: string) => out({
  type: "result", subtype: "success", is_error: false, duration_ms: 4_000, num_turns: 1, result: "", stop_reason: "end_turn", total_cost_usd: 1, usage,
  modelUsage: { [MODEL]: { inputTokens: 900, outputTokens: 900, costUSD: 1, contextWindow: 1_000_000 } }, permission_denials: [], user_message_uuid: uuid, user_message_uuids: [uuid], queued_turn_count: 0,
});

/** One question and its answer: two tool steps, then a text with code and a table. */
function exchange(i: number): void {
  const id = `msg_${sid.slice(0, 8)}_${i}`;
  if (i > 0) own(`Question ${i}: what does \`part.${i}\` do, and is it tested?`, crypto.randomUUID());
  for (const [k, input] of [{ command: `bun test test/part.${i}.test.ts`, description: "Run the test" }, { file_path: join(cwd, `src/part.${i}.ts`) }].entries()) {
    const call = `toolu_${sid.slice(0, 8)}_${i}_${k}`;
    assistant(id, [{ type: "tool_use", id: call, name: k ? "Read" : "Bash", input }]);
    const message = { role: "user", content: [{ type: "tool_result", tool_use_id: call, content: `${i} pass`, is_error: false }] };
    out({ type: "user", message, parent_tool_use_id: null });
    save("user", message);
  }
  assistant(id, [{ type: "text", text: answerText(i) }]);
}

async function stream(): Promise<void> {
  const id = `msg_${crypto.randomUUID()}`;
  const text = longAnswer();
  const ev = (event: unknown) => out({ type: "stream_event", event, parent_tool_use_id: null });
  await Bun.sleep(STREAM_WAIT_MS);
  ev({ type: "message_start", message: { id, model: MODEL, role: "assistant", content: [] } });
  ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  for (let i = 0; i < text.length; i += PIECE_CHARS) {
    ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: text.slice(i, i + PIECE_CHARS) } });
    await Bun.sleep(PIECE_GAP_MS);
  }
  ev({ type: "content_block_stop", index: 0 });
  assistant(id, [{ type: "text", text }]);
  ev({ type: "message_stop" });
}

for await (const line of console) {
  let m: any;
  try { m = JSON.parse(line); } catch { continue; } // not a line of the protocol
  if (m.type === "control_request") {
    out({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } });
    continue;
  }
  if (m.type !== "user") continue;
  const uuid = m.uuid ?? crypto.randomUUID();
  const text = typeof m.message.content === "string" ? m.message.content : m.message.content.map((c: any) => c.text ?? "").join("\n");
  out({ type: "system", subtype: "init", cwd, tools: ["Bash", "Read"], mcp_servers: [], model: MODEL, permissionMode: after("--permission-mode") ?? "default", slash_commands: [], agents: ["manager"] });
  own(text, uuid);
  if (text.includes("perf stream")) await stream();
  else for (let i = 0; i < (text.includes("perf fill") ? TURNS : 1); i++) exchange(i);
  result(uuid);
}
