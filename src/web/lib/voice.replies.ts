import { useCallback, useEffect, useState } from "react";
import { getSession, loadSession, sendJson } from "@/lib/api.write.ts";
import { words } from "../../lang/lang.ts";
import type { SocketEvent } from "./managers.socket.ts";
import { useManagersSocket } from "./use.managers.ts";
import { VOICE_API } from "./voice.client.ts";

// "Voice replies": while on, a manager's answers to the owner are also spoken. Client of /api/voice/replies (src/server/voice.api.ts) and the
// live `voiceMode` frames. The shapes are defined here, not imported, so the page works against an older host (the chip hides).

export const REPLIES_API = `${VOICE_API}/replies`;
/** Where voice replies without a speech key send the owner: Settings › Voice › Manager voice, on the key field. */
export const VOICE_KEY_HREF = "#/settings/voice?focus=voice-key";
/** The note of a mode that switched itself off, and the one line for a voice that was never set up with its link. */
export const REPLIES_SAY = words(
  { idle: "Voice replies turned off after a quiet stretch", setupText: "Voice isn't set up yet.", setupLink: "Set up (2 min)" },
  { idle: "Balasan suara dimatikan setelah lama hening", setupText: "Suara belum disiapkan.", setupLink: "Siapkan (2 mnt)" },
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

export const putReplies = (managerId: string, on: boolean) =>
  sendJson<{ state: RepliesState }>("PUT", REPLIES_API, { scope: "web", managerId, on }, ANY);

/** Voice replies of one manager chat: read once, then kept live by `voiceMode` frames. `view` is null while unknown or when the host can't do it. */
export function useVoiceReplies(managerId: string | undefined): { view: RepliesView | null; turnOn: () => void; turnOff: () => void; dismiss: () => void } {
  const socket = useManagersSocket();
  const [view, setView] = useState<RepliesView | null>(null);
  useEffect(() => {
    setView(null);
    if (!managerId) return;
    const ctrl = new AbortController();
    getReplies(ctrl.signal).then(
      (s) => { if (!ctrl.signal.aborted) setView((cur) => cur ?? (s ? viewOf(s, managerId) : null)); },
      (err: unknown) => { if (!ctrl.signal.aborted) console.warn(`voice replies: could not read the state of ${managerId}: ${(err as Error).message}`); }, // the chip stays hidden
    );
    const off = socket.on("voiceMode" as SocketEvent, (ev: unknown) => setView((cur) => applyFrame(cur, ev, managerId)));
    return () => { ctrl.abort(); off(); };
  }, [socket, managerId]);
  const setOn = useCallback((on: boolean) => {
    if (!managerId) return;
    let before: RepliesView | null = null;
    setView((cur) => { before = cur; return cur ? { ...cur, on, idle: false } : cur; }); // optimistic; the host's answer replaces it
    putReplies(managerId, on).then(
      (r) => setView(viewOf(r.state, managerId)),
      (err: unknown) => {
        setView(before); // a failure puts the toggle back as it was
        console.warn(`voice replies: could not turn ${on ? "on" : "off"} ${managerId}: ${(err as Error).message}`);
      },
    );
  }, [managerId]);
  const turnOn = useCallback(() => setOn(true), [setOn]);
  const turnOff = useCallback(() => setOn(false), [setOn]);
  const dismiss = useCallback(() => setView((v) => (v ? { ...v, idle: false } : v)), []);
  return { view, turnOn, turnOff, dismiss };
}
