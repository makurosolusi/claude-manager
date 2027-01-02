import type { RepliesState, VoiceModeFrame } from "./voice.replies.ts";

// What the page knows about voice replies of all chats, for every user of `useVoiceReplies`. No requests here. Shown for a chat: what he
// asked for last and is still under way, else what the host said last. The host's word is remembered, so the first paint is right too.

export const REPLIES_KEY = "cm.voice.replies";
const KEPT_MAX = 50;

export interface RepliesSnapshot {
  /** The chats shown as on. */
  on: ReadonlySet<string>;
  ready: boolean;
  why: string | null;
  /** The host is too old to know voice replies. */
  old: boolean;
  /** The host answered since the page opened. */
  sure: boolean;
}
interface Wish { id: string; on: boolean }

const said = new Map<string, boolean>(); // in the order the chats were switched on, oldest first
const stamps = new Map<string, number>(); // per chat: when a frame or a switch last spoke
let wishes: Wish[] = [];
let ready = true, why: string | null = null, old = false, sure = false;
let count = 0;
let newest = 0; // the last frame or switch of any chat; it also stamps `ready` and `why`
let applied = 0; // the latest read whose answer was taken
let stored: string | null = null;
let snapshot: RepliesSnapshot | null = null;
const listeners = new Set<() => void>();

function setSaid(id: string, on: boolean): void {
  if (on && said.get(id) !== true) said.delete(id); // to the end: the newest
  said.set(id, on);
}

function build(): RepliesSnapshot {
  const on = new Set([...said].filter(([, v]) => v).map(([id]) => id));
  for (const w of wishes) if (w.on) on.add(w.id); else on.delete(w.id); // the newest wish comes last
  return { on, ready, why, old, sure };
}

function load(): void {
  try {
    stored = localStorage.getItem(REPLIES_KEY);
    const kept = JSON.parse(stored ?? "null") as { on?: unknown; ready?: unknown } | null;
    if (!kept || !Array.isArray(kept.on) || typeof kept.ready !== "boolean") return;
    for (const id of kept.on) if (typeof id === "string") setSaid(id, true);
    ready = kept.ready;
  } catch { /* blocked, or not ours: nothing is remembered */ }
}

export function repliesSnapshot(): RepliesSnapshot {
  if (!snapshot) { load(); snapshot = build(); }
  return snapshot;
}

export function subscribeReplies(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function emit(): void {
  const was = repliesSnapshot(), next = build();
  if (was.ready === next.ready && was.why === next.why && was.old === next.old && was.sure === next.sure
    && was.on.size === next.on.size && [...next.on].every((id) => was.on.has(id))) return;
  snapshot = next;
  listeners.forEach((fn) => fn());
}

/** The host's word changed: remember it, then tell the page. */
function commit(): void {
  const text = JSON.stringify({ on: [...said].filter(([, v]) => v).map(([id]) => id).slice(-KEPT_MAX), ready });
  if (text !== stored) {
    try {
      localStorage.setItem(REPLIES_KEY, text);
      stored = text;
    } catch { /* blocked: this page still knows */ }
  }
  emit();
}

function stamp(id: string): void {
  newest = ++count;
  stamps.set(id, newest);
}

/** A read begins; its number tells what is newer than its answer. */
export function beginRead(): number {
  repliesSnapshot();
  return ++count;
}

export function readAnswered(read: number, state: RepliesState): void {
  if (read < applied) return;
  applied = read;
  const web = Object.entries(state.web).sort(([, a], [, b]) => a.at - b.at);
  for (const id of new Set([...said.keys(), ...web.map(([id]) => id)])) {
    if ((stamps.get(id) ?? 0) < read) setSaid(id, state.web[id]?.on === true);
  }
  if (newest < read) { ready = state.ready; why = state.why; }
  old = false;
  sure = true;
  commit();
}

export function hostTooOld(read: number): void {
  if (read < applied || read < newest) return;
  applied = read;
  old = true;
  sure = true;
  emit();
}

/** A live frame of any chat. */
export function frame(ev: unknown): void {
  const f = ev as Partial<VoiceModeFrame> | null;
  if (!f || f.type !== "voiceMode" || f.scope !== "web" || !f.managerId || typeof f.on !== "boolean") return;
  repliesSnapshot();
  stamp(f.managerId);
  setSaid(f.managerId, f.on);
  ready = f.ready !== false;
  old = false;
  commit();
}

/** A switch is under way: shown at once, until the host answered (`done`) or it failed. */
export function switching(id: string, on: boolean): { done: (state: RepliesState) => void; failed: () => void } {
  const wish = { id, on };
  const drop = () => { wishes = wishes.filter((w) => w !== wish); };
  repliesSnapshot();
  wishes.push(wish);
  emit();
  return {
    done: (state) => {
      stamp(id);
      setSaid(id, state.web[id]?.on === true);
      ready = state.ready;
      why = state.why;
      old = false;
      sure = true;
      drop();
      commit();
    },
    failed: () => { drop(); emit(); },
  };
}

/** Tests: as when the page opens. */
export function resetRepliesStore(): void {
  said.clear();
  stamps.clear();
  wishes = [];
  ready = true; why = null; old = false; sure = false;
  count = 0; newest = 0; applied = 0;
  stored = null;
  snapshot = null;
}
