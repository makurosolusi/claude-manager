import { useSyncExternalStore } from "react";
import { getReplies, inTurn, onSwitched, putReplies, type RepliesState } from "./voice.replies.ts";
import { off as switchOff, pay, resetOwed, take, type Later } from "./wake.owed.ts";

// While the ear is on, the answers of the chat he looks at are read aloud (T-2782): the ear switches that chat's voice replies on, and off
// again when he moves on. This keeps what the ear did, for all tabs of this browser. wake.app.ts says when; it also hands over what this file
// would otherwise import in a circle.

/** localStorage, only while the ear is on. Whoever takes it out is the one that switches off. */
export const READS_KEY = "cm.wake.reads";
interface Reads {
  chat: string | null;
  /** The ear switched that chat's speaker on, so the ear switches it off. */
  turned: boolean;
  /** He switched the speaker off himself: nothing goes on again until he wants it. */
  muted: boolean;
  /** Chats he left: switched off softly, so a last answer may still sound. */
  left: string[];
}
const LEFT_MAX = 8;
// The host switches a speaker by words in his message (src/voice/voice.words.ts, which the page can't load). The host decides; these only
// say that a speaker found switched after such a message was switched by him.
const SWITCH_MAX_CHARS = 400;
const SWITCH_WORDS = /\b(?:pakai|pake|gunakan|cukup) (?:teks|text|suara|tts)\b|\b(?:mode|stop|matikan|matiin|tanpa|nyala(?:kan|in)) suara\b|\bbaca(?:kan|in)\b|\btext only\b|\bstop (?:the )?voice\b|\b(?:voice|tts) off\b|\bvoice mode\b|\buse (?:your )?voice\b|\bread (?:\w+ )?(?:to me|aloud|out loud)\b/i;
export const maySwitch = (text: string): boolean =>
  text.length <= SWITCH_MAX_CHARS && (SWITCH_WORDS.test(text) || (/\b(?:diam|stop|mute)\b/i.test(text) && text.trim().split(/\s+/).length <= 4));

let memory: string | null = null; // where storage is blocked
/** What a request found out counts only while nothing newer happened. */
let ticket = 0;
/** The same for his words (`heed`): only his own press and the ear's switch are newer, not another chat. */
let pressed = 0;
/** Chats this tab switched off softly and not on again: that they are off is not his doing. */
const dimmed = new Set<string>();
const subs = new Set<() => void>();
const subscribe = (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; };
/** `fn` runs when the ear reads another chat, or no longer reads. */
export const onEarReads: (fn: () => void) => () => void = subscribe;
/** Another tab changed the record. */
export const earReadsChanged = (): void => subs.forEach((fn) => fn());

function load(): Reads | null {
  let text = memory;
  try { text = localStorage.getItem(READS_KEY); } catch { /* storage can be off in private modes: this tab remembers */ }
  try {
    const r = JSON.parse(text ?? "null") as Partial<Reads> | null;
    return r && { chat: typeof r.chat === "string" ? r.chat : null, turned: r.turned === true, muted: r.muted === true, left: Array.isArray(r.left) ? r.left.filter((id) => typeof id === "string") : [] };
  } catch { return null; } // not ours: as if there were none
}
function save(r: Reads | null): void {
  memory = r && JSON.stringify(r);
  try { if (memory) localStorage.setItem(READS_KEY, memory); else localStorage.removeItem(READS_KEY); } catch { /* as above */ }
  earReadsChanged();
}

/** The ear reads this manager's answers. */
export const earReads = (id: string): boolean => { const r = load(); return !!r && !r.muted && (r.chat === id || r.left.includes(id)); };
/** It reads some manager's. */
export const earReadsAny = (): boolean => { const r = load(); return !!r && !r.muted && (r.chat !== null || r.left.length > 0); };
/** He switched the speaker off while the ear is on. */
export const earMuted = (): boolean => load()?.muted === true;
/** This chat's speaker is on because of the ear. */
export const useEarTurned = (id: string | undefined): boolean =>
  useSyncExternalStore(subscribe, () => { const r = load(); return !!r && r.turned && r.chat === id; }, () => false);
/** He switched the speaker off while the ear is on, for a button. */
export const useEarMuted = (): boolean => useSyncExternalStore(subscribe, earMuted, () => false);

/** The ear wants this speaker on. */
const wanted = (id: string): boolean => { const r = load(); return !!r && !r.muted && r.chat === id; };
const off = (id: string, soft: boolean): void => void switchOff(id, soft, wanted);
/** Tries again the switch-offs that failed, also with the ear off: a speaker it lit must not stay on. */
export const payOwed = (): void => void pay(wanted);

