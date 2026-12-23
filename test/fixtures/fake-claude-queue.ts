#!/usr/bin/env bun
// test-only: a stand-in for a stream-json `claude` that takes one user message at a time and keeps the rest queued, as the real one does.
// A message is echoed (`isReplay`) when its turn starts. "HOLD" stays open until an interrupt or "RELEASE" in FAKE_RELEASE's file.
// `cancel_async_message {message_uuid}` drops a queued one: FAKE_CANCEL = "" (answers), "error", "silent" (never answers, keeps it),
// "late" (drops it, answers after 400 ms). FAKE_LOG gets `user <text>` for each message read and `cancel <uuid> <answer>`.
import { appendFileSync, existsSync } from "node:fs";

type Msg = Record<string, any>;
const testPid = Number(process.env.CLAUDE_MANAGER_TEST_PID ?? 0);
setTimeout(() => process.exit(70), 60_000).unref();
if (testPid > 0) setInterval(() => { try { process.kill(testPid, 0); } catch { process.exit(71); } }, 1000).unref();
const log = (s: string) => process.env.FAKE_LOG && appendFileSync(process.env.FAKE_LOG, `${s.replace(/\n/g, "\\n")}\n`);
const out = (m: Msg) => process.stdout.write(`${JSON.stringify(m)}\n`);
const argv = process.argv;
const session = argv[Math.max(argv.indexOf("--session-id"), argv.indexOf("--resume")) + 1];
const LATE_MS = 400;
let queue: Msg[] = [];
let open: string | null = null;

const end = (isError: boolean) => {
  if (!open) return;
  const uuid = open;
  open = null;
  out({ type: "result", subtype: isError ? "error_during_execution" : "success", is_error: isError, result: "", session_id: session, user_message_uuid: uuid, total_cost_usd: 0.01, duration_ms: 5 });
  next();
};
function next(): void {
  const m = open ? undefined : queue.shift();
  if (!m) return;
  open = m.uuid;
  const text = typeof m.message.content === "string" ? m.message.content : m.message.content.map((c: Msg) => c.text ?? "").join("");
  log(`user ${text}`);
  out({ type: "command_lifecycle", command_uuid: m.uuid, state: "started" });
  out({ type: "system", subtype: "init", session_id: session, model: "fake", tools: [], capabilities: ["interrupt_receipt_v1"], cwd: process.cwd() });
  out({ type: "user", isReplay: true, uuid: m.uuid, message: m.message });
  const release = process.env.FAKE_RELEASE;
  if (!text.includes("HOLD")) setTimeout(() => open === m.uuid && end(false), 30);
  else if (release) { const t = setInterval(() => { if (existsSync(release)) { clearInterval(t); if (open === m.uuid) end(false); } }, 20); }
}

for await (const line of console) {
  const m = JSON.parse(line) as Msg;
  if (m.type === "user") {
    queue.push(m);
    out({ type: "command_lifecycle", command_uuid: m.uuid, state: "queued" });
    next();
  } else if (m.type === "control_request") {
    const reply = (response: Msg, subtype = "success") => out({ type: "control_response", response: { subtype, request_id: m.request_id, ...(subtype === "error" ? { error: "unknown subtype" } : { response }) } });
    if (m.request.subtype === "cancel_async_message") {
      const how = process.env.FAKE_CANCEL ?? "";
      const had = queue.some((q) => q.uuid === m.request.message_uuid);
      log(`cancel ${m.request.message_uuid} ${how || had}`);
      if (how === "error") { reply({}, "error"); continue; }
      if (how === "silent") continue;
      queue = queue.filter((q) => q.uuid !== m.request.message_uuid);
      if (how === "late") setTimeout(() => reply({ cancelled: had }), LATE_MS);
      else reply({ cancelled: had });
      continue;
    }
    reply({});
    if (m.request.subtype === "interrupt") end(true);
  }
}
process.exit(0);
