import { useSyncExternalStore } from "react";
import { call } from "@/lib/managers.client.ts";
import type { QuickCall, QuickOut } from "../../voice/quick.types.ts";

// The page's side of quick answers that is not about timing: the route, the note that travels with his words, and what the row shows.

const KINDS = new Set<string>(["say", "steps", "pass", "hold"] satisfies QuickOut["kind"][]);

export async function postQuick(c: QuickCall): Promise<QuickOut> {
  const out = await call<QuickOut>("POST", "/api/quick", c);
  // Only go and more are answered with words; anything else there is no answer.
  if ((c.do === "go" || c.do === "more") && !KINDS.has(out?.kind)) throw new Error(`/api/quick ${c.do}: not an answer`);
  return out;
}

/** Notes waiting for the send of the words they belong to (the chat's send takes only text). */
let notes: { chat: string; said: string; note: string; order?: string; typed?: true }[] = [];
const NOTES_MAX = 5;

/** `order` (`<page>:<turn>`): the order these words belong to; the chat then shows the message instead of the order.
 *  `typed`: he typed the words; such a note always names its order. */
export function stashNote(chat: string, said: string, note: string, order?: string, typed?: true): void {
  notes = [...notes, { chat, said, note, order, typed }].slice(-NOTES_MAX);
}

/** The bracketed lines of a message with words `text`: the note first, so what he points at stays the last line. The note is
 *  one line `By voice (order …): …`, or `On screen (order …): …` for typed words, the forms pointing.line.ts takes out again. */
export function withNote(chat: string, text: string, context: string | undefined): string | undefined {
  const i = notes.findIndex((n) => n.chat === chat && text.includes(n.said));
  if (i < 0) return context;
  const [{ note, order, typed }] = notes.splice(i, 1) as [(typeof notes)[number]];
  const line = `${typed ? "On screen" : "By voice"}${order ? ` (order ${order})` : ""}: ${note.replace(/\s*[\r\n]+\s*/g, " ")}`;
  return context ? `${line}]\n\n[${context}` : line;
}

export interface QuickRowState {
  managerId: string;
  /** The order's turn: the same row while it holds, whatever its words become. With `page` it names the order. */
  turn: number;
  page: string;
  /** His turn, or the message that follows, carries the words: the chat leaves the order to the row. */
  inTurn?: true;
  /** He typed the words: they stand in the chat already. */
  typed?: true;
  /** The sentence said after the steps. */
  said?: string;
  heard: string;
  mac: string;
  /** The step that runs now. step, did, unsure and why are already in the owner's words (quick.say.ts). */
  step: string | null;
  did: string[];
  /** Sent, but nothing shows that it worked. */
  unsure: string[];
  /** null while it runs. */
  end: null | { how: "done" | "stopped" | "lost" } | { how: "not-done"; why: string };
  stop: () => void;
}

let row: QuickRowState | null = null;
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const onQuickRow = subscribe;
export const getQuickRow = (): QuickRowState | null => row;
export const useQuickRow = (): QuickRowState | null => useSyncExternalStore(subscribe, getQuickRow, getQuickRow);
/** Stops the order of `managerId`'s chat, when one still runs. */
export function stopQuickRow(managerId: string): void {
  if (row?.managerId === managerId && !row.end) row.stop();
}
export function setQuickRow(next: QuickRowState | null): void {
  row = next;
  subs.forEach((f) => f());
}
