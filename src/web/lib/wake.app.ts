import { useSyncExternalStore } from "react";
import { ApiWriteError, getSession, loadSession, sendJson } from "@/lib/api.write.ts";
import { centralHref, centralOf, isCentralRow } from "@/lib/central.ts";
import { chatHeSees, SEEN_KEY, watchSeenChat } from "@/lib/chat.seen.ts";
import { unsentCalls } from "@/lib/call.unsent.ts";
import { chatOnScreen, onAppConversation, sendTo, sendUnsent } from "@/lib/conversation.app.ts";
import { playCueSound } from "@/lib/conversation.cue.ts";
import { isConversationOn, isPlainMicBusy, micHeldElsewhere, onMicLock } from "@/lib/conversation.lock.ts";
import { bargeStream, loadClip } from "@/lib/conversation.mic.ts";
import { wavOf } from "@/lib/conversation.vad.ts";
import { cueChoiceOf, loadCuePrefs, type CuePrefs } from "@/lib/cue.options.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { getManagerRows } from "@/lib/managers.list.store.ts";
import { getReady, MIC_SAY, micError, micNote, micUnavailable, sendAudio, SPEECH_SETTINGS_HREF } from "@/lib/mic.record.ts";
import { lockHeld } from "@/lib/rec.browser.ts";
import { getSubtitle } from "@/lib/subtitle.store.ts";
import { VAD_RATE } from "@/lib/vad.silero.ts";
import { dropHeld } from "@/lib/voice.browser.ts";
import { lastWritten, onSent } from "@/lib/voice.called.ts";
import { getSpeech, stopEverywhere, whileHeTalks } from "@/lib/voice.stop.ts";
import { atNextGesture } from "@/lib/voice.unlock.ts";
import { openEars } from "@/lib/wake.ears.ts";
import { createListener, type ListenerDeps, type Written } from "@/lib/wake.listener.ts";
import { earReadsChanged, end as endReads, follow, heed, maySwitch, payOwed, READS_KEY, stand, start as startReads } from "@/lib/wake.reads.ts";
import { callIn, type CallName } from "@/lib/wake.words.ts";
import { readLastChat, readLastRoot } from "@/lib/workspace.restore.ts";
import { words } from "../../lang/lang.ts";

// "Hai manager" (T-2760, docs/plans/wake-call-t2760.md): the app's one listener for the call. It lives across pages.

/**
 * `waiting`: listens for the call. `called`: heard it, his sentence is awaited or recorded. `aside`: the mic button, a note or a
 * Conversation has the microphone; it comes back by itself. `elsewhere`: another tab listens. `click`: after a reload the browser
 * wants one click first. `failed`: `note` says why.
 */
export type WakeState = "off" | "starting" | "waiting" | "called" | "writing" | "sending" | "aside" | "elsewhere" | "click" | "failed";
export interface Wake {
  /** He switched it on, in this browser. */
  on: boolean;
  state: WakeState;
  /** The manager his call is for, from the call until the words are sent. */
  to?: string;
  /**
   * What he must know (a blocked microphone, words that were not sent) and the words of its link, already in the page's language.
   * `held`: his words wait for the dashboard and go by themselves. `sent`: they went after all; this goes away by itself.
   */
  note: { text: string; href: string | null; link?: string; kind?: "held" | "sent" } | null;
}

/** localStorage: "on" while the switch is on in this browser. */
export const WAKE_KEY = "cm.wake";
/** The Web Lock of the one tab that listens. */
export const WAKE_LOCK = "cm-wake";
export const GREET_PATH = "/api/voice/greet";
/** A look for the call is worthless after this long; his sentence is waited for longer. */
const CHECK_LIMIT_MS = 8000;
const WRITE_LIMIT_MS = 60_000;
/** A microphone that went away or did not open is tried again after these times. */
export const RETRY_MS: readonly number[] = [1000, 3000];
/** A browser that lets sound run does so within this. */
const RESUME_MS = 1000;
/** A send without an answer for this long is told about: the restart of a dashboard takes less. */
export const HELD_MS = 10_000;
/** How long it says that they were sent after all. */
export const SENT_MS = 8000;