/** The ear is on and he looks at `chat`. */
export function follow(chat: string | null): void {
  payOwed();
  const r = load();
  if (!chat || r?.muted) return;
  const ours = take(chat); // lit still, because the ear could not switch it off: not his own
  if (r?.chat !== chat) {
    const old = r?.turned ? r.chat : null;
    const left = [...(r?.left ?? []), ...(old ? [old] : [])];
    save({ chat, turned: ours || left.includes(chat), muted: false, left: left.filter((id) => id !== chat).slice(-LEFT_MAX) });
    if (old) { dimmed.add(old); off(old, true); }
  } else if (ours && !r.turned) save({ ...r, turned: true });
  void settle(chat, ++ticket);
}

/** Looks whether `chat` is read aloud, and switches it on when it is not. */
async function settle(chat: string, mine: number): Promise<void> {
  let state: RepliesState | null;
  try { state = await inTurn(() => getReplies()); } catch (err) {
    return console.warn(`[wake] whether ${chat} is read aloud is not known`, err);
  }
  const r = load();
  if (mine !== ticket || !state?.ready || !r) return;
  if (r.muted || r.chat !== chat) return;
  if (state.web[chat]?.on === true) { dimmed.delete(chat); return; }
  // Written down first: whatever switches off meanwhile, here or in another tab, comes after this one in the line.
  save({ ...r, turned: true });
  try {
    await putReplies(chat, true);
    if (mine === ticket) dimmed.delete(chat);
  } catch (err) {
    console.warn(`[wake] voice replies of ${chat} could not be turned on`, err);
    const now = load();
    if (mine === ticket && now?.chat === chat) save({ ...now, turned: false });
  }
}

/**
 * A message of his that may have switched the speaker of `id` has arrived there: what the host made of it is as good as his press, also when
 * he looks at another page, or has opened another chat since.
 */
export async function heed(id: string): Promise<void> {
  const mine = pressed;
  let read = wanted(id) && !dimmed.has(id), state: RepliesState | null;
  try {
    state = await inTurn(() => {
      if (load()?.left.includes(id) && !dimmed.has(id)) read = false; // another tab moved on first: it may be off because of that
      return getReplies();
    });
  } catch (err) {
    return console.warn(`[wake] whether his words switched ${id} is not known`, err);
  }
  const r = load();
  if (mine !== pressed || !state?.ready || !r) return;
  const on = state.web[id]?.on === true;
  if (r.muted ? on : read && !on) { if (on) switched(id, true); else silence(); }
}

/** He pressed the ear on: it reads, also after he had switched the speaker off. */
export function start(chat: string | null): void {
  pressed++;
  const r = load();
  if (r?.muted) save({ ...r, muted: false });
  follow(chat);
}

/** A Conversation has the voices now: what is still being looked up changes nothing. */
export function stand(): void { ticket++; }

/** The ear is off: what it switched on goes off, and what still sounds because of it ends. */
export function end(dropHeld: () => void): void {
  ticket++;
  pressed++;
  dimmed.clear();
  payOwed();
  const r = load();
  if (!r) return;
  save(null);
  const ours = [...(r.turned && r.chat ? [r.chat] : []), ...r.left];
  if (!ours.length) return;
  dropHeld();
  for (const id of ours) off(id, false);
}

/** His own press on a speaker, or his words. */
function switched(id: string, on: boolean): void {
  take(id);
  if (on) dimmed.delete(id);
  const r = load();
  if (!r) return;
  if (r.muted) {
    if (!on) return;
    ticket++;
    save({ chat: id, turned: true, muted: false, left: [] });
  } else if (id === r.chat) {
    ticket++;
    if (on) return save({ ...r, turned: true });
    save({ ...r, turned: false, muted: true, left: [] });
    for (const other of r.left) off(other, false);
  } else if (r.left.includes(id)) save({ ...r, left: r.left.filter((other) => other !== id) }); // his own again
}
onSwitched((id, on) => { pressed++; switched(id, on); });

/** Like a press on the speaker, and the speaker the ear lit goes dark. */
function silence(): void {
  const r = load();
  if (!r?.chat || r.muted) return;
  switched(r.chat, false);
  if (r.turned) off(r.chat, false);
}
/** He switched this browser's voice off. */
export function muteEar(): void { pressed++; silence(); }

/** Test hook. */
export function resetReads(later?: Later): void { ticket++; pressed++; memory = null; dimmed.clear(); resetOwed(later); }
