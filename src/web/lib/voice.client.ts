import { useEffect, useState } from "react";
import { getSession, loadSession, sendJson } from "@/lib/api.write.ts";

// Client of /api/voice (src/server/voice.api.ts) and the plain words of Settings › Voice › Manager voice.
// The shapes are the host's `voice.status` / `voice.test` answers (docs/plans/manager-voice-t696.md); they are defined here, not imported, so the page works against an older host.

export const VOICE_API = "/api/voice";
const ANY = "*";
const FORBIDDEN = 403;
/** Only for a host too old to know the voice verbs; a host whose voice could not start says why instead. */
export const VOICE_WAITING_TEXT = "Manager voice starts after the next update";
const KIND_WORDS: Record<string, string> = {
  auth: "The speech server refused the key",
  network: "Can't reach the speech server",
  timeout: "Can't reach the speech server",
  server: "The speech server had a problem and could not make the voice",
  format: "The speech server sent something that could not be played",
};
/** A speech failure in plain words: by its kind when known, else the engine's own text. */
export const problemWords = (kind: string | null | undefined, text: string): string => (kind ? KIND_WORDS[kind] : undefined) ?? text;
/** Where the voice would speak right now: nowhere (text only), this computer, or a browser tab. Never on Telegram. */
export type VoiceRoute = "text" | "computer" | "browser";
export type VoiceWhere = "auto" | "computer" | "browser";
/** What the page tells the host about this tab: visible, sound can play here, and whether the owner just clicked or typed (a heartbeat is false). */
export interface SeenBody { visible: boolean; audio: boolean; input: boolean; talk?: boolean }

