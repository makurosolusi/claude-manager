// The `claude` of the trial (scripts/voice.talk.check.ts). The quick answer goes to the real `claude`, so that the real small
// model judges what is meant for the manager. Every other session is this stand-in: it writes each prompt it gets, with the time,
// into the log and answers one fixed text of about 12 s when spoken. It never sees a login.
import { appendFileSync } from "node:fs";

/** What the manager answers, in sentences as the voice cuts them. */
export const REPLY = [
  "Baik, saya sudah memeriksa hasil pengujian tadi.",
  "Ada dua pengujian yang gagal karena waktu tunggunya terlalu pendek.",
  "Saya sudah memperpanjang waktunya dan menjalankan semuanya sekali lagi.",
  "Sekarang semua pengujian sudah hijau dan laporannya tersimpan.",
] as const;

/** Part of a message that only proves that the log is written; it is no message of a case. */
export const PROBE = "talk-log-probe";
const PROBE_ANSWER = "Tercatat.";
const VERSION = "2.1.345";
const MODEL = "claude-stand-in";
const THINK_MS = 300;

export type LogLine = { at: number; kind: "start" } | { at: number; kind: "prompt"; text: string };

/** The lines of a log; one that is cut in the middle of its writing is left out. */
export function readLog(text: string): LogLine[] {
  return text.split("\n").flatMap((line) => {
    try {
      return line.trim() ? [JSON.parse(line) as LogLine] : [];
    } catch {
      return [];
    }
  });
}

const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

export interface ShimOptions { marker: string; realClaude: string; realHome: string; log: string; bun?: string }

/** The shell file the app starts as `claude`. `marker` is a piece of the quick answer's system prompt. */
export function shimText(o: ShimOptions): string {
  if (!/^[\w ()]+$/.test(o.marker)) throw new Error(`the marker must be plain words: ${o.marker}`);
  return [
    "#!/bin/sh",
    `case "$*" in *"${o.marker}"*)`,
    "  unset CLAUDE_CONFIG_DIR",
    `  HOME=${quoted(o.realHome)}; export HOME`,
    `  exec ${quoted(o.realClaude)} "$@";;`,
    "esac",
    `TALK_LOG=${quoted(o.log)}; export TALK_LOG`,
    `exec ${quoted(o.bun ?? process.execPath)} ${quoted(import.meta.path)} "$@"`,
    "",
  ].join("\n");
}

interface Line { type?: string; uuid?: string; request_id?: string; request?: { subtype?: string }; message?: { content?: string | { type: string; text?: string }[] } }

const textOf = (line: Line): string => {
  const content = line.message?.content ?? "";
  return typeof content === "string" ? content : content.map((b) => b.text ?? "").join("");
};

/** What Claude Code writes for one user message answered with `answer`. */
export function turnLines(line: Line, session: string, turn: number, answer: string): object[] {
  const tail = () => ({ session_id: session, uuid: crypto.randomUUID() });
  const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const stream = (event: object) => ({ type: "stream_event", event, parent_tool_use_id: null, ...tail() });
  const message = { id: `msg_talk_${turn}`, type: "message", role: "assistant", model: MODEL, content: [] as object[], stop_reason: null, usage };
  return [
    { type: "system", subtype: "init", cwd: process.cwd(), tools: [], mcp_servers: [], model: MODEL, permissionMode: "default", claude_code_version: VERSION, capabilities: ["interrupt_receipt_v1"], ...tail() },
    stream({ type: "message_start", message }),
    stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    ...(answer.match(/[\s\S]{1,40}/g) ?? []).map((text) => stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })),
    { type: "assistant", message: { ...message, content: [{ type: "text", text: answer }] }, parent_tool_use_id: null, ...tail() },
    stream({ type: "content_block_stop", index: 0 }),
    stream({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage }),
    stream({ type: "message_stop" }),
    { type: "result", subtype: "success", is_error: false, duration_ms: 1, duration_api_ms: 1, num_turns: 1, result: answer, stop_reason: "end_turn", total_cost_usd: 0, usage, modelUsage: {}, permission_denials: [], terminal_reason: "completed", user_message_uuid: line.uuid, ...tail() },
  ];
}

async function main(argv: string[]): Promise<void> {
  const at = argv.indexOf("--input-format");
  if (argv.includes("--version")) return void console.log(`${VERSION} (Claude Code)`);
  if (at < 0 || argv[at + 1] !== "stream-json") {
    console.error("the trial's stand-in answers no one-shot call");
    process.exit(1);
  }
  const log = process.env.TALK_LOG;
  if (!log) throw new Error("TALK_LOG names no file");
  const note = (line: LogLine) => appendFileSync(log, `${JSON.stringify(line)}\n`);
  const write = (out: object) => process.stdout.write(`${JSON.stringify(out)}\n`);
  note({ at: Date.now(), kind: "start" });
  const session = argv[argv.indexOf("--session-id") + 1] ?? crypto.randomUUID();
  let turn = 0;
  for await (const text of console) {
    if (!text.trim()) continue;
    const line = JSON.parse(text) as Line;
    if (line.type === "control_request") {
      const response = line.request?.subtype === "interrupt"
        ? { subtype: "success", request_id: line.request_id, response: { still_queued: [] } }
        : { subtype: "error", request_id: line.request_id, error: `the stand-in does not know ${line.request?.subtype}` };
      write({ type: "control_response", response });
    } else if (line.type === "user") {
      const said = textOf(line);
      note({ at: Date.now(), kind: "prompt", text: said });
      if (argv.includes("--replay-user-messages")) write({ ...line, isReplay: true, session_id: session, parent_tool_use_id: null });
      await Bun.sleep(THINK_MS);
      for (const out of turnLines(line, session, ++turn, said.includes(PROBE) ? PROBE_ANSWER : REPLY.join(" "))) write(out);
    }
  }
}

if (import.meta.main) await main(process.argv.slice(2));
