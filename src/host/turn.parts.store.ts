// Where each joined turn's message starts, per Claude session, so a reloaded chat and the transcript reader draw it as the live chat did.
// Offsets only, never text. Written by the host at delivery; the app-dir floor keeps agents from writing here. It stays after a chat is
// forgotten, as the transcript it explains does.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { MAX_TEXT_CHARS, type TranscriptPage } from "../managers/transcript.read.ts";
import { turnMessages, type TurnParts, type TurnTail } from "../managers/turn.parts.ts";
import { APP_MARK } from "../policy/policy.orders.delivered.ts";

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const dir = () => join(appDir(), "host", "turn-parts");
const pathOf = (session: string): string | null => (ID_RE.test(session) ? join(dir(), `${session}.jsonl`) : null);

/**
 * The parts of `body`: `text` as delivered, or with the app's `outage` note and first-turn briefing before it. Null when the text says it
 * all: nothing was put in front, and it does not open like a note of the app.
 */
export function partsOf(body: string, text: string, outage: string, tail?: TurnTail): TurnParts | null {
  const start = body.length - text.length;
  const from = outage ? outage.length + 2 : 0; // the blank line after it
  const at = tail && body.length - tail.chars;
  if (start <= from && !at && !(tail?.his && text.startsWith(APP_MARK))) return null;
  return { len: body.length, ...(start > from ? { brief: [from, start] } : {}), ...(at === undefined ? {} : { at }), ...(tail?.his ? { his: true } : {}) };
}

/** Keeps the parts of turn `uuid` in `session`. Throws on an I/O error. */
export function recordParts(session: string, uuid: string, parts: TurnParts): void {
  const path = pathOf(session);
  if (!path) throw new Error("record turn parts: bad session id");
  assertTestWriteSafe(path);
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  appendFileSync(path, `${JSON.stringify({ uuid, ...parts })}\n`, { mode: 0o600 });
}

function readParts(session: string): Map<string, TurnParts> {
  const out = new Map<string, TurnParts>();
  const path = pathOf(session);
  if (!path) return out;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return out;
    throw new Error(`read ${path}: ${(err as Error).message}`, { cause: err });
  }
  for (const line of text.split("\n").filter(Boolean)) {
    try {
      const { uuid, ...parts } = JSON.parse(line) as TurnParts & { uuid: string };
      if (typeof uuid === "string" && typeof parts.len === "number") out.set(uuid, parts);
    } catch {
      continue; // a line cut by a full disk or a kill: that turn is drawn in one piece
    }
  }
  return out;
}

/** `page` with every user turn as the chat draws it; parts that cannot be read leave the turns in one piece (logged, never fatal). */
export function withTurnParts(page: TranscriptPage, session: string): TranscriptPage {
  let parts = new Map<string, TurnParts>();
  try {
    parts = readParts(session);
  } catch (err) {
    console.error(`transcript of ${session}: reading the turn parts failed: ${(err as Error).message}`);
  }
  return { ...page, items: page.items.flatMap((m) => (m.role === "user" ? turnMessages(m, parts.get(m.id), MAX_TEXT_CHARS) : m)) };
}
