// The message the owner is replying to: one per chat, kept in this browser until it is sent or dropped, and written in
// front of his words as the reply block (tasks/reply.line.ts).
import { useSyncExternalStore } from "react";
import { ID_ONLY, replyBlock, splitReply, type Reply, type ReplyRef } from "../../tasks/reply.line.ts";
import { matterBlock, piecesOf, type Matter, type Piece } from "../../tasks/matter.line.ts";
import { plainText } from "../../tasks/questions.detect.ts";
import { titleText } from "../../control/message.mark.ts";
import { splitPointing } from "./companion.focus.ts";
import { chatDraftKey, loadDraft } from "./chat.draft.ts";
import { shortOf } from "../../attachments/pasted.text.ts";

/** More than a quote ever holds, so a long message does not fill the browser's storage. */
const KEPT_CHARS = 2000;

/** How long a send waits for a matter still being read, before it goes as a plain reply. */
const READ_WAIT_MS = 5000;

/** The pending reply. With `matter` it is "Discussing again": still reading, not readable, or the pieces and those taken out. */
export type PendingRef = ReplyRef & { matter?: "reading" | "failed" | (Matter & { out: string[] }) };

const keyOf = (chat: string): string => `cm.reply.${chat}`;
const held = new Map<string, PendingRef | null>();
const subs = new Set<() => void>();

const KINDS: readonly string[] = ["order", "said", "answer"] satisfies Piece["kind"][];

const soundPiece = (p: Piece | null): boolean => !!p && ID_ONLY.test(String(p.id)) && typeof p.text === "string" && KINDS.includes(p.kind);

/** A saved matter without its broken pieces; null when nothing of it could be sent. */
function soundMatter(m: PendingRef["matter"]): PendingRef["matter"] | null {
  if (typeof m !== "object" || !Array.isArray(m?.pieces) || !Array.isArray(m.out) || (m.task !== null && !m.state)) return null;
  const pieces = m.pieces.filter(soundPiece);
  const out = m.out.filter((id) => typeof id === "string");
  return pieces.some((p) => !out.includes(p.id)) ? { ...m, pieces, out } : null;
}

function load(chat: string): PendingRef | null {
  try {
    const v = JSON.parse(localStorage.getItem(keyOf(chat)) ?? "null") as Partial<PendingRef> | null;
    if (typeof v?.id !== "string" || !ID_ONLY.test(v.id) || typeof v.text !== "string" || typeof v.mine !== "boolean") return null;
    const { task, matter, ...ref } = v as PendingRef;
    // A read does not outlive its page: one saved while reading is a plain reply now.
    const read = matter === "failed" ? matter : soundMatter(matter);
    const kept = read ? { ...ref, matter: read } : ref;
    return Number.isSafeInteger(task) && task! > 0 ? { ...kept, task } : kept;
  } catch { return null; /* no storage, or a corrupt entry: nothing is pending */ }
}

export function getReply(chat: string): PendingRef | null {
  if (!held.has(chat)) held.set(chat, load(chat));
  return held.get(chat)!;
}

export function setReply(chat: string, ref: PendingRef | null): void {
  const next = ref && { ...ref, text: shortOf(ref.text).slice(0, KEPT_CHARS),...(ref.part !== undefined && { part: ref.part.slice(0, KEPT_CHARS) }) };
  held.set(chat, next);
  try {
    if (next) localStorage.setItem(keyOf(chat), JSON.stringify(next));
    else localStorage.removeItem(keyOf(chat));
  } catch { /* storage unavailable: the reply stays for this page only */ }
  subs.forEach((f) => f());
}

const onReply = (fn: () => void): (() => void) => { subs.add(fn); return () => void subs.delete(fn); };

export function useReply(chat: string): PendingRef | null {
  const get = () => getReply(chat);
  return useSyncExternalStore(onReply, get, get);
}

/** Whether a message's id can be written into a reply block. */
export const canReplyTo = (id: string): boolean => /^[A-Za-z0-9_-]{1,80}$/.test(id);