const SAY = words(
  {
    deaf: (why: string) => `The call “hai manager” can't be heard right now. ${why}`,
    unwritten: (why: string) => `Your words after the call could not be written down. ${why}`,
    nobody: "There is no manager to send this to. Open a chat first.",
    unsent: (why: string) => `Not sent, your words are kept in the chat box. ${why}`,
    inChat: "Not sent. Your words are still in the chat.",
    held: "Not sent yet, because the dashboard does not answer. Your words go out by themselves as soon as it is back.",
    sent: "The dashboard is back and your words were sent.",
    voice: "Open Settings › Voice", chat: "Open chat",
  },
  {
    deaf: (why) => `Panggilan “hai manager” sedang tidak bisa didengar. ${why}`,
    unwritten: (why) => `Ucapan Anda setelah panggilan tidak bisa dituliskan. ${why}`,
    nobody: "Belum ada manager tujuan kirim. Buka sebuah chat dulu.",
    unsent: (why) => `Belum terkirim, kata-kata Anda disimpan di kotak chat. ${why}`,
    inChat: "Belum terkirim. Kata-kata Anda masih ada di chat.",
    held: "Belum terkirim karena dashboard tidak menjawab. Ucapan Anda terkirim sendiri begitu ia kembali.",
    sent: "Dashboard sudah kembali dan ucapan Anda sudah terkirim.",
    voice: "Buka Settings › Voice", chat: "Buka chat",
  },
);

/** What the browser gives; a test brings its own. */
export interface WakeEnv {
  mic: () => Promise<MediaStream>;
  context: () => AudioContext;
  ears: typeof openEars;
  locks: () => Pick<LockManager, "request"> | undefined;
  later: (fn: () => void, ms: number) => () => void;
  greeting: (ctx: AudioContext, current: () => AudioContext | null) => Promise<{ text: string; sound: AudioBuffer } | null>;
  /** Another tab records for him. */
  micElsewhere: () => Promise<boolean>;
}
const BROWSER: WakeEnv = {
  mic: () => { if (!navigator.mediaDevices?.getUserMedia) throw new Unsupported(); return bargeStream(); },
  context: () => new AudioContext(),
  ears: openEars,
  micElsewhere: micHeldElsewhere,
  locks: () => navigator.locks,
  later: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
  greeting: async (ctx, current) => {
    try {
      const r = await sendJson<{ ok: boolean; id?: string; text?: string }>("POST", GREET_PATH, {}, "*");
      const sound = r.ok && r.id ? await loadClip(r.id, ctx, current) : null;
      return sound && { text: r.text ?? "", sound };
    } catch (err) {
      if (!(err instanceof ApiWriteError && err.status === 404)) console.warn("[wake] the greeting could not be made", err); // 404: an older host
      return null;
    }
  },
};
/** This browser cannot listen here at all. */
class Unsupported extends Error {}

const OFF: Wake = { on: false, state: "off", note: null };
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
let snap: Wake = OFF;
/** From his call until his words are on their way he has the floor: an answer that arrives meanwhile is read after that. */
const HIS_TURN: readonly WakeState[] = ["called", "writing", "sending"];
let hushed = false;
function hush(on: boolean): void {
  if (!on && !hushed) return; // a Conversation may be holding the voices itself
  hushed = on;
  whileHeTalks(on ? "wait" : "go on");
}
const set = (next: Partial<Wake>) => {
  snap = { ...snap, ...next };
  if (!HIS_TURN.includes(snap.state)) hush(false);
  subs.forEach((f) => f());
};
export const getWake = (): Wake => snap;
export const useWake = (): Wake => useSyncExternalStore(subscribe, getWake, () => OFF);
/** Who hears him, by name: the one his call is for, else the one "hai manager" would reach now. */
export const useHearer = (): string | null => useSyncExternalStore(subscribe, hearer, () => null);

let env: WakeEnv = BROWSER;
let ctx: AudioContext | null = null;
/** The open microphone, or the one that is opening. `close(true)`: a sentence that is being written down is still sent. */
let ear: { live: boolean; close: (finish: boolean) => void } | null = null;
/** Drops the sentence that is still on its way from a microphone that is closed already. */
let dropLast: (() => void) | null = null;
/** This tab's claim to be the one that listens. */
let tab: { has: boolean; elsewhere: boolean; leave: () => void } | null = null;
let tries = 0;
let offRetry: (() => void) | null = null;
let offGesture: (() => void) | null = null;
/** It gave up; a new device, a new press or a pause for another microphone tries again. */
let broken = false;
/** When his press let sound run again (performance.now); the click that ends the same press comes within SAME_PRESS_MS. */
let rousedAt = -Infinity;
const SAME_PRESS_MS = 1_000;
let cues: CuePrefs | null = null;

