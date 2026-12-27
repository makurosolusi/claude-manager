// The block that opens a message sent as a reply: which message it answers, its time and a capped quote of it, then a blank
// line and the owner's words. Every reader of his words takes the block out, so the quote never counts as something he said.
// The "Discussing again" block is the same thing with several messages in it (matter.line.ts writes its pieces).
// Pure: the host and the page both use it.

import type { RequestState } from "./requests.types.ts";

export interface ReplyRef {
  /** Id of the source message. */
  id: string;
  /** True when the source is the owner's own message, false for the manager's. */
  mine: boolean;
  /** When the source was sent (ISO), or null when unknown. */
  at: string | null;
  /** The whole source message. */
  text: string;
  /** The selected words, when he replies to a part only. */
  part?: string;
  /** Number of the request his answer is about: the one the part, or the whole message, reports on. */
  task?: number;
}

/** A block as read back from a sent message; `at` is the owner's local time as written ("2026-12-25 14:03"). */
export interface Reply {
  id: string; mine: boolean; part: boolean; at: string | null; task: number | null; quote: string;
  /** Set for a "Discussing again" block: `id`, `mine` and `at` are then its first piece's, and `quote` holds all pieces. */
  matter?: { state: RequestState | null; left: number };
}

const WHOLE_MAX = 280;
const PART_MAX = 1000;
const QUOTE_LINES_MAX = 6;

const ID = "[A-Za-z0-9_-]{1,80}";
export const ID_ONLY = new RegExp(`^${ID}$`);
const HEADER = `\\[Replying to (part of )?(your|my) message(?: of (\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}))? \\((${ID})\\)(?: about T-([1-9]\\d{0,8}))?\\]`;
const LEADING = new RegExp(`^\\s*${HEADER}((?:\\n> [^\\n]*)+)(?:\\s*$|\\n\\n)`);
const MATTER = "\\[Discussing again(?: T-(\\d{1,9}) \\(([a-z]{2,20})\\))?: (\\d{1,3}) messages?(?:, (\\d{1,4}) left out)?\\]";
// `>` without its space counts too: a trimmed empty line must not turn the whole matter into his words.
export const MATTER_LEADING = new RegExp(`^\\s*(${MATTER})((?:\\n>[^\\n]*)+)(?:\\s*$|\\n\\n)`);
/** The line that opens one piece of a matter, without its quote mark. */
export const PIECE = new RegExp(`^-- (my order|my message|your answer)(?: of (\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}))? \\((${ID})\\)(, shortened)?$`, "m");
const ANYWHERE = new RegExp(`^(?:${HEADER}|${MATTER})(?:\\n>[^\\n]*)*$`, "gm");
const HEADER_LIKE = /^[\s>]*\[(?:Replying to (?:part of )?(?:your|my) message|Discussing again)\b/i;
/** What would make a message with this quote in it read as pasted to its end, or as written by the app or a machine. */
const UNSAFE = /`{3,}|\[claude-manager\]|# project brain \(claude-manager\)|<(?=\/?(?:pasted_content|task-notification|agent-message|cross-session|teammate-message|system-reminder|command-name))/gi;

/** The line that ends a message sent while the manager was working: its `[re:…]` mark names the message by this. One elsewhere is his own text. */
const REF_LINE = /(?:\n+|^)\[msg [0-9a-f]{6}\]\s*$/;

/** What goes directly after his words in a message sent mid-turn: the first 6 characters of its uuid. */
export function refLine(uuid: string): string {
  const ref = uuid.slice(0, 6).toLowerCase();
  if (!/^[0-9a-f]{6}$/.test(ref)) throw new Error(`refLine: ${JSON.stringify(uuid.slice(0, 40))} is not a message uuid`);
  return `\n\n[msg ${ref}]`;
}

export const stripRef = (text: string): string => text.replace(REF_LINE, "");

/** Stored text with every reply block and its quote gone, wherever it stands, and the ref line that ends it; his own `> ` lines stay. */
export function stripReply(text: string): string {
  const bare = stripRef(text);
  const out = bare.replace(ANYWHERE, "");
  return out === bare ? bare : out.replace(/\n{3,}/g, "\n\n").trim();
}

/** A sent message as the reply it opens with (null when it has none) and, apart, the rest of it, without its ref line. */
export function splitReply(text: string): { reply: Reply | null; text: string } {
  const bare = stripRef(text);
  const m = LEADING.exec(bare);
  if (!m) return splitMatter(bare);
  const reply = { id: m[4]!, mine: m[2] === "my", part: !!m[1], at: m[3] ?? null, task: m[5] ? Number(m[5]) : null, quote: m[6]!.slice(1).replace(/^> /gm, "") };
  return { reply, text: bare.slice(m[0].length) };
}

function splitMatter(bare: string): { reply: Reply | null; text: string } {
  const m = MATTER_LEADING.exec(bare);
  if (!m) return { reply: null, text: bare };
  const quote = m[6]!.slice(1).replace(/^> ?/gm, "");
  const first = PIECE.exec(quote);
  const reply = {
    id: first?.[3] ?? "", mine: !!first?.[1]!.startsWith("my"), part: false, at: first?.[2] ?? null, task: m[2] ? Number(m[2]) : null, quote,
    matter: { state: (m[3] ?? null) as RequestState | null, left: Number(m[5] ?? 0) },
  };
  return { reply, text: bare.slice(m[0].length) };
}

/** The lines of a source that are safe to put behind a quote mark. */
export function safeLines(source: string): string[] {
  let safe = stripReply(source);
  // Until nothing changes: taking one out can join the pieces of another.
  for (let next = safe.replace(UNSAFE, ""); next !== safe; next = safe.replace(UNSAFE, "")) safe = next;
  return safe.split(/\r\n|[\r\n\p{Zl}\p{Zp}]/u).filter((l) => !HEADER_LIKE.test(l));
}

function quoted(source: string, max: number): string[] {
  const all = safeLines(source).filter((l) => l.trim()).join("\n");
  const lines = all.slice(0, max).split("\n");
  const cut = all.length > max || lines.length > QUOTE_LINES_MAX;
  const kept = lines.slice(0, QUOTE_LINES_MAX);
  if (cut || !all) kept.push(`${kept.pop()!.trimEnd()}…`);
  return kept;
}

const two = (n: number): string => String(n).padStart(2, "0");

/** " of 2026-12-25 14:03" in local time; "" when the time is unknown. */
export function when(at: string | null): string {
  const d = new Date(at ?? "");
  return Number.isNaN(d.getTime()) ? "" : ` of ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The block to put directly in front of his words: it ends with the blank line. */
export function replyBlock(r: ReplyRef): string {
  if (!ID_ONLY.test(r.id)) throw new Error(`replyBlock: message id ${JSON.stringify(r.id.slice(0, 80))} cannot be written into a reply`);
  const header = `[Replying to ${r.part === undefined ? "" : "part of "}${r.mine ? "my" : "your"} message${when(r.at)} (${r.id})${r.task === undefined ? "" : ` about T-${r.task}`}]`;
  const lines = quoted(r.part ?? r.text, r.part === undefined ? WHOLE_MAX : PART_MAX);
  return `${header}\n${lines.map((l) => `> ${l}`).join("\n")}\n\n`;
}
