import { useEffect, useState } from "react";
import type { ProviderView, SpeechProviderId, SpeechRole, SpeechView } from "../../speech/speech.types.ts";
import { ApiWriteError, getSession, loadSession, sendJson } from "@/lib/api.write.ts";

// Client of /api/speech (src/server/speech.api.ts) and the plain words of Settings › Voice › Speech providers.

export type { ProviderView, SpeechProviderId, SpeechRole, SpeechView };
export const SPEECH_API = "/api/speech";
/** The speech server row of the providers card; `voice-key` (the old speech server key spot) lands there too. */
export const SPEECH_SERVER_HREF = "#/settings/voice?focus=speech-server";
/** The OpenRouter row: its key both listens and speaks. */
export const OPENROUTER_HREF = "#/settings/voice?focus=speech-openrouter";
const ANY = "*";
const FORBIDDEN = 403;

/** PUT /api/speech/key/:id: `works` is null when the key could not be checked. */
export interface KeySaved { saved: boolean; works: boolean | null; why?: string }

const pageToken = async () => (getSession() ?? (await loadSession())).token;

/** GET /api/speech with the page token. */
export async function getSpeech(signal?: AbortSignal): Promise<SpeechView> {
  const once = async () => {
    const token = await pageToken();
    return fetch(SPEECH_API, { signal, cache: "no-store", headers: token ? { "X-CM-Token": token } : {} });
  };
  let res = await once();
  if (res.status === FORBIDDEN) {
    await loadSession(); // the dashboard restarted with a new token
    res = await once();
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: unknown };
    throw new Error(`GET ${SPEECH_API} failed (${res.status}): ${typeof err.error === "string" ? err.error : res.statusText}`);
  }
  return (await res.json()) as SpeechView;
}

/** How long "a listening / speaking key is saved" is trusted before GET /api/speech is asked again. */
export const LISTEN_CHECK_TTL_MS = 30_000;
/** Which roles have a provider with a usable key. */
export interface SpeechReady { listen: boolean; speak: boolean }
let readyCache: { at: number; ready: SpeechReady } | null = null;

/** Forget the cached answer (a key was just saved or removed, or a test starts). */
export const resetListenCheck = (): void => { readyCache = null; };

/** Whether a listening and a speaking provider have a key, cached for LISTEN_CHECK_TTL_MS. When it cannot be checked both say true: the server is the backstop. */
export async function speechReady(load: () => Promise<SpeechView> = getSpeech, now: () => number = Date.now): Promise<SpeechReady> {
  if (readyCache && now() - readyCache.at < LISTEN_CHECK_TTL_MS) return readyCache.ready;
  try {
    const v = await load();
    const ready = { listen: v.listenReady, speak: v.speakReady !== false }; // an older dashboard without speakReady: the host's answer decides
    readyCache = { at: now(), ready };
    return ready;
  } catch (err) {
    console.warn(`speech: GET ${SPEECH_API} failed, trying anyway: ${err instanceof Error ? err.message : String(err)}`);
    return { listen: true, speak: true }; // not cached: ask again next click
  }
}

/** Whether a listening provider has a key (see speechReady). */
export const listenReady = async (load?: () => Promise<SpeechView>, now?: () => number): Promise<boolean> => (await speechReady(load, now)).listen;

/** The providers view, re-read whenever `tick` changes. */
export function useSpeech(tick: number): { data: SpeechView | undefined; error: Error | undefined } {
  const [state, setState] = useState<{ data: SpeechView | undefined; error: Error | undefined }>({ data: undefined, error: undefined });
  useEffect(() => {
    const ctrl = new AbortController();
    getSpeech(ctrl.signal).then(
      (data) => setState({ data, error: undefined }),
      (error: unknown) => { if (!ctrl.signal.aborted) setState((s) => ({ data: s.data, error: error instanceof Error ? error : new Error(String(error)) })); },
    );
    return () => ctrl.abort();
  }, [tick]);
  return state;
}

/** A failed write in the server's own plain words, never the method, path and status. */
export const speechError = (e: unknown): string => (e instanceof ApiWriteError ? e.serverMessage : e instanceof Error ? e.message : String(e));

export const putSpeechKey =(id: SpeechProviderId, token: string) => sendJson<KeySaved>("PUT", `${SPEECH_API}/key/${id}`, { token }, ANY);
export const removeSpeechKey = (id: SpeechProviderId) => sendJson<{ removed: boolean }>("DELETE", `${SPEECH_API}/key/${id}`, undefined, ANY);
export const putSpeechOrder = (role: SpeechRole, ids: SpeechProviderId[]) => sendJson<SpeechView>("PUT", `${SPEECH_API}/order`, { role, ids }, ANY);

/** The providers of a role in their order (on ones first, by place). */
export const orderOf = (view: SpeechView, role: SpeechRole): SpeechProviderId[] =>
  view.providers.filter((p) => p[role] !== null).sort((a, b) => a[role]! - b[role]!).map((p) => p.id);

/** The role's order with `id` turned on (added last) or off; null when that would leave the role with none. */
export function toggled(view: SpeechView, role: SpeechRole, id: SpeechProviderId): SpeechProviderId[] | null {
  const ids = orderOf(view, role);
  const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
  return next.length ? next : null;
}

/** The role's order with `id` moved to the front. */
export const firstOf = (view: SpeechView, role: SpeechRole, id: SpeechProviderId): SpeechProviderId[] => [id, ...orderOf(view, role).filter((x) => x !== id)];

const clock = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** One provider's state in plain words, and whether it is a problem. */
export function statusWords(p: ProviderView): { text: string; bad: boolean } {
  switch (p.status) {
    case "ready": return { text: "Ready", bad: false };
    case "needs-key": return { text: "Needs a key", bad: false };
    case "limit": return { text: p.until ? `Limit used up until ${clock(p.until)}` : "Limit used up", bad: true };
    case "down": return { text: p.until ? `Not answering; tried again after ${clock(p.until)}` : "Not answering", bad: true };
    case "refused": return { text: "Key refused: paste a new one", bad: true };
  }
}

/** The words for what a provider does, as the toggles name it. */
export const ROLE_WORDS: Readonly<Record<SpeechRole, string>> = { listen: "Listens", speak: "Speaks" };