const stored = (): boolean => { try { return localStorage.getItem(WAKE_KEY) === "on"; } catch { return false; } }; // storage can be off in private modes
function keep(on: boolean): void {
  try { localStorage.setItem(WAKE_KEY, on ? "on" : "off"); } catch (err) { console.warn("[wake] the switch is not remembered", err); }
}

function closeMic(finish = false): void {
  offRetry?.(); offRetry = null;
  offGesture?.(); offGesture = null;
  const cur = ear;
  ear = null;
  if (cur) { cur.live = false; cur.close(finish); }
}
function closeAll(): void {
  closeMic();
  const c = ctx;
  ctx = null;
  c?.close().catch((err: unknown) => console.warn("[wake] the audio reader did not close", err));
}
function leaveTab(): void { const t = tab; tab = null; t?.leave(); }

/** An AudioContext, started at once: made in the click, the browser lets it run. */
function openCtx(): AudioContext {
  if (!ctx) {
    const c = (ctx = env.context());
    // The system took the sound away (a call, a sleep): the microphone is opened anew, or a click is asked for.
    c.onstatechange = () => { if (ctx === c && c.state !== "running" && snap.state !== "starting" && ear) { closeMic(true); sync(); } };
  }
  const c = ctx;
  if (c.state !== "running") c.resume().catch((err: unknown) => { if (ctx === c) console.warn("[wake] the browser held the audio reader", err); }); // closed meanwhile: nothing to tell
  return c;
}
async function runs(c: AudioContext): Promise<boolean> {
  if (c.state !== "running") await new Promise<void>((done) => { const off = env.later(done, RESUME_MS); void c.resume().then(() => { off(); done(); }, () => undefined); }); // refused: the time limit ends the wait
  return c.state === "running";
}

/** The chat that was last made to be read aloud. */
let readsFor: string | null = null;
let talked = false;
/**
 * The answers in the chat he looks at are read aloud while the ear is on, and no longer when it is off (wake.reads.ts). A Conversation does
 * its own reading, so all of this waits for its end. One tab does it, the one that listens, unless `here` says that it happened in this one.
 */
function readAlong(here = false): void {
  if (isConversationOn()) return;
  if (!snap.on) { readsFor = null; return endReads(dropHeld); }
  if (broken || (!here && !tab?.has)) return;
  const chat = chatHeSees();
  if (!chat) return;
  readsFor = chat;
  follow(chat);
}
/** He may look at another chat now. */
const moved = (): void => { if (snap.on && chatHeSees() !== readsFor) readAlong(); };
/** A Conversation began or ended in this tab. */
function talkChanged(): void {
  const talks = isConversationOn();
  if (talks === talked) return;
  talked = talks;
  if (talks) stand();
  else queueMicrotask(() => readAlong(true)); // after what the Conversation itself switches off at its end
}

/** Brings the microphone in line with the switch, the other tabs and whoever else records here. */
function sync(): void {
  if (!snap.on) {
    closeAll();
    dropLast?.(); dropLast = null;
    leaveTab();
    readAlong();
    if (snap.state !== "failed" && snap.state !== "off") set({ state: "off" });
    return;
  }
  if (!tab) claimTab();
  if (!tab!.has) { // the answer of the lock brings it back here; until then the audio opened in his click stays
    if (tab!.elsewhere) closeAll();
    return set({ state: tab!.elsewhere ? "elsewhere" : "starting" });
  }
  if (isConversationOn() || isPlainMicBusy()) {
    broken = false;
    tries = 0;
    closeMic(true);
    return set({ state: "aside" });
  }
  if (!ear && !broken && !offRetry && !offGesture) void openMic();
}

/** Asks to be the one tab that listens; if another one is, this tab takes over when that one ends. */
function claimTab(): void {
  const locks = env.locks();
  const stop = new AbortController();
  let release: () => void = () => undefined;
  const mine: NonNullable<typeof tab> = (tab = { has: !locks, elsewhere: false, leave: () => { stop.abort(); release(); } });
  if (!locks) return moved();
  const hold = (lock: Lock | null): Promise<void> | "taken" => {
    if (!lock) return "taken";
    if (tab !== mine) return Promise.resolve();
    mine.has = true;
    mine.elsewhere = false;
    const held = new Promise<void>((r) => { release = r; });
    sync();
    moved();
    return held;
  };
  void (async () => {
    if ((await locks.request(WAKE_LOCK, { ifAvailable: true }, hold)) !== "taken" || tab !== mine) return;
    mine.elsewhere = true;
    sync();
    await locks.request(WAKE_LOCK, { signal: stop.signal }, hold);
  })().catch((err: unknown) => { if (tab === mine) console.warn("[wake] which tab listens could not be settled", err); });
}

