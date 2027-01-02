import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getSession, loadSession, sendJson } from "@/lib/api.write.ts";
import { words } from "../../lang/lang.ts";
import type { SocketEvent } from "./managers.socket.ts";
import { useManagersSocket } from "./use.managers.ts";
import { VOICE_API } from "./voice.client.ts";
import { beginRead, frame, hostTooOld, readAnswered, repliesSnapshot, resetRepliesStore, subscribeReplies, switching } from "./voice.replies.store.ts";

// "Voice replies": while on, a manager's answers to the owner are also spoken. Client of /api/voice/replies (src/server/voice.api.ts) and the
// live `voiceMode` frames; voice.replies.store.ts keeps what they said. The shapes are defined here, not imported, so the page works against
// an older host (the button hides).

export const REPLIES_API = `${VOICE_API}/replies`;
/** The page that says why voice can't be used here. */
export const VOICE_KEY_HREF = "#/settings/voice";
/** The note of a mode that switched itself off, the one line for a voice that can't be used here with its link, and a press that failed. */
export const REPLIES_SAY = words(
  { idle: "Voice replies turned off after a quiet stretch", setupText: "Voice doesn't work on this computer yet.", setupLink: "See why", failed: "Voice replies could not be switched. Please try again." },
  { idle: "Balasan suara dimatikan setelah lama hening", setupText: "Suara belum berfungsi di komputer ini.", setupLink: "Lihat alasannya", failed: "Balasan suara belum berhasil diganti. Silakan coba lagi." },
);
const ANY = "*";
const FORBIDDEN = 403;

export interface ReplyMode { on: boolean; at: number; by: "owner" | "manager" }
export interface RepliesState { web: Record<string, ReplyMode>; ready: boolean; why: string | null }
export interface VoiceModeFrame { type: "voiceMode"; id: string; managerId: string | null; scope: "web" | "telegram"; on: boolean; ready: boolean; at: number; reason?: "idle" }

/** What the chip knows about one conversation; `null` for the whole thing means "hide": the host does not know voice replies. */
export interface RepliesView { on: boolean; ready: boolean; why: string | null; /** The mode switched itself off after a quiet stretch (until the owner closes the note or it is on again). */ idle: boolean }

interface RepliesAnswer { state: RepliesState | null; hostDown?: boolean; hostOld?: boolean }

async function pageToken(): Promise<string | null> {
  return (getSession() ?? (await loadSession())).token;
}

async function readReplies(signal?: AbortSignal): Promise<RepliesAnswer> {
  const read = beginRead();
  const once = async () => {
    const token = await pageToken();
    return fetch(REPLIES_API, { signal, cache: "no-store", headers: token ? { "X-CM-Token": token } : {} });
  };
  let res = await once();
  if (res.status === FORBIDDEN) {
    await loadSession(); // the dashboard restarted with a new token
    res = await once();
  }
  if (!res.ok) throw new Error(`GET ${REPLIES_API} failed (${res.status})`);
  const answer = (await res.json()) as RepliesAnswer;
  if (answer.state) readAnswered(read, answer.state);
  else if (!answer.hostDown) hostTooOld(read);
  return answer;
}

/** GET /api/voice/replies; null when the host is stopped or too old to know it. */
export async function getReplies(signal?: AbortSignal): Promise<RepliesState | null> {
  return (await readReplies(signal)).state;
}

/** A read without an answer for this long is given up. */
const READ_MS = 10_000;
/** The waits before a failed read is asked again; the last one repeats. */
const AGAIN_MS = [1000, 2000, 4000, 8000, 15_000];
type Later = (fn: () => void, ms: number) => () => void;
const LATER: Later = (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); };

// One reader for the page, however many show the state.
let later = LATER;
let readers = 0;
let reading: AbortController | null = null;
let again = false; // asked for while a read was under way
let retry: (() => void) | null = null;
let failures = 0;
let warned = false;

function stopRetry(): void {
  retry?.();
  retry = null;
}

function ask(managerId: string): void {
  stopRetry();
  if (reading) return;
  const ctrl = (reading = new AbortController());
  const stopLimit = later(() => ctrl.abort(), READ_MS);
  const limit = new Promise<never>((_, reject) => ctrl.signal.addEventListener("abort", () => reject(new Error(`no answer in ${READ_MS / 1000} s`))));
  const ended = (ok: boolean) => {
    stopLimit();
    reading = null;
    if (ok) { failures = 0; warned = false; }
    const now = again;
    again = false;
    if (!readers) return;
    if (now) ask(managerId);
    else if (!ok) retry = later(() => ask(managerId), AGAIN_MS[Math.min(failures++, AGAIN_MS.length - 1)]!);
  };
  Promise.race([readReplies(ctrl.signal), limit]).then(
    (answer) => { if (reading === ctrl) ended(!answer.hostDown); },
    (err: unknown) => {
      if (reading !== ctrl) return;
      if (!warned) console.warn(`voice replies: could not read the state of ${managerId}: ${(err as Error).message}`);
      warned = true;
      ended(false);
    },
  );
}

