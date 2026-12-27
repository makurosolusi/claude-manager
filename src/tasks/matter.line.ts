// The "Discussing again" block: every message of one matter, quoted, in front of the owner's new words. This writes its
// pieces and reads them back; reply.line.ts recognises the block, so its readers never take the quote for something he said.
// Pure: the host and the page both use it.

import type { AttachmentRef } from "../attachments/attachments.types.ts";
import { ID_ONLY, MATTER_LEADING, PIECE, safeLines, when } from "./reply.line.ts";
import type { RequestState } from "./requests.types.ts";

export interface Piece {
  id: string;
  mine: boolean;
  /** ISO from the host; as read back from a block, the local time written there ("2026-12-25 14:03"). */
  at: string | null;
  kind: "order" | "said" | "answer";
  text: string;
  /** True when the text is shortened. */
  cut?: true;
  /** The message's own pictures, for the list; the block does not write them. */
  images?: AttachmentRef[];
}

export interface Matter {
  /** The request, or null for a talk. */
  task: number | null;
  name: string | null;
  state: RequestState | null;
  pieces: Piece[];
  /** How many messages the size cap dropped. */
  left: number;
}

const WORDS = { order: "my order", said: "my message", answer: "your answer" } as const;

function cleanOnce(text: string): string {
  // The space keeps a line of the source from being read as the start of another piece.
  const lines = safeLines(text).map((l) => (/^-- (?:my|your) /.test(l) ? ` ${l}` : l));
  return lines.join("\n").replace(/^\s*\n/, "").trimEnd();
}

/** A source message made safe to quote. Cleaning it again changes nothing. */
export function cleanPiece(text: string): string {
  let out = text;
  // Until nothing changes: a new line break can bring a block or a ref line to where it is taken out.
  for (let next = cleanOnce(out); next !== out; next = cleanOnce(out)) out = next;
  return out;
}

function pieceLines(p: Piece): string[] {
  if (!ID_ONLY.test(p.id)) throw new Error(`matterBlock: message id ${JSON.stringify(p.id.slice(0, 80))} cannot be written into a block`);
  const text = cleanPiece(p.text);
  return [`-- ${WORDS[p.kind]}${when(p.at)} (${p.id})${p.cut ? ", shortened" : ""}`, ...(text ? text.split("\n") : [])];
}

/** The block to put directly in front of his words: it ends with the blank line. `out` holds the ids of the pieces he took out. */
export function matterBlock(m: Matter, out: readonly string[] = []): string {
  const pieces = m.pieces.filter((p) => !out.includes(p.id));
  const about = m.task === null ? "" : ` T-${m.task} (${m.state})`;
  if (!pieces.length) throw new Error(`matterBlock: no message left to send for${about || " this talk"}`);
  if (m.task !== null && !m.state) throw new Error(`matterBlock: the state of T-${m.task} is missing`);
  const header = `[Discussing again${about}: ${pieces.length} message${pieces.length === 1 ? "" : "s"}${m.left ? `, ${m.left} left out` : ""}]`;
  return `${header}\n${pieces.flatMap(pieceLines).map((l) => `> ${l}`).join("\n")}\n\n`;
}

/** The pieces in the quote of a block that splitReply read. */
export function piecesOf(quote: string): Piece[] {
  const pieces: (Piece & { lines: string[] })[] = [];
  for (const line of quote.split("\n")) {
    const m = PIECE.exec(line);
    if (!m) pieces.at(-1)?.lines.push(line);
    else {
      const kind = m[1] === WORDS.order ? "order" : m[1] === WORDS.said ? "said" : "answer";
      pieces.push({ id: m[3]!, mine: kind !== "answer", at: m[2] ?? null, kind, text: "", ...(m[4] ? { cut: true as const } : {}), lines: [] });
    }
  }
  return pieces.map(({ lines, ...p }) => ({ ...p, text: lines.join("\n") }));
}

/** A message with its matter block cut down to the header, for places that keep his words and have little room. */
export function shortBlock(text: string): string {
  return text.replace(MATTER_LEADING, (_, header: string) => `${header}\n> …\n\n`);
}