async function openMic(): Promise<void> {
  const mine: NonNullable<typeof ear> = (ear = { live: true, close: () => undefined });
  set({ state: "starting" });
  try {
    const c = openCtx();
    const stream = await env.mic();
    mine.close = () => stream.getTracks().forEach((t) => t.stop());
    if (!mine.live) return mine.close(false);
    if (!(await runs(c))) {
      if (!mine.live) return;
      closeMic();
      offGesture = atNextGesture(rouse);
      return set({ state: "click" });
    }
    if (!mine.live) return;
    let listener: ReturnType<typeof createListener> | null = null;
    const close = await env.ears(c, stream, {
      frame: (s, h) => listener?.frame(s, h),
      gone: () => { if (mine.live) again(new Error("the microphone went away")); },
    });
    if (!mine.live) return close();
    const sounds = new Set<AudioBufferSourceNode>();
    listener = createListener(depsOf(c, mine, sounds));
    mine.close = (finish) => {
      listener?.stop(finish);
      dropLast = () => listener?.stop();
      sounds.forEach((n) => n.stop());
      close();
    };
    tries = 0;
    if (snap.note?.text === micNote(MIC_SAY.none) || snap.note?.text === micNote(MIC_SAY.failed)) set({ note: null });
    void loadCuePrefs().then((p) => { cues = p; });
  } catch (err) {
    if (mine.live) again(err);
  }
}

/** The microphone did not open or went away: once more, or it says why and stops. */
function again(err: unknown): void {
  closeMic(true);
  const name = (err as { name?: string } | null)?.name;
  const refused = name === "NotAllowedError" || name === "SecurityError";
  const text = micNote(err instanceof Unsupported ? micUnavailable() : micError(err));
  console.warn("[wake] the microphone is not open", err);
  if (refused || err instanceof Unsupported) {
    keep(false);
    set({ on: false, state: "failed", note: { text, href: null } });
    return sync();
  }
  const ms = RETRY_MS[tries++];
  if (ms === undefined) {
    broken = true;
    return set({ state: "failed", note: { text, href: null } });
  }
  set({ state: "starting" });
  offRetry = env.later(() => { offRetry = null; sync(); }, ms);
}

/** His managers by call name: the chat he looks at first, then the one he wrote to last, then the latest to do something. */
function callNames(): CallName[] {
  const open = chatHeSees(), last = lastWritten();
  const rank = (id: string): number => (id === open ? 0 : id === last ? 1 : 2);
  return [...(getManagerRows() ?? [])]
    .sort((a, b) => rank(a.id) - rank(b.id) || (b.lastEventAt ?? "").localeCompare(a.lastEventAt ?? ""))
    .map((m) => ({ id: m.id, name: callNameOf(m) }));
}
/** Who "manager" is: the chat he looks at, else Central, else the chat opened last, else the one he wrote to last. */
function target(): string | null {
  const rows = getManagerRows();
  const root = readLastRoot();
  const there = (id: string | null | undefined): id is string => !!id && (!rows || rows.some((m) => m.id === id));
  return [chatHeSees(), rows && centralOf(rows)?.id, root && readLastChat(root), lastWritten()].find(there) ?? null;
}

function hearer(): string | null {
  const id = snap.to ?? target();
  const row = getManagerRows()?.find((m) => m.id === id);
  return row ? callNameOf(row) : null;
}

let clipWithCall: { id: string; call: boolean } | null = null;
/** The clip that sounds now has a call in its own words. */
function readsCall(): boolean {
  const cur = getSubtitle().cur;
  if (!cur?.clock || getSpeech().state === "paused") return false;
  if (clipWithCall?.id !== cur.id) clipWithCall = { id: cur.id, call: [true, false].some((anywhere) => callIn(cur.text, callNames(), anywhere) !== null) };
  return clipWithCall.call;
}