/** This page load, so the host can give each spoken reply to one page only. `randomUUID` is missing on plain http. */
export const PAGE_ID: string = globalThis.crypto?.randomUUID?.() ?? `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

export interface VoiceStatus {
  /** False when the host could not start the voice; `reason` says why. Missing from older hosts (read as running). */
  running?: boolean;
  reason?: string;
  enabled: boolean;
  /** A speech token is stored (never the token itself). */
  token: boolean;
  route: VoiceRoute;
  lastSpokenAt: number | string | null;
  lastError: string | null;
  /** auth, server, network, timeout or format when the speech server failed. */
  lastErrorKind?: string | null;
  spokenThisHour?: number;
  voices?: string[];
  /** Models the server lists, and the one in use now ("auto" resolved). */
  models?: string[];
  model?: string;
}
export interface VoiceSettings { enabled: boolean; where: VoiceWhere; awayMin: number; maxPerHour: number; whenPresent: boolean; baseUrl: string; model: string; voice: string; lang: string | null; /** Plain words when the saved speech server address can't be used. */ addressProblem?: string | null }
export interface VoiceView {
  settings: VoiceSettings; status: VoiceStatus | null; /** A speech server key is in the secret vault (never the key itself). */ keySaved?: boolean;
  /** Some speaking provider (OpenRouter or the speech server) has a key; missing from older dashboards. */ speakReady?: boolean; hostDown?: true; hostOld?: true;
}
/** The voice can speak: any speaking provider has a key (the host falls back to OpenRouter), else the speech server key, else the host's word. */
export const canSpeak = (view: VoiceView): boolean => view.speakReady ?? view.keySaved ?? view.status?.token ?? false;
export const NO_SPEAK_KEY_TEXT = "Paused: add a key for a provider that speaks (OpenRouter or the speech server) in Speech providers.";
export type VoiceKey = keyof VoiceSettings;

const pageToken = async () => (getSession() ?? (await loadSession())).token;

/** GET /api/voice with the page token. */
export async function getVoice(signal?: AbortSignal): Promise<VoiceView> {
  const once = async () => {
    const token = await pageToken();
    return fetch(VOICE_API, { signal, cache: "no-store", headers: token ? { "X-CM-Token": token } : {} });
  };
  let res = await once();
  if (res.status === FORBIDDEN) {
    await loadSession(); // the dashboard restarted with a new token
    res = await once();
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: unknown };
    throw new Error(`GET ${VOICE_API} failed (${res.status}): ${typeof err.error === "string" ? err.error : res.statusText}`);
  }
  return (await res.json()) as VoiceView;
}

/** The voice view, re-read whenever `tick` changes. */
export function useVoice(tick: number): { data: VoiceView | undefined; error: Error | undefined } {
  const [state, setState] = useState<{ data: VoiceView | undefined; error: Error | undefined }>({ data: undefined, error: undefined });
  useEffect(() => {
    const ctrl = new AbortController();
    getVoice(ctrl.signal).then(
      (data) => setState({ data, error: undefined }),
      (error: unknown) => { if (!ctrl.signal.aborted) setState((s) => ({ data: s.data, error: error instanceof Error ? error : new Error(String(error)) })); },
    );
    return () => ctrl.abort();
  }, [tick]);
  return state;
}

export const putVoiceSetting = <K extends VoiceKey>(key: K, value: VoiceSettings[K]) =>
  sendJson<{ settings: VoiceSettings }>("PUT", `${VOICE_API}/settings`, { key, value }, ANY);
/** A test or preview answer; `id` is a clip for this tab to play (where "here", and every preview). */
export interface VoiceTestResult { ok: boolean; ms?: number; error?: string; kind?: string; id?: string }
export const testVoice = (where?: Exclude<VoiceWhere, "auto"> | "here") => sendJson<VoiceTestResult>("POST", `${VOICE_API}/test`, where ? { where } : {}, ANY);
export const markVoiceSeen = (body: SeenBody) => sendJson<{ ok: boolean }>("POST", `${VOICE_API}/seen`, { ...body, page: PAGE_ID }, ANY);
/** The page closes: it gives up the replies it was reading. */
export function leaveVoice(): void {
  const body = { visible: false, audio: false, input: false, page: PAGE_ID, gone: true };
  sendJson("POST", `${VOICE_API}/seen`, body, ANY, { keepalive: true })
    .catch((err: unknown) => console.debug("[voice] the host was not told this page closed:", err));
}
/** The owner cut a spoken reply short: the host stops making the rest of it and tells his other tabs to stop playing (T-877). */
export const stopVoiceReply = () => sendJson<{ ok: boolean; stopped?: boolean }>("POST", `${VOICE_API}/stop`, {}, ANY);

const ROUTE_WORDS: Record<VoiceRoute, string> = { text: "nowhere right now (you are here, so updates stay text)", computer: "on this computer", browser: "in your browser" };
/** With "also speak while I'm at the screen" on, text only means no open tab can play sound and this Mac has no player. */
const PRESENT_TEXT_WORDS = "nowhere right now (no dashboard tab with sound on and no player on this computer, so updates stay text)";
export const WHERE_LABELS: Record<VoiceWhere, string> = { auto: "Auto", computer: "This computer", browser: "This browser" };

/** F1..F5 read as "Female 1..5", M1..M5 as "Male 1..5"; other names as they are. */
export function voiceLabel(name: string): string {
  const m = /^([FM])(\d{1,2})$/.exec(name);
  return m ? `${m[1] === "F" ? "Female" : "Male"} ${m[2]}` : name;
}

/** The one plain line at the top of the card: ready and where it would speak, or why it is paused. */
export function summaryLine(view: VoiceView, hereCanPlay: boolean): { text: string; ok: boolean } {
  const { settings: s, status } = view;
  if (view.hostDown) return { text: "Paused: the background service isn't running.", ok: false };
  if (!status) return { text: VOICE_WAITING_TEXT, ok: false };
  if (status.running === false) return { text: `Paused: ${status.reason ?? "the voice could not start"}.`, ok: false };
  if (!canSpeak(view)) return { text: NO_SPEAK_KEY_TEXT, ok: false };
  if (s.addressProblem) return { text: "Paused: fix the speech server address under Speech server.", ok: false };
  if (!s.enabled) return { text: "Off: turn on Speak updates to hear your managers.", ok: false };
  if (status.route === "text") return { text: "Ready. Right now updates stay text (you are here).", ok: true };
  const where = status.route === "browser" ? (hereCanPlay ? "in this browser" : "in a browser tab") : ROUTE_WORDS[status.route];
  return { text: `Ready. Right now it would speak ${where}.`, ok: true };
}

/** "3 min ago", "just now"; "never" when it has not spoken. `at` is epoch ms or an ISO date. */
export function agoText(at: number | string | null | undefined, now: number): string {
  const t = typeof at === "string" ? Date.parse(at) : at;
  if (t === null || t === undefined || !Number.isFinite(t)) return "never";
  const min = Math.floor(Math.max(0, now - t) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
}

/** The status lines in plain words: on or off, where it speaks now, last spoken, last problem. `speaks`: some speaking provider has a key (canSpeak). */
export function statusLines(s: VoiceStatus, now: number, whenPresent = false, speaks = s.token): { label: string; value: string; bad?: boolean }[] {
  const on = s.enabled && speaks;
  const words = whenPresent ? { ...ROUTE_WORDS, text: PRESENT_TEXT_WORDS } : ROUTE_WORDS;
  return [
    { label: "Status", value: !s.enabled ? "Off" : speaks ? "On" : "On, but it needs a key for OpenRouter or the speech server" },
    { label: "Speaks now", value: on ? (words[s.route] ?? words.text) : "nowhere" },
    { label: "Last spoke", value: agoText(s.lastSpokenAt, now) },
    { label: "Last problem", value: s.lastError === null ? "none" : problemWords(s.lastErrorKind, s.lastError), bad: s.lastError !== null },
  ];
}
