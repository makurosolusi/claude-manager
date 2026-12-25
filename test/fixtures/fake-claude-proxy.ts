#!/usr/bin/env bun
// test-only: a stream-json `claude` stand-in that really calls the API at ANTHROPIC_BASE_URL with ANTHROPIC_AUTH_TOKEN, so a
// failover test can watch which token each turn used and how many copies of a user turn the API saw.
// The conversation lives in FAKE_CONN_DIR/<session>.json (the user turns accepted so far); `--resume` loads it.
// FAKE_CONN_REPLAY=0: the turn is not replayed nor kept until the API answered 200 (a turn Claude Code never accepted).
// Every request carries the whole conversation as `messages`, like the real API. A 401/403 answer becomes an assistant
// error "authentication_failed" and an error result, as Claude Code reports it.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
const after = (flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const session = after("--resume") ?? after("--session-id") ?? crypto.randomUUID();
const store = join(process.env.FAKE_CONN_DIR ?? ".", `${session}.json`);
const replay = process.env.FAKE_CONN_REPLAY !== "0";
const history: string[] = existsSync(store) ? JSON.parse(readFileSync(store, "utf8")) : [];
const out = (m: unknown) => process.stdout.write(`${JSON.stringify(m)}\n`);
const save = () => writeFileSync(store, JSON.stringify(history));
let initDone = false;

/** `BACKGROUND <shell|helper> <ms>`: the turn leaves a background shell or helper running for `ms`, then reports it done. */
function background(kind: "shell" | "helper", ms: number): void {
  const id = `toolu_${kind}`;
  const task = `task_${kind}`;
  const shell = kind === "shell";
  const call = shell ? { name: "Bash", input: { command: "sleep 60", run_in_background: true } } : { name: "Agent", input: { subagent_type: "coder", description: "d", prompt: "p", run_in_background: true } };
  out({ type: "assistant", message: { id: `m-${id}`, content: [{ type: "tool_use", id, ...call }] }, session_id: session, parent_tool_use_id: null });
  out({ type: "system", subtype: "task_started", task_id: task, tool_use_id: id, task_type: shell ? "local_bash" : "local_agent", description: "d", session_id: session });
  const content = shell ? `Command running in background with ID: ${task}. Output is being written to: /tmp/${session}/tasks/${task}.output` : "async_launched";
  out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] }, session_id: session, parent_tool_use_id: null });
  setTimeout(() => out({ type: "system", subtype: "task_notification", task_id: task, tool_use_id: id, status: "completed", summary: "done", session_id: session }), ms);
}

async function turn(text: string, uuid: string): Promise<void> {
  out({ type: "command_lifecycle", command_uuid: uuid, state: "started", session_id: session });
  if (!initDone) {
    initDone = true;
    out({ type: "system", subtype: "init", cwd: process.cwd(), session_id: session, tools: [], model: "claude-test", capabilities: [], permissionMode: "default" });
  }
  if (replay) {
    out({ type: "user", message: { role: "user", content: text }, session_id: session, parent_tool_use_id: null, uuid, isReplay: true });
    history.push(text);
    save();
  }
  const messages = replay ? history : [...history, text];
  const res = await fetch(`${process.env.ANTHROPIC_BASE_URL}/v1/messages`, {
    method: "POST", headers: { authorization: `Bearer ${process.env.ANTHROPIC_AUTH_TOKEN ?? ""}`, "content-type": "application/json" },
    body: JSON.stringify({ messages }),
  });
  if (res.status === 401 || res.status === 403) {
    out({ type: "assistant", message: { id: `m-${uuid}`, content: [{ type: "text", text: "Invalid API key" }] }, error: "authentication_failed", session_id: session, parent_tool_use_id: null });
    out({ type: "result", subtype: "success", is_error: true, total_cost_usd: 0, duration_ms: 1, user_message_uuid: uuid, session_id: session });
    return;
  }
  if (!res.ok) { // any other refusal: the code is "unknown" and the status is only in the CLI's own words (429: after its retry)
    if (res.status === 429) out({ type: "system", subtype: "api_retry", attempt: 2, max_retries: 10, retry_delay_ms: 1000, error_status: 429, error: "rate_limit", session_id: session });
    const text = `API Error: ${res.status} ${await res.text()}`;
    out({ type: "assistant", message: { id: `m-${uuid}`, model: "<synthetic>", content: [{ type: "text", text }] }, error: "unknown", session_id: session, parent_tool_use_id: null });
    out({ type: "result", subtype: "success", is_error: true, result: text, total_cost_usd: 0, duration_ms: 1, user_message_uuid: uuid, session_id: session });
    return;
  }
  if (!replay) {
    history.push(text);
    save();
  }
  const bg = /^BACKGROUND (shell|helper) (\d+)/.exec(text);
  if (bg) background(bg[1] as "shell" | "helper", Number(bg[2]));
  out({ type: "assistant", message: { id: `m-${uuid}`, content: [{ type: "text", text: `ok ${messages.length}` }] }, session_id: session, parent_tool_use_id: null });
  out({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0, duration_ms: 1, user_message_uuid: uuid, session_id: session });
}

let buf = "";
const dec = new TextDecoder();
for await (const chunk of Bun.stdin.stream()) {
  buf += dec.decode(chunk);
  for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const m = JSON.parse(line) as { type?: string; uuid?: string; message?: { content?: unknown } };
    if (m.type !== "user") continue;
    const c = m.message?.content;
    const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b?.type === "text").map((b) => b.text).join("") : "";
    await turn(text, m.uuid ?? crypto.randomUUID());
  }
}
process.exit(0);