/** What he says while another tab records it for him is meant for that one. */
const recordedElsewhere = (): Promise<boolean> =>
  env.micElsewhere().catch((err: unknown) => { console.warn("[wake] whether another tab records is not known", err); return false; });

/** Writes `pcm` down on this computer; `check` asks for the quick look only. */
async function write(pcm: Float32Array, check: boolean): Promise<Written> {
  if (!pcm.length || (check && (await recordedElsewhere()))) return { text: "" };
  const signal = AbortSignal.timeout(check ? CHECK_LIMIT_MS : WRITE_LIMIT_MS);
  const once = (init: RequestInit | undefined, url: string | URL | Request, token?: string) =>
    fetch(url, { ...init, signal, headers: { ...(init?.headers as Record<string, string>), ...(check ? { "x-wake": "1" } : {}), ...(token ? { "X-CM-Token": token } : {}) } });
  const fetcher = async (url: string | URL | Request, init?: RequestInit) => {
    const res = await once(init, url);
    return res.status === 403 ? once(init, url, (await loadSession()).token ?? "") : res; // the page is older than the dashboard that runs now
  };
  const token = (getSession() ?? (await loadSession().catch(() => null)))?.token ?? "";
  const r = await sendAudio(wavOf(pcm, VAD_RATE), pcm.length / VAD_RATE, token, fetcher as typeof fetch);
  if ("text" in r) return { text: r.text };
  return r.code === "silence" ? { text: "" } : { error: micNote(r.error) };
}

/** A note is being recorded in some tab: nothing of ours may sound in it. */
const noteRuns = (): Promise<boolean> => lockHeld().catch((err: unknown) => { console.warn("[wake] whether a note is recorded is not known", err); return false; });

/** The way to the chat of his words, unless it is the one on screen. */
function wayTo(id: string): { href: string | null; link?: string } {
  const row = getManagerRows()?.find((m) => m.id === id);
  return id === chatOnScreen() ? { href: null } : { href: row && isCentralRow(row) ? centralHref(id) : hashHref("/workspace", { root: row?.cwd, chat: id }), link: SAY().chat };
}

/**
 * Sees his words through, also when the microphone is long closed: his words are at stake. True when they arrived. `onLate`: there is no
 * answer yet and the note says so, but it goes on. `again`: an earlier page began it, so he hears of it either way.
 */
async function deliver(id: string, go: () => ReturnType<typeof sendTo>, onLate: () => void = () => undefined, again = false): Promise<boolean> {
  const tell = (text: string, kind?: "held" | "sent"): Wake["note"] => { const note = { text, ...wayTo(id), ...(kind ? { kind } : {}) }; set({ note }); return note; };
  let late = again;
  const off = env.later(() => { late = true; tell(SAY().held, "held"); onLate(); }, HELD_MS);
  const r = await (async () => go())().catch((err: unknown) => {
    console.warn(`[wake] sending to ${id} failed`, err);
    return { failed: err instanceof Error ? err.message : String(err) };
  });
  off();
  if (r === false || typeof r === "object") { tell(r ? SAY().unsent(r.failed) : SAY().inChat); return false; }
  if (!late) return true;
  if (id === chatOnScreen()) { if (snap.note?.kind === "held") set({ note: null }); return true; } // the message itself is there
  const note = tell(SAY().sent, "sent");
  env.later(() => { if (snap.note === note) set({ note: null }); }, SENT_MS);
  return true;
}

function depsOf(c: AudioContext, mine: { live: boolean }, sounds: Set<AudioBufferSourceNode>): ListenerDeps {
  let trouble: string | null = null;
  return {
    names: callNames, target, write, readsCall,
    ready: () => { getReady(); void loadCuePrefs().then((p) => { cues = p; }); },
    tone: (name) => void (async () => {
      if (await noteRuns()) return;
      cues ??= await loadCuePrefs();
      if (mine.live) await playCueSound(c, name, cueChoiceOf(cues, name));
    })(),
    stopSpeech: () => { stopEverywhere(); hush(true); },
    greeting: async () => {
      if (await noteRuns()) return null;
      const g = await env.greeting(c, () => (mine.live ? c : null));
      return g && { text: g.text, play: () => new Promise<void>((done) => {
        if (!mine.live) return done();
        const node = c.createBufferSource();
        node.buffer = g.sound;
        node.connect(c.destination);
        node.onended = () => { sounds.delete(node); done(); };
        sounds.add(node);
        node.start();
      }) };
    },
    // Late, it listens again: the next call must not wait for the dashboard.
    send: (id, text) => new Promise((done) => { void deliver(id, () => sendTo(id, text, "called"), () => done(false)).then(done); }),
    onState: (state, to) => { if (ear === mine) set({ state, to, ...(state === "called" ? { note: null } : {}) }); },
    onTrouble: (why) => {
      if (why !== null) { if (mine.live) set({ note: { text: (trouble = SAY().deaf(why)), href: SPEECH_SETTINGS_HREF, link: SAY().voice } }); }
      else if (snap.note?.text === trouble) set({ note: null });
    },
    onLost: (why) => set({ note: { text: why === null ? SAY().nobody : SAY().unwritten(why), href: null } }),
  };
}

