#!/usr/bin/env bun
// test-only: stand-in for `claude -p --input-format stream-json --output-format stream-json`.
// Replays test/fixtures/stream-json/<FAKE_CLAUDE_FIXTURE>.jsonl to stdout and reads NDJSON from stdin.
//
// Lines with a `__cue` key are not printed; they control the replay:
//   {"__cue":"wait_user"}                                     wait for a stdin `user` message (sets {{USER_UUID}})
//   {"__cue":"wait_control_request","subtype":"interrupt"}    wait for a stdin control_request (sets {{REQUEST_ID}})
//   {"__cue":"wait_control_response","request_id":"p1","expect":"allow"}
//                                                             wait for our control_response; exit 2 if behavior != expect
//   {"__cue":"exit","code":1,"stderr":"..."}                  write stderr and exit
//   {"__cue":"sleep","ms":20000}                              pause the replay (lets a browser QA see workers mid-run)
// Placeholders {{SESSION_ID}} (from --session-id / --resume), {{USER_UUID}}, {{REQUEST_ID}}, {{TASK_ID}} (a stop_task's) are substituted.
// A set_model control_request is acked at once with {model: <asked>}, like the real CLI, unless the fixture has a
// {"__cue":"wait_control_request","subtype":"set_model"} cue: then the fixture answers it (or stays silent) itself.
// With FAKE_CLAUDE_ACK_MODES=1 a set_permission_mode is acked at once; FAKE_CLAUDE_REFUSE_BYPASS=1 then refuses bypassPermissions
// the way claude 2.1.335 does when settings disable it (error_code bypass_disabled).
// Env: FAKE_CLAUDE_FIXTURE = fixture name or path (required); FAKE_CLAUDE_CRASH_AFTER = N exits 1 after N printed lines.
// Stdin EOF while waiting for a user turn (idle) exits 0; EOF while waiting on anything else exits 1.
import { appendFileSync, existsSync, readFileSync, writeSync } from "node:fs";
import { join } from "node:path";

type Msg = Record<string, any>;

// Safety net against leaked test processes (children outlive the host by design): exit once the test process that
// started the run is gone (CLAUDE_MANAGER_TEST_PID, set by useTempHome), and in any case after FAKE_CLAUDE_MAX_MS.
const FAKE_CLAUDE_MAX_MS = Number(process.env.FAKE_CLAUDE_MAX_MS ?? 5 * 60_000);
const TEST_PID_POLL_MS = 1000;
setTimeout(() => process.exit(70), FAKE_CLAUDE_MAX_MS).unref();
const testPid = Number(process.env.CLAUDE_MANAGER_TEST_PID ?? 0);
if (testPid > 0) {
  setInterval(() => {
    try {
      process.kill(testPid, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ESRCH") process.exit(71);
    }
  }, TEST_PID_POLL_MS).unref();
}

// FAKE_CLAUDE_ECHO=1 (no fixture): echoes each stdin user message as a `--replay-user-messages` line and prints an
// assistant "tick" every FAKE_CLAUDE_TICK_MS (default 20), so a handoff test can count every line written and published.
// FAKE_CLAUDE_LOG gets `tick <n>` for each tick written and `got <uuid>` for each user message read. SIGTERM prints a final message.
if (process.env.FAKE_CLAUDE_ECHO === "1") {
  const log = (s: string) => process.env.FAKE_CLAUDE_LOG && appendFileSync(process.env.FAKE_CLAUDE_LOG, `${s}\n`);
  const out = (m: Msg) => writeSync(1, `${JSON.stringify(m)}\n`);
  const say = (id: string, text: string) => out({ type: "assistant", message: { id, role: "assistant", content: [{ type: "text", text }] } });
  let tick = 0;
  setInterval(() => (say(`tick-${++tick}`, `tick ${tick}`), log(`tick ${tick}`)), Number(process.env.FAKE_CLAUDE_TICK_MS ?? 20));
  process.on("SIGINT", () => process.exit(0));
  process.on("SIGTERM", () => (say("final", "final"), log("final"), process.exit(3)));
  for await (const line of console) {
    const m = JSON.parse(line) as Msg;
    if (m.type !== "user") continue;
    log(`got ${m.uuid}`);
    out({ type: "user", isReplay: true, uuid: m.uuid, message: m.message });
  }
  await new Promise(() => {}); // a FIFO stdin never ends
}

const fixture = process.env.FAKE_CLAUDE_FIXTURE;
if (!fixture) {
  process.stderr.write("fake-claude: FAKE_CLAUDE_FIXTURE is not set\n");
  process.exit(64);
}
const path = existsSync(fixture) ? fixture : join(import.meta.dir, "stream-json", `${fixture}.jsonl`);
if (!existsSync(path)) {
  process.stderr.write(`fake-claude: fixture not found: ${fixture} (looked at ${path})\n`);
  process.exit(64);
}

const argv = process.argv.slice(2);
const argAfter = (flag: string) => {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
};
const vars: Record<string, string> = {
  SESSION_ID: argAfter("--session-id") ?? argAfter("--resume") ?? crypto.randomUUID(),
  USER_UUID: "",
  REQUEST_ID: "",
};
const crashAfter = Number(process.env.FAKE_CLAUDE_CRASH_AFTER ?? "0");
const fixtureLines = readFileSync(path, "utf8").split("\n").filter((raw) => raw.trim()).map((raw) => [raw, JSON.parse(raw) as Msg] as const);
const autoAckSetModel = !fixtureLines.some(([, l]) => l.__cue === "wait_control_request" && l.subtype === "set_model");
const isSetModel = (m: Msg) => m.type === "control_request" && m.request?.subtype === "set_model";
const ackModes = process.env.FAKE_CLAUDE_ACK_MODES === "1";
const BYPASS_REFUSED = "Cannot set permission mode to bypassPermissions because it is disabled by settings or configuration";
/** The control_response a real CLI gives a set_permission_mode. */
function modeAck(m: Msg): Msg {
  if (m.request.mode === "bypassPermissions" && process.env.FAKE_CLAUDE_REFUSE_BYPASS === "1") return { subtype: "error", request_id: m.request_id, error: BYPASS_REFUSED, error_code: "bypass_disabled" };
  return { subtype: "success", request_id: m.request_id, response: { mode: m.request.mode } };
}

// stdin: queue of parsed messages; unmatched messages stay queued (like a real queued turn).
const queue: Msg[] = [];
let eof = false;
let wake = null as (() => void) | null;
(async () => {
  let buf = "";
  const dec = new TextDecoder();
  for await (const chunk of Bun.stdin.stream()) {
    buf += dec.decode(chunk);
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let m: Msg;
      try {
        m = JSON.parse(line);
      } catch {
        process.stderr.write(`fake-claude: ignoring non-JSON stdin line\n`);
        continue;
      }
      if (autoAckSetModel && isSetModel(m)) {
        const response = { subtype: "success", request_id: m.request_id, response: { model: m.request.model } };
        process.stdout.write(JSON.stringify({ type: "control_response", response }) + "\n");
        continue;
      }
      if (ackModes && m.type === "control_request" && m.request?.subtype === "set_permission_mode") {
        process.stdout.write(JSON.stringify({ type: "control_response", response: modeAck(m) }) + "\n");
        continue;
      }
      queue.push(m);
      wake?.();
    }
  }
  eof = true;
  wake?.();
})();

