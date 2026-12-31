// A stand-in for Claude Code on GitHub's test Macs, which have no login (scripts/desktop.ci.voice.ts). `--version` answers as
// claude-manager's install needs; with `--input-format stream-json` it reads user lines and writes, in Claude Code's own form,
// a fixed answer to the few orders the voice job speaks. It knows nothing else: everything else is PASS.

const VERSION = "2.1.0";
const MODEL = "claude-stand-in";
/** Its partial text comes in parts of this many characters, so that step lines arrive cut up, as from the model. */
const PART = 7;

export const ORDERS = { write: "tulis halo dari suara di TextEdit", hand: "kerjakan laporan itu", wait: "tunggu di TextEdit" } as const;
export const WRITTEN = "halo dari suara";
export const WRITE_STEPS = ['app "TextEdit"', "key cmd+n", `type "${WRITTEN}"`] as const;
export const NEVER = "Tidak pernah ada";

const [APP, NEW, TYPE] = WRITE_STEPS;

/** By his words; a later round of an order begins with "Done:", and is answered by what is listed there. */
export function answerFor(prompt: string): string {
  const words = [...prompt.matchAll(/<<<([\s\S]*?)>>>/g)].at(-1)?.[1]?.trim();
  const done = /^Done:([\s\S]*?)\n\n/.exec(prompt)?.[1];
  if (done !== undefined) {
    if (words !== ORDERS.write || !done.includes(`- ${NEW}`)) return "PASS";
    return done.includes(`- ${TYPE}`) ? "DONE" : TYPE;
  }
  if (words === ORDERS.write) return `${APP}\n${NEW}\nLOOK`;
  if (words === ORDERS.wait) return `${APP}\nwait "${NEVER}"`;
  return "PASS";
}

interface Line { type?: string; uuid?: string; request_id?: string; request?: { subtype?: string }; message?: { content?: string | { type: string; text?: string }[] } }

/** What Claude Code writes for one line it reads. `turn` counts the user messages. */
export function replies(line: Line, session: string, turn: number): object[] {
  const tail = () => ({ session_id: session, uuid: crypto.randomUUID() });
  if (line.type === "control_request") {
    const response = line.request?.subtype === "interrupt"
      ? { subtype: "success", request_id: line.request_id, response: { still_queued: [] } }
      : { subtype: "error", request_id: line.request_id, error: `the stand-in does not know ${line.request?.subtype}` };
    return [{ type: "control_response", response }];
  }
  if (line.type !== "user") return [];
  const content = line.message?.content ?? "";
  const answer = answerFor(typeof content === "string" ? content : content.map((b) => b.text ?? "").join(""));
  const id = `msg_${turn}`;
  const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const stream = (event: object) => ({ type: "stream_event", event, parent_tool_use_id: null, ...tail() });
  const message = { id, type: "message", role: "assistant", model: MODEL, content: [] as object[], stop_reason: null, usage };
  return [
    { type: "system", subtype: "init", cwd: process.cwd(), tools: [], mcp_servers: [], model: MODEL, permissionMode: "default", claude_code_version: VERSION, capabilities: ["interrupt_receipt_v1"], ...tail() },
    stream({ type: "message_start", message }),
    stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    ...(answer.match(new RegExp(`[\\s\\S]{1,${PART}}`, "g")) ?? []).map((text) => stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })),
    { type: "assistant", message: { ...message, content: [{ type: "text", text: answer }] }, parent_tool_use_id: null, ...tail() },
    stream({ type: "content_block_stop", index: 0 }),
    stream({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage }),
    stream({ type: "message_stop" }),
    { type: "result", subtype: "success", is_error: false, duration_ms: 1, duration_api_ms: 1, num_turns: 1, result: answer, stop_reason: "end_turn", total_cost_usd: 0, usage, modelUsage: {}, permission_denials: [], terminal_reason: "completed", user_message_uuid: line.uuid, ...tail() },
  ];
}

async function main(argv: string[]): Promise<void> {
  const at = argv.indexOf("--input-format");
  if (at < 0 || argv[at + 1] !== "stream-json") return void console.log(`${VERSION} (Claude Code)`);
  const session = crypto.randomUUID();
  let turn = 0;
  for await (const text of console) {
    if (!text.trim()) continue;
    let line: Line;
    try {
      line = JSON.parse(text) as Line;
    } catch (err) {
      console.error(`stand-in claude: a line of ${text.length} characters is not JSON: ${(err as Error).message}`);
      continue;
    }
    if (line.type === "user") turn++;
    for (const out of replies(line, session, turn)) process.stdout.write(`${JSON.stringify(out)}\n`);
  }
}

if (import.meta.main) await main(process.argv.slice(2));