/** His click after a reload: the browser lets sound run again. */
function rouse(): void {
  offGesture?.(); offGesture = null;
  if (!snap.on) return;
  rousedAt = performance.now();
  openCtx();
  sync();
}

/** On or off; must run inside the click. The press that lets sound run again, on the ear itself, does not also switch it off. */
export function toggleWake(): void {
  if (snap.on && snap.state === "click") return rouse();
  if (snap.on && performance.now() - rousedAt < SAME_PRESS_MS) return;
  if (!snap.on) startReads((readsFor = isConversationOn() ? null : chatHeSees()));
  turn(!snap.on);
  keep(snap.on);
}
/** Off, whatever it waits for: where the button says so and does not stand for the ear itself. */
export function turnOffWake(): void {
  if (!snap.on) return;
  turn(false);
  keep(false);
}
function turn(on: boolean): void {
  broken = false;
  tries = 0;
  set({ on, state: on ? "starting" : "off", note: snap.note?.kind === "held" ? snap.note : null }); // those still go out
  if (on && !tab?.elsewhere) openCtx();
  sync();
}
export function dismissWakeNote(): void {
  if (snap.note) set({ note: null, ...(snap.on ? {} : { state: "off" as const }) });
}

/** Starts with the app, and listens at once when the switch was left on; returns what ends it. */
export function startWake(): () => void {
  const fromOther = (e: StorageEvent) => {
    if (e.key === WAKE_KEY && stored() !== snap.on) turn(stored());
    else if (e.key === SEEN_KEY) moved();
    else if (e.key === READS_KEY) earReadsChanged();
  };
  const plugged = () => { if (snap.on && broken) { broken = false; tries = 0; sync(); moved(); } };
  const offLock = onMicLock(sync);
  talked = isConversationOn();
  const offTalk = onMicLock(talkChanged);
  const offSeen = watchSeenChat();
  // After watchSeenChat, which writes the chat down first; this tab hears of its own writing no other way.
  const offMoved = onAppConversation(moved);
  window.addEventListener("focus", moved);
  document.addEventListener("visibilitychange", moved);
  payOwed();
  onSent((id, text) => {
    if (!snap.on) return;
    if (maySwitch(text)) void heed(id); // whatever page he is on, and also in a Conversation
    readAlong(true); // his message may have woken a chat whose voice replies had gone off by themselves
  });
  window.addEventListener("storage", fromOther);
  navigator.mediaDevices?.addEventListener?.("devicechange", plugged);
  if (stored()) { set({ on: true, state: "starting" }); sync(); }
  for (const w of unsentCalls()) void deliver(w.id, () => sendUnsent(w), undefined, true);
  return () => {
    offLock();
    offTalk();
    offMoved();
    offSeen();
    onSent(() => undefined);
    window.removeEventListener("focus", moved);
    document.removeEventListener("visibilitychange", moved);
    window.removeEventListener("storage", fromOther);
    navigator.mediaDevices?.removeEventListener?.("devicechange", plugged);
    closeAll();
    dropLast?.(); dropLast = null;
    leaveTab();
    readsFor = null;
    set(OFF);
  };
}

/** Test hook: everything off, and what the browser gives from `fake`. */
export function resetWake(fake: Partial<WakeEnv> = {}): void {
  snap = OFF;
  closeAll();
  dropLast = null;
  leaveTab();
  readsFor = null;
  broken = false;
  tries = 0;
  cues = null;
  clipWithCall = null;
  rousedAt = -Infinity;
  env = { ...BROWSER, ...fake };
}