async function take(pred: (m: Msg) => boolean, idle: boolean): Promise<Msg> {
  for (;;) {
    const i = queue.findIndex(pred);
    if (i >= 0) return queue.splice(i, 1)[0]!;
    if (eof) process.exit(idle ? 0 : 1);
    await new Promise<void>((r) => (wake = r));
    wake = null;
  }
}

const fill = (s: string) => s.replace(/\{\{(SESSION_ID|USER_UUID|REQUEST_ID|TASK_ID)\}\}/g, (_, k: string) => vars[k] ?? "");

let printed = 0;
for (const [raw, line] of fixtureLines) {
  switch (line.__cue) {
    case undefined:
      process.stdout.write(fill(raw) + "\n");
      if (crashAfter > 0 && ++printed >= crashAfter) {
        process.stderr.write(`fake-claude: crash after ${printed} lines\n`);
        process.exit(1);
      }
      break;
    case "wait_user": {
      const m = await take((m) => m.type === "user", true);
      vars.USER_UUID = typeof m.uuid === "string" ? m.uuid : crypto.randomUUID();
      break;
    }
    case "wait_control_request": {
      const m = await take((m) => m.type === "control_request" && (!line.subtype || m.request?.subtype === line.subtype), false);
      vars.REQUEST_ID = String(m.request_id ?? "");
      vars.TASK_ID = String(m.request?.task_id ?? ""); // stop_task: lets the fixture confirm with a task event
      break;
    }
    case "wait_control_response": {
      const m = await take((m) => m.type === "control_response" && m.response?.request_id === line.request_id, false);
      const behavior = m.response?.response?.behavior;
      if (line.expect && behavior !== line.expect) {
        process.stderr.write(`fake-claude: expected ${line.expect} for ${line.request_id}, got ${behavior}\n`);
        process.exit(2);
      }
      break;
    }
    case "sleep":
      await Bun.sleep(Number(line.ms) || 0);
      break;
    case "exit":
      if (line.stderr) process.stderr.write(fill(line.stderr));
      process.exit(line.code ?? 1);
    default:
      process.stderr.write(`fake-claude: unknown cue ${line.__cue}\n`);
      process.exit(65);
  }
}

// Fixture done: stay alive like an idle `claude -p` until stdin closes.
await take(() => false, true);
