import { useCallback, useEffect, useRef, useState } from "react";
import { getSession, loadSession, sendJson } from "@/lib/api.write.ts";
import { words } from "../../lang/lang.ts";
import type { SocketEvent } from "./managers.socket.ts";
import { useManagersSocket } from "./use.managers.ts";
import { VOICE_API } from "./voice.client.ts";

// "Voice replies": while on, a manager's answers to the owner are also spoken. Client of /api/voice/replies (src/server/voice.api.ts) and the
// live `voiceMode` frames. The shapes are defined here, not imported, so the page works against an older host (the chip hides).

export const REPLIES_API = `${VOICE_API}/replies`;
/** The page that says why voice can't be used here. */
export const VOICE_KEY_HREF = "#/settings/voice";
/** The note of a mode that switched itself off, and the one line for a voice that can't be used here with its link. */
export const REPLIES_SAY = words(
  { idle: "Voice replies turned off after a quiet stretch", setupText: "Voice doesn't work on this computer yet.", setupLink: "See why" },
  { idle: "Balasan suara dimatikan setelah lama hening", setupText: "Suara belum berfungsi di komputer ini.", setupLink: "Lihat alasannya" },
);
const ANY = "*";
const FORBIDDEN = 403;

export interface ReplyMode { on: boolean; at: number; by: "owner" | "manager" }
export interface RepliesState { web: Record<string, ReplyMode>; ready: boolean; why: string | null }
export interface VoiceModeFrame { type: "voiceMode"; id: string; managerId: string | null; scope: "web" | "telegram"; on: boolean; ready: boolean; at: number; reason?: "idle" }

/** What the chip knows about one conversation; `null` for the whole thing means "hide": the host does not know voice replies. */
export interface RepliesView { on: boolean; ready: boolean; why: string | null; /** The mode switched itself off after a quiet stretch (until the owner closes the note or it is on again). */ idle: boolean }

/** The view of `managerId` from the host's state. */
export const viewOf = (s: RepliesState, managerId: string): RepliesView => ({ on: s.web[managerId]?.on === true, ready: s.ready, why: s.why, idle: false });

/** One live frame applied; frames for another conversation (or Telegram) change nothing. */
export function applyFrame(v: RepliesView | null, ev: unknown, managerId: string): RepliesView | null {
  const f = ev as Partial<VoiceModeFrame> | null;
  if (!f || f.type !== "voiceMode" || f.scope !== "web" || f.managerId !== managerId || typeof f.on !== "boolean") return v;
  return { on: f.on, ready: f.ready !== false, why: v?.why ?? null, idle: !f.on && f.reason === "idle" };
}

async function pageToken(): Promise<string | null> {
  return (getSession() ?? (await loadSession())).token;
}

/** GET /api/voice/replies; null when the host is stopped or too old to know it. */
export async function getReplies(signal?: AbortSignal): Promise<RepliesState | null> {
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
  return ((await res.json()) as { state: RepliesState | null }).state;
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
export const putReplies = (managerId: string, on: boolean, soft = false) =>
  inTurn(() => sendJson<{ state: RepliesState }>("PUT", REPLIES_API, { scope: "web", managerId, on, ...(soft ? { soft } : {}) }, ANY));

let pressed: (managerId: string, on: boolean) => void = () => undefined;
/** `fn` hears his own presses, and not what the ear or a Conversation switches. */
export const onSwitched = (fn: (managerId: string, on: boolean) => void): void => { pressed = fn; };
/** He switched voice replies himself. */
export function switchReplies(managerId: string, on: boolean) {
  pressed(managerId, on);
  return putReplies(managerId, on);
}

/** Voice replies of one manager chat: read once, then kept live by `voiceMode` frames. `view` is null while unknown or when the host can't do it. */
export function useVoiceReplies(managerId: string | undefined): { view: RepliesView | null; /** `view` is null only because the read has not ended yet. */ loading: boolean; /** A press here turned replies on, but voice does not work. */ unready: boolean; turnOn: () => void; turnOff: () => void; dismiss: () => void } {
  const socket = useManagersSocket();
  const [view, setView] = useState<RepliesView | null>(null);
  const [none, setNone] = useState(false); // the read ended without a state: it failed, or the host can't do it
  const [unready, setUnready] = useState(false);
  // Gone for good: voice breaking again later does not bring it back.
  useEffect(() => { if (!view?.on || view.ready) setUnready(false); }, [view]);
  const shown = useRef(managerId);
  useEffect(() => {
    shown.current = managerId;
    setView(null);
    setNone(false);
    if (!managerId) return;
    const ctrl = new AbortController();
    getReplies(ctrl.signal).then(
      (s) => {
        if (ctrl.signal.aborted) return;
        setView((cur) => cur ?? (s ? viewOf(s, managerId) : null));
        setNone(!s);
      },
      (err: unknown) => {
        if (ctrl.signal.aborted) return;
        setNone(true); // the chip stays hidden
        console.warn(`voice replies: could not read the state of ${managerId}: ${(err as Error).message}`);
      },
    );
    const off = socket.on("voiceMode" as SocketEvent, (ev: unknown) => setView((cur) => applyFrame(cur, ev, managerId)));
    return () => { ctrl.abort(); off(); };
  }, [socket, managerId]);
  const setOn = useCallback((on: boolean) => {
    if (!managerId) return;
    let before: RepliesView | null = null;
    setView((cur) => { before = cur; return cur ? { ...cur, on, idle: false } : cur; }); // optimistic; the host's answer replaces it
    switchReplies(managerId, on).then(
      (r) => {
        if (shown.current !== managerId) return; // another chat is on screen by now
        const next = viewOf(r.state, managerId);
        setView(next);
        setUnready(next.on && !next.ready);
      },
      (err: unknown) => {
        if (shown.current === managerId) setView(before); // a failure puts the toggle back as it was
        console.warn(`voice replies: could not turn ${on ? "on" : "off"} ${managerId}: ${(err as Error).message}`);
      },
    );
  }, [managerId]);
  const turnOn = useCallback(() => setOn(true), [setOn]);
  const turnOff = useCallback(() => setOn(false), [setOn]);
  const dismiss = useCallback(() => { setUnready(false); setView((v) => (v ? { ...v, idle: false } : v)); }, []);
  return { view, loading: !!managerId && !view && !none, unready, turnOn, turnOff, dismiss };
}
