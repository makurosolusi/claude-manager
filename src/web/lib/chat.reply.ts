// The message the owner is replying to: one per chat, kept in this browser until it is sent or dropped, and written in
// front of his words as the reply block (tasks/reply.line.ts).
import { useSyncExternalStore } from "react";
import { replyBlock, splitReply, type Reply, type ReplyRef } from "../../tasks/reply.line.ts";
import { plainText } from "../../tasks/questions.detect.ts";
import { titleText } from "../../control/message.mark.ts";
import { splitPointing } from "./companion.focus.ts";
import { chatDraftKey, loadDraft } from "./chat.draft.ts";

/** More than a quote ever holds, so a long message does not fill the browser's storage. */
const KEPT_CHARS = 2000;

const keyOf = (chat: string): string => `cm.reply.${chat}`;
const held = new Map<string, ReplyRef | null>();
const subs = new Set<() => void>();

function load(chat: string): ReplyRef | null {
  try {
    const v = JSON.parse(localStorage.getItem(keyOf(chat)) ?? "null") as Partial<ReplyRef> | null;
    if (typeof v?.id !== "string" || typeof v.text !== "string" || typeof v.mine !== "boolean") return null;
    const { task, ...ref } = v as ReplyRef;
    return Number.isSafeInteger(task) && task! > 0 ? { ...ref, task } : ref;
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

const refOf = (r: Reply): ReplyRef => ({ id: r.id, mine: r.mine, at: r.at && r.at.replace(" ", "T"), text: r.quote, ...(r.part ? { part: r.quote } : {}), ...(r.task === null ? {} : { task: r.task }) });

/**
 * Makes a failed send's reply pending again, never over one he picked meanwhile, nor when other words than `text` stand in the
 * chat's box. `box` gives those, null once its box is off the screen: the kept draft has them then.
 */
function restore(chat: string, ref: ReplyRef, text: string, box: () => string | null): void {
  const stands = (box() ?? loadDraft(chatDraftKey(chat))?.text ?? "").trim();
  if (!getReply(chat) && (!stands || stands === text.trim())) setReply(chat, ref);
}

/**
 * A sent message going back into the box, where `typed` stands now; returns its words. Into an empty box its own reply (or none)
 * comes with it. Mixed with other words, a reply stays only when both answer that same message, so no words answer a message
 * they were not written for.
 */
export function takeReply(chat: string, sent: string, typed: string): string {
  const { reply, text } = splitReply(sent);
  const own = reply && refOf(reply);
  const pending = getReply(chat);
  if (!typed.trim()) setReply(chat, own);
  else if (pending && !(own && replyBlock(pending) === replyBlock(own))) setReply(chat, null);
  return text;
}

/**
 * Sends `text` with the pending reply in front of it; a send that fails makes the reply pending again (see `restore`).
 * A command (`/…`) goes as it is, or it would no longer be one.
 */
export function sendWithReply(chat: string, text: string, send: (sent: string) => Promise<boolean>, box: () => string | null): Promise<boolean> {
  const ref = getReply(chat);
  if (!ref || text.trimStart().startsWith("/")) return send(text);
  const sent = replyBlock(ref) + text;
  setReply(chat, null);
  return send(sent).then(
    (ok) => { if (!ok) restore(chat, ref, text, box); return ok; },
    (e: unknown) => { restore(chat, ref, text, box); throw e; },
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

// Matched against one trimmed line at a time: patterns that run across lines get super-linear on blank ones.
const FENCE_MARK = /^(?:```|~~~)/;
const TABLE_RULE = /^(?:\|[ \t]*)?:?-{3,}:?(?:[ \t]*\|[ \t]*:?-{3,}:?)+(?:[ \t]*\|)?$/;
const LIST_MARK = /^(?:[-*+•]|\d+[.)])[ \t]+/gm;
const unbar = (line: string): string => line.replace(/\|/g, " ");

/** The first KEPT_CHARS or so of a text's prose lines, without fences or table drawing; apart, its first line of code. */
function proseOf(text: string): { said: string; code: string } {
  const said: string[] = [];
  let size = 0, fence = "", code = "", table = false;
  for (const line of text.split("\n")) {
    if (size >= KEPT_CHARS) break;
    const t = line.trim().slice(0, KEPT_CHARS);
    const mark = FENCE_MARK.exec(t)?.[0];
    if (fence) {
      if (t === fence) fence = "";
      else code ||= t;
    } else if (mark) fence = mark;
    else if (TABLE_RULE.test(t)) {
      table = true;
      if (said.length) said[said.length - 1] = unbar(said[said.length - 1]!); // the header row stands above the rule
    } else if (t) {
      table &&= t.includes("|");
      said.push(table || t.startsWith("|") ? unbar(t) : t);
      size += t.length;
    } else table = false;
  }
  return { said: said.join("\n"), code };
}

/** Plain words for what is drawn around a reply; the markdown kept in the sent message is left alone. */
export function previewWords(text: string): string {
  const { said, code } = proseOf(text);
  const words = plainText(said.replace(LIST_MARK, "")).replace(/(^|\s)@(?=\S)/g, "$1");
  return (words.trim() ? words : code).replace(/\s+/g, " ").trim();
}

/** A message's own words on one line: no reply quote, pointing line, task marks or `@` of a mention. */
export const gist = (text: string): string => previewWords(titleText(splitPointing(splitReply(text).text).text));
