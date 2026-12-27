// "Discussing again": reading the whole matter of a message or a request into the pending slot of chat.reply.ts. The ref stays a
// valid plain reply all along, so a matter that cannot be read still sends that one message.
import { useEffect, useSyncExternalStore } from "react";
import { matterBlock, type Matter } from "../../tasks/matter.line.ts";
import type { ReplyRef } from "../../tasks/reply.line.ts";
import { getJson } from "./api.client.ts";
import { getReply, setReply } from "./chat.reply.ts";
import { setFocusPick } from "./companion.focus.ts";
import { parseHash } from "./hash.route.ts";

/** A read this long without an answer counts as failed, so the strip never stays reading. */
const READ_MS = 20_000;
/** A request pressed on a list is forgotten when no chat has taken it in this time. */
const ASKED_MS = 10_000;

const latest = new Map<string, number>();

/** Makes `ref` pending at once and reads the matter around it. Whatever he picks or drops meanwhile wins. */
export function startMatter(chat: string, ref: ReplyRef, from: { message?: string; task?: number }): Promise<void> {
  const turn = (latest.get(chat) ?? 0) + 1;
  latest.set(chat, turn);
  setReply(chat, { ...ref, matter: "reading" });
  const waiting = () => latest.get(chat) === turn && getReply(chat)?.matter === "reading";
  return getJson<Matter>(`/api/managers/${encodeURIComponent(chat)}/matter`, from, AbortSignal.timeout(READ_MS)).then((m) => {
    matterBlock(m); // throws on an answer that could not be sent
    if (waiting()) setReply(chat, { ...ref, ...(m.task !== null && { task: m.task }), matter: { ...m, out: [] } });
  }).catch((e: unknown) => {
    console.warn(`read the matter of chat ${chat}, ${from.message ?? `T-${from.task}`}: ${(e as Error).message}`);
    if (waiting()) setReply(chat, { ...ref, matter: "failed" });
  });
}

/** Takes a piece out, or puts it back. The last one that goes along stays. */
export function toggle(chat: string, id: string): void {
  const ref = getReply(chat);
  const m = ref?.matter;
  if (!ref || typeof m !== "object") return;
  const out = m.out.includes(id) ? m.out.filter((x) => x !== id) : [...m.out, id];
  if (m.pieces.every((p) => out.includes(p.id))) return;
  setReply(chat, { ...ref, matter: { ...m, out } });
}

let asked: { task: number; title: string; at: number } | null = null;
const subs = new Set<() => void>();
const onAsked = (fn: () => void) => { subs.add(fn); return () => void subs.delete(fn); };
const getAsked = () => asked;
const setAsked = (next: typeof asked) => { asked = next; subs.forEach((f) => f()); };

/** Asks the chat that opens next to discuss this request again. */
export const askAgain = ({ task, title }: { task: number; title: string }): void => setAsked({ task, title, at: Date.now() });

/** The press on a row of My requests: goes where Ask goes, with the request's matter in place of the pointing line. */
export function discussRow(task: number, title: string, onAsk: () => void): void {
  onAsk();
  setFocusPick(null);
  askAgain({ task, title });
}

/** The open chat takes the request pressed on a list; `focus` puts the cursor in its box. */
export function useAsked(chat: string, readOnly: boolean, focus: () => void): void {
  const next = useSyncExternalStore(onAsked, getAsked, getAsked);
  useEffect(() => {
    if (!next || next !== asked) return;
    if (readOnly) return setAsked(null);
    // The page may still show the chat he is leaving: the address already names the one he goes to.
    const open = parseHash(location.hash).params.get("chat");
    if (open && open !== chat) return;
    setAsked(null);
    if (Date.now() - next.at > ASKED_MS) return;
    void startMatter(chat, { id: `T-${next.task}`, mine: true, at: null, text: next.title, task: next.task }, { task: next.task });
    focus();
  }, [next, chat, readOnly]);
}