const iso = (at: string | null): string | null => at && at.replace(" ", "T");

/** The block that goes in front of his words: the matter's pieces he kept, else the plain reply. */
export const blockOf = (ref: PendingRef): string => (typeof ref.matter === "object" ? matterBlock(ref.matter, ref.matter.out) : replyBlock(ref));

function refOf(r: Reply): PendingRef | null {
  const task = r.task === null ? {} : { task: r.task };
  if (!r.matter) return { id: r.id, mine: r.mine, at: iso(r.at), text: r.quote, ...(r.part ? { part: r.quote } : {}), ...task };
  const pieces = piecesOf(r.quote).map((p) => ({ ...p, at: iso(p.at) }));
  if (!pieces.length) return null;
  return { id: r.id, mine: r.mine, at: iso(r.at), text: pieces[0]!.text, ...task, matter: { task: r.task, name: null, state: r.matter.state, pieces, left: r.matter.left, out: [] } };
}

/**
 * Makes a failed send's reply pending again, never over one he picked meanwhile, nor when other words than `text` stand in the
 * chat's box. `box` gives those, null once its box is off the screen: the kept draft has them then.
 */
function restore(chat: string, ref: PendingRef, text: string, box: () => string | null): void {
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
  else if (pending && !(own && blockOf(pending) === blockOf(own))) setReply(chat, null);
  return text;
}

/**
 * Sends `text` with the pending reply in front of it; a send that fails makes the reply pending again (see `restore`).
 * A command (`/…`) goes as it is, or it would no longer be one.
 * A message that has to wait is put on screen by `show`, which returns how to take it off again just before it goes.
 */
export function sendWithReply(chat: string, text: string, send: (sent: string) => Promise<boolean>, box: () => string | null, show?: () => () => void): Promise<boolean> {
  // A message held for its matter goes first: what is sent after it waits its turn.
  const ahead = held_back.get(chat);
  if (ahead) {
    const hide = show?.();
    return ahead.then(() => { hide?.(); return sendWithReply(chat, text, send, box, show); });
  }
  const ref = getReply(chat);
  if (!ref || text.trimStart().startsWith("/")) return send(text);
  const go = (carried: PendingRef) => {
    const sent = blockOf(carried) + text;
    return send(sent).then(
      (ok) => { if (!ok) restore(chat, carried, text, box); return ok; },
      (e: unknown) => { restore(chat, carried, text, box); throw e; },
    );
  };
  if (ref.matter !== "reading") {
    setReply(chat, null);
    return go(ref);
  }
  const read = settled(chat);
  held_back.set(chat, read);
  const hide = show?.();
  return read.then(() => {
    hide?.();
    held_back.delete(chat);
    const now = getReply(chat);
    if (!now) return send(text); // he dropped it meanwhile
    const { matter: _, ...plain } = ref;
    // Something picked since belongs to his next message.
    if (now.id !== ref.id || !now.matter) return go(plain);
    setReply(chat, null);
    return go(now.matter === "reading" ? plain : now);
  });
}

const held_back = new Map<string, Promise<void>>();

/** Resolves once the pending matter is read, dropped or replaced, or after READ_WAIT_MS. */
function settled(chat: string): Promise<void> {
  return new Promise((done) => {
    const end = () => { clearTimeout(timer); off(); done(); };
    const off = onReply(() => { if (getReply(chat)?.matter !== "reading") end(); });
    const timer = setTimeout(end, READ_WAIT_MS);
  });
}

/**
 * A failed message going out again carries its own reply, so the same one (made pending again when it failed) must not go
 * with the next message too.
 */
export function dropCarried(chat: string, sent: string | undefined): void {
  const ref = getReply(chat);
  if (ref && sent?.startsWith(blockOf(ref))) setReply(chat, null);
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
export const gist = (text: string): string => previewWords(shortOf(titleText(splitPointing(splitReply(text).text).text)));
