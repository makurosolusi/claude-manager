#!/usr/bin/env bun
// test-only: a stand-in for a stream-json `claude` that acks control requests and ends each user turn by its text:
// (FAKE_LOG also gets `mode <permission mode>`.)
//   "HOLD" stays open until an interrupt; "CRASH" exits 1; "ASK <tool>" sends one permission request first; anything else ends well.
// FAKE_LOG gets one line per thing read: `user <text>`, `flags <deny rule count, or the JSON>`, `perm <tool> <behavior>`, `interrupt`.
// FAKE_NO_FLAGS=1 refuses apply_flag_settings, as a Claude Code without it does. FAKE_NO_SETTINGS=1 refuses get_settings, which
// otherwise answers the effort last set (`--effort`, a flag setting or a `/effort` turn), "medium" without one.
import { appendFileSync } from "node:fs";

type Msg = Record<string, any>;
const testPid = Number(process.env.CLAUDE_MANAGER_TEST_PID ?? 0);
setTimeout(() => process.exit(70), 60_000).unref();
if (testPid > 0) setInterval(() => { try { process.kill(testPid, 0); } catch { process.exit(71); } }, 1000).unref();
const log = (s: string) => process.env.FAKE_LOG && appendFileSync(process.env.FAKE_LOG, `${s.replace(/\n/g, "\\n")}\n`);
const out = (m: Msg) => process.stdout.write(`${JSON.stringify(m)}\n`);
const argv = process.argv;
const session = argv[Math.max(argv.indexOf("--session-id"), argv.indexOf("--resume")) + 1];
let open: string | null = null;
let init = false;
let effort: string | null = argv.includes("--effort") ? argv[argv.indexOf("--effort") + 1]! : null;
const asked = new Map<string, { tool: string; go: () => void }>();
const end = (isError: boolean) => {
  if (!open) return;
  const uuid = open;
  open = null;
  out({ type: "result", subtype: isError ? "error_during_execution" : "success", is_error: isError, result: "", session_id: session, user_message_uuid: uuid });
};

async function turn(m: Msg): Promise<void> {
  const text = typeof m.message.content === "string" ? m.message.content : m.message.content.map((c: Msg) => c.text ?? "").join("");
  log(`user ${text}`);
  open = m.uuid;
  if (!init) out({ type: "system", subtype: "init", session_id: session, model: "fake", tools: [], capabilities: ["interrupt_receipt_v1"], cwd: process.cwd() });
  init = true;
  out({ type: "user", isReplay: true, uuid: m.uuid, message: m.message });
  out({ type: "system", subtype: "command_lifecycle", command_uuid: m.uuid, state: "started" });
  if (text.includes("CRASH")) process.exit(1);
  effort = /^\/effort (low|medium|high|xhigh|max)$/.exec(text)?.[1] ?? effort;
  for (const a of text.matchAll(/ASK (\S+)/g)) {
    const id = crypto.randomUUID();
    await new Promise<void>((go) => {
      asked.set(id, { tool: a[1]!, go });
      out({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name: a[1], input: {}, tool_use_id: "t" } });
    });
  }
  if (!text.includes("HOLD")) setTimeout(() => open === m.uuid && end(false), 30);
}

for await (const line of console) {
  const m = JSON.parse(line) as Msg;
  if (m.type === "user") void turn(m);
  else if (m.type === "control_response") {
    const a = asked.get(m.response.request_id);
    log(`perm ${a?.tool} ${m.response.response.behavior}`);
    a?.go();
  } else if (m.type === "control_request") {
    const sub = m.request.subtype;
    if (sub === "apply_flag_settings") log(`flags ${m.request.settings.permissions?.deny?.length ?? JSON.stringify(m.request.settings)}`);
    if (sub === "set_permission_mode") log(`mode ${m.request.mode}`);
    if (sub === "interrupt") log("interrupt");
    const refused = (sub === "apply_flag_settings" && process.env.FAKE_NO_FLAGS === "1") || (sub === "get_settings" && process.env.FAKE_NO_SETTINGS === "1");
    if (!refused && sub === "apply_flag_settings" && "effortLevel" in m.request.settings) effort = m.request.settings.effortLevel;
    const answer = sub === "get_settings" ? { applied: { effort: effort ?? "medium" } } : {};
    out({ type: "control_response", response: refused ? { subtype: "error", request_id: m.request_id, error: "unknown subtype" } : { subtype: "success", request_id: m.request_id, response: answer } });
    if (sub === "interrupt") end(true);
  }
}
process.exit(0);