/** Tests: as when the page opens; `fake` runs the waits by hand. */
export function resetRepliesReader(fake: Later = LATER): void {
  stopRetry();
  const was = reading;
  reading = null;
  was?.abort();
  later = fake;
  readers = 0; again = false; failures = 0; warned = false;
  resetRepliesStore();
}

/** A request without an answer for this long no longer holds up the next one. */
const TURN_MS = 3000;
let line: Promise<unknown> = Promise.resolve();
/** Runs `go` when the one before it is answered: the ear, a Conversation and his own press switch the same speakers, and the last word must win. */
export function inTurn<T>(go: () => Promise<T>): Promise<T> {
  const before = line;
  const mine = before.then(go);
  line = before.then(() => new Promise<void>((next) => {
    const late = setTimeout(next, TURN_MS);
    const done = () => { clearTimeout(late); next(); };
    mine.then(done, done);
  }));
  return mine;
}

/** `soft`: an answer that is being read is read to its end. */
export function putReplies(managerId: string, on: boolean, soft = false): Promise<{ state: RepliesState }> {
  const wish = switching(managerId, on);
  return inTurn(() => sendJson<{ state: RepliesState }>("PUT", REPLIES_API, { scope: "web", managerId, on, ...(soft ? { soft } : {}) }, ANY)).then(
    (r) => { wish.done(r.state); return r; },
    (err: unknown) => { wish.failed(); throw err; },
  );
}

let pressed: (managerId: string, on: boolean) => void = () => undefined;
/** `fn` hears his own presses, and not what the ear or a Conversation switches. */
export const onSwitched = (fn: (managerId: string, on: boolean) => void): void => { pressed = fn; };
/** He switched voice replies himself. */
export function switchReplies(managerId: string, on: boolean) {
  pressed(managerId, on);
  return putReplies(managerId, on);
}

interface Notes { id: string | undefined; idle: boolean; unready: boolean; failed: boolean }
const quiet = (id: string | undefined): Notes => ({ id, idle: false, unready: false, failed: false });

/** Voice replies of one manager chat, from the store. `view` is null without a manager, or when the host is too old to know them. */
export function useVoiceReplies(managerId: string | undefined): { view: RepliesView | null; /** The host has not answered yet: `view` is what was remembered. */ loading: boolean; /** A press here turned replies on, but voice does not work. */ unready: boolean; /** A press here did not switch. */ failed: boolean; turnOn: () => void; turnOff: () => void; dismiss: () => void } {
  const socket = useManagersSocket();
  const state = useSyncExternalStore(subscribeReplies, repliesSnapshot, repliesSnapshot);
  const [notes, setNotes] = useState(() => quiet(managerId));
  const mine = notes.id === managerId ? notes : quiet(managerId); // another chat's notes never show, not for one paint
  const on = !!managerId && state.on.has(managerId);
  const view: RepliesView | null = !managerId || state.old ? null : { on, ready: state.ready, why: state.why, idle: mine.idle };
  // Gone for good: voice breaking again later does not bring it back.
  useEffect(() => { if (notes.unready && (!on || state.ready)) setNotes((n) => ({ ...n, unready: false })); }, [notes.unready, on, state.ready]);
  const shown = useRef(managerId);
  useEffect(() => {
    shown.current = managerId;
    setNotes(quiet(managerId));
    if (!managerId) return;
    const offFrames = socket.on("voiceMode" as SocketEvent, (ev: unknown) => {
      frame(ev);
      const f = ev as Partial<VoiceModeFrame> | null;
      if (f?.scope !== "web" || f.managerId !== managerId || typeof f.on !== "boolean") return;
      setNotes((n) => ({ ...n, idle: !f.on && f.reason === "idle" }));
    });
    const offLink = socket.on("connection", (e: { up: boolean }) => {
      if (!e.up) return;
      failures = 0;
      again = !!reading; // frames may have been missed: the read under way may be too old for that
      ask(managerId);
    });
    readers++;
    ask(managerId);
    return () => {
      offFrames();
      offLink();
      if (--readers <= 0) stopRetry();
    };
  }, [socket, managerId]);
  const setOn = useCallback((next: boolean) => {
    if (!managerId) return;
    setNotes(quiet(managerId));
    const note = (o: Partial<Notes>) => { if (shown.current === managerId) setNotes((n) => ({ ...n, ...o })); }; // else another chat is on screen by now
    switchReplies(managerId, next).then(
      (r) => note({ unready: r.state.web[managerId]?.on === true && !r.state.ready }),
      (err: unknown) => {
        note({ failed: true });
        console.warn(`voice replies: could not turn ${next ? "on" : "off"} ${managerId}: ${(err as Error).message}`);
      },
    );
  }, [managerId]);
  const turnOn = useCallback(() => setOn(true), [setOn]);
  const turnOff = useCallback(() => setOn(false), [setOn]);
  const dismiss = useCallback(() => setNotes((n) => quiet(n.id)), []);
  return { view, loading: !!managerId && !state.sure, unready: mine.unready, failed: mine.failed, turnOn, turnOff, dismiss };
}
