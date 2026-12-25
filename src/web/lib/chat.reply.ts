// The message the owner is replying to: one per chat, kept in this browser until it is sent or dropped, and written in
// front of his words as the reply block (tasks/reply.line.ts).
import { useSyncExternalStore } from "react";
import { replyBlock, splitReply, type Reply, type ReplyRef } from "../../tasks/reply.line.ts";
import { plainText } from "../../tasks/questions.detect.ts";
import { titleText } from "../../control/message.mark.ts";
import { splitPointing } from "./companion.focus.ts";

/** More than a quote ever holds, so a long message does not fill the browser's storage. */
const KEPT_CHARS = 2000;

const keyOf = (chat: string): string => `cm.reply.${chat}`;
const held = new Map<string, ReplyRef | null>();
const subs = new Set<() => void>();

function load(chat: string): ReplyRef | null {
  try {
    const v = JSON.parse(localStorage.getItem(keyOf(chat)) ?? "null") as Partial<ReplyRef> | null;
    return typeof v?.id === "string" && typeof v.text === "string" && typeof v.mine === "boolean" ? (v as ReplyRef) : null;
  } catch { return null; /* no storage, or a corrupt entry: nothing is pending */ }
}

export function getReply(chat: string): ReplyRef | null {
  if (!held.has(chat)) held.set(chat, load(chat));
  return held.get(chat)!;
}

export function setReply(chat: string, ref: ReplyRef | null): void {
  const next = ref && { ...ref, text: ref.text.slice(0, KEPT_CHARS), ...(ref.part !== undefined && { part: ref.part.slice(0, KEPT_CHARS) }) };
  held.set(chat, next);
  try {
    if (next) localStorage.setItem(keyOf(chat), JSON.stringify(next));
    else localStorage.removeItem(keyOf(chat));
  } catch { /* storage unavailable: the reply stays for this page only */ }
  subs.forEach((f) => f());
}

const onReply = (fn: () => void): (() => void) => { subs.add(fn); return () => void subs.delete(fn); };

export function useReply(chat: string): ReplyRef | null {
  const get = () => getReply(chat);
  return useSyncExternalStore(onReply, get, get);
}

/** Whether a message's id can be written into a reply block. */
export const canReplyTo = (id: string): boolean => /^[A-Za-z0-9_-]{1,80}$/.test(id);

const refOf = (r: Reply): ReplyRef => ({ id: r.id, mine: r.mine, at: r.at && r.at.replace(" ", "T"), text: r.quote, ...(r.part ? { part: r.quote } : {}) });

/** Makes a reply pending again, never over one he picked meanwhile. */
const restore = (chat: string, ref: ReplyRef): void => { if (!getReply(chat)) setReply(chat, ref); };

/** A sent message going back into the box: its reply is pending again, and his words are returned. */
export function takeReply(chat: string, sent: string): string {
  const { reply, text } = splitReply(sent);
  if (reply) restore(chat, refOf(reply));
  return text;
}

/**
 * Sends `text` with the pending reply in front of it; a send that fails makes the reply pending again, unless another was
 * picked meanwhile. A command (`/…`) goes as it is, or it would no longer be one.
 */
export function sendWithReply(chat: string, text: string, send: (sent: string) => Promise<boolean>): Promise<boolean> {
  const ref = getReply(chat);
  if (!ref || text.trimStart().startsWith("/")) return send(text);
  const sent = replyBlock(ref) + text;
  setReply(chat, null);
  return send(sent).then(
    (ok) => { if (!ok) restore(chat, ref); return ok; },
    (e: unknown) => { restore(chat, ref); throw e; },
  );
}

/**
 * A failed message going out again carries its own reply, so the same one (made pending again when it failed) must not go
 * with the next message too.
 */
export function dropCarried(chat: string, sent: string | undefined): void {
  const ref = getReply(chat);
  if (ref && sent?.startsWith(replyBlock(ref))) setReply(chat, null);
}

const FENCE = /^[ \t]*(```|~~~)[^\n]*(?:\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|$(?![\s\S]))|$)/gm;
const FENCE_LINE = /^[ \t]*(?:```|~~~).*$/gm;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/gm;
const TABLE_ROW = /^\s*\|(.+)\|\s*$/gm;
const LIST_MARK = /^[ \t]*(?:[-*+•]|\d+[.)])[ \t]+/gm;

/** Plain words for what is drawn around a reply; the markdown kept in the sent message is left alone. */
export const previewWords = (text: string): string => plainText(text.replace(FENCE, " ").replace(FENCE_LINE, " ").replace(TABLE_RULE, " ").replace(TABLE_ROW, "$1").replace(/\|/g, " ").replace(LIST_MARK, ""))
  .replace(/(^|\s)@(?=\S)/g, "$1").replace(/\s+/g, " ").trim();

/** A message's own words on one line: no reply quote, pointing line, task marks or `@` of a mention. */
export const gist = (text: string): string => previewWords(titleText(splitPointing(splitReply(text).text).text));
