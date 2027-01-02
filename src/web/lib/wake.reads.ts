import { useSyncExternalStore } from "react";
import { getReplies, inTurn, onSwitched, putReplies, type RepliesState } from "./voice.replies.ts";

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
/** Chats whose soft switch-off did not arrive; the next move tries again. */
const failed = new Set<string>();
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

const off = (id: string, soft: boolean): void => {
  failed.delete(id);
  putReplies(id, false, soft).catch((err: unknown) => {
    if (soft) failed.add(id);
    console.warn(`[wake] voice replies of ${id} could not be turned off`, err);
  });
};

/** The ear is on and he looks at `chat`. `switches`: he just wrote to it, in words that may have switched its speaker. */
export function follow(chat: string | null, switches = false): void {
  const r = load();
  if (!chat || (r?.muted && !switches)) return;
  if (!r?.muted && r?.chat !== chat) {
    const old = r?.turned ? r.chat : null;
    const left = [...(r?.left ?? []), ...(old ? [old] : [])];
    save({ chat, turned: left.includes(chat), muted: false, left: left.filter((id) => id !== chat).slice(-LEFT_MAX) });
    if (old) off(old, true);
    for (const id of failed) if (id !== chat && id !== old && left.includes(id)) off(id, true);
    failed.delete(chat);
  }
  void settle(chat, switches, ++ticket);
}

/** Looks whether `chat` is read aloud, and switches it on when it is not. */
async function settle(chat: string, switches: boolean, mine: number): Promise<void> {
  let state: RepliesState | null;
  try { state = await inTurn(() => getReplies()); } catch (err) {
    return console.warn(`[wake] whether ${chat} is read aloud is not known`, err);
  }
  const r = load();
  if (mine !== ticket || !state?.ready || !r) return;
  const on = state.web[chat]?.on === true;
  if (switches && on === r.muted) return switched(chat, on); // his words did it: as good as a press
  if (on || r.muted || r.chat !== chat) return;
  // Written down first: whatever switches off meanwhile, here or in another tab, comes after this one in the line.
  save({ ...r, turned: true });
  try { await putReplies(chat, true); } catch (err) {
    console.warn(`[wake] voice replies of ${chat} could not be turned on`, err);
    const now = load();
    if (mine === ticket && now?.chat === chat) save({ ...now, turned: false });
  }
}

/** He pressed the ear on: it reads, also after he had switched the speaker off. */
export function start(chat: string | null): void {
  const r = load();
  if (r?.muted) save({ ...r, muted: false });
  follow(chat);
}

/** A Conversation has the voices now: what is still being looked up changes nothing. */
export function stand(): void { ticket++; }

/** The ear is off: what it switched on goes off, and what still sounds because of it ends. */
export function end(dropHeld: () => void): void {
  ticket++;
  failed.clear();
  const r = load();
  if (!r) return;
  save(null);
  const ours = [...(r.turned && r.chat ? [r.chat] : []), ...r.left];
  if (!ours.length) return;
  dropHeld();
  for (const id of ours) off(id, false);
}

/** His own press on a speaker. */
function switched(id: string, on: boolean): void {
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
onSwitched(switched);

/** He switched this browser's voice off: like a press on the speaker, and the speaker the ear lit goes dark. */
export function muteEar(): void {
  const r = load();
  if (!r?.chat || r.muted) return;
  switched(r.chat, false);
  if (r.turned) off(r.chat, false);
}

/** Test hook. */
export function resetReads(): void { ticket++; memory = null; failed.clear(); }
