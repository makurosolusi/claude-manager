// The `claude` of the trial (scripts/voice.talk.check.ts). For the manager's session it writes each prompt it gets, with the time,
// into the log and answers one fixed text of about 15 s when spoken; the app's own notes get an empty answer. For the quick answer
// it judges what is meant for the manager by who says it in the case: the real small model needs a login, and the app takes none
// over from outside. So the trial shows what the app does with a right verdict, not whether the verdict is right; every question
// stands in the log for the real model.
import { appendFileSync, readFileSync } from "node:fs";
import { alike, NOTE_MARK, ownWords, REPLY, SAME, within, type Prompt } from "./judge.ts";

/** Part of a message that only proves that the log is written; it is no message of a case. */
export const PROBE = "talk-log-probe";
const PROBE_ANSWER = "Tercatat.";
const VERSION = "2.1.345";
const MODEL = "claude-stand-in";
/** The real small model takes this long. */
const QUICK_MS = 1_200;
/** How the system prompt of the quick answer begins (src/voice/quick.words.ts). */
export const QUICK_BEGIN = "You answer a person who speaks to a manager";

export type LogLine = { at: number; kind: "start" } | { at: number; kind: "prompt" | "note"; text: string }
  | { at: number; kind: "quick"; asked: string; answer: "PASS" | "HOLD" | "cut" };

/** "note": the app wrote it by itself, for example that an order is not filed yet. A note may also ride ahead of his words; then the
 *  app's mark for a message of his stands at the end, and it is a prompt. */
export const kindOf = (text: string): "prompt" | "note" => (text.startsWith(NOTE_MARK) && !/\n\[msg \w+\]\s*$/.test(text) ? "note" : "prompt");

/** What was sent to the manager since `since`: no note of the app and no probe. */
export const promptsOf = (lines: readonly LogLine[], since: number): Prompt[] =>
  lines.flatMap((l) => (l.kind === "prompt" && l.at >= since && !l.text.includes(PROBE) ? [{ at: l.at, text: ownWords(l.text) }] : []));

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

/** The shell file the app starts as `claude`. */
export const shimText = (o: { log: string; scene: string }): string => [
  "#!/bin/sh",
  `TALK_LOG=${quoted(o.log)}; TALK_SCENE=${quoted(o.scene)}; export TALK_LOG TALK_SCENE`,
  `exec ${quoted(process.execPath)} ${quoted(import.meta.path)} "$@"`,
  "",
].join("\n");

/** Who says what in the case that runs, and how long the manager thinks; the check writes it before each case. */
export interface Scene { owner: readonly string[]; others: readonly string[]; thinkMs: number; /** This sentence of his counts also with other people's words around it. */ amid?: string }

/** The words of the last question in a prompt of the quick answer. */
export const askedWords = (prompt: string): string => [...prompt.matchAll(/<<<([\s\S]*?)>>>/g)].at(-1)?.[1]?.trim() ?? "";

/** What the small model should say about `words`: PASS for a sentence of his, also for one that is not finished yet; HOLD for
 *  everybody else's and for what nobody of the case said. */
export function quickAnswer(words: string, scene: Scene): "PASS" | "HOLD" {
  if (scene.amid && within(scene.amid, words) >= SAME) return "PASS";
  const near = (all: readonly string[]) => Math.max(0, ...all.map((s) => Math.max(alike(s, words), within(words, s) * PART)));
  const owner = near(scene.owner);
  return owner >= SAME && owner >= near(scene.others) ? "PASS" : "HOLD";
}
/** Words that all stand in a sentence are a part of it, which counts a little less than the whole sentence. */
const PART = 0.9;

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
  const quick = argv.some((a) => a.startsWith(QUICK_BEGIN));
  const scene = (): Scene => JSON.parse(readFileSync(process.env.TALK_SCENE!, "utf8")) as Scene;
  let turn = 0;
  /** Ends the question that waits for its answer. */
  let cut = (): void => {};
  for await (const text of console) {
    if (!text.trim()) continue;
    const line = JSON.parse(text) as Line;
    if (line.type === "control_request") {
      const response = line.request?.subtype === "interrupt"
        ? { subtype: "success", request_id: line.request_id, response: { still_queued: [] } }
        : { subtype: "error", request_id: line.request_id, error: `the stand-in does not know ${line.request?.subtype}` };
      write({ type: "control_response", response });
      if (line.request?.subtype === "interrupt") cut();
    } else if (line.type === "user" && quick) {
      const asked = askedWords(textOf(line)), n = ++turn;
      const answer = (kind: "PASS" | "HOLD" | "cut") => {
        clearTimeout(timer);
        cut = () => {};
        note({ at: Date.now(), kind: "quick", asked, answer: kind });
        for (const out of turnLines(line, session, n, kind === "cut" ? "" : kind)) write(out);
      };
      const timer = setTimeout(() => answer(quickAnswer(asked, scene())), QUICK_MS);
      cut = () => answer("cut");
    } else if (line.type === "user") {
      const said = textOf(line), kind = kindOf(said);
      note({ at: Date.now(), kind, text: said });
      if (argv.includes("--replay-user-messages")) write({ ...line, isReplay: true, session_id: session, parent_tool_use_id: null });
      const quickly = kind === "note" ? "" : said.includes(PROBE) ? PROBE_ANSWER : null; // nothing of a note's answer is read aloud
      if (quickly === null) await Bun.sleep(scene().thinkMs);
      for (const out of turnLines(line, session, ++turn, quickly ?? REPLY.join(" "))) write(out);
    }
  }
}

if (import.meta.main) await main(process.argv.slice(2));
