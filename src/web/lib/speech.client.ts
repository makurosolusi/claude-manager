import { useEffect, useState } from "react";
import type { OldKey, ProviderView, SpeechFail, SpeechProviderId, SpeechRole, SpeechView } from "../../speech/speech.types.ts";
import { ApiWriteError, getSession, loadSession, sendJson } from "@/lib/api.write.ts";

// Client of /api/speech (src/server/speech.api.ts): how listening and speaking are on this computer.

export type { ProviderView, SpeechFail, SpeechProviderId, SpeechRole, SpeechView };
export const SPEECH_API = "/api/speech";
const ANY = "*";
const FORBIDDEN = 403;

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

/** One press of the mic asks several things of GET /api/speech: within this long they share one answer. */
const SHARE_MS = 2_000;
let shared: { at: number; view: Promise<SpeechView> } | null = null;
/** getSpeech, or the same request when one was made just now. A failed one is not shared again. */
export function sharedSpeech(now: number = Date.now()): Promise<SpeechView> {
  if (shared && now >= shared.at && now - shared.at < SHARE_MS) return shared.view;
  const mine = { at: now, view: getSpeech() };
  shared = mine;
  mine.view.catch(() => { if (shared === mine) shared = null; }); // the callers tell why
  return mine.view;
}
/** The next sharedSpeech asks anew. */
export const forgetSpeech = (): void => { shared = null; };

/** How long "this computer can listen / speak" is trusted before GET /api/speech is asked again. */
export const LISTEN_CHECK_TTL_MS = 30_000;
/** Which roles can be used. */
export interface SpeechReady { listen: boolean; speak: boolean }
/** The part of the view speechReady reads. */
type ReadyView = Pick<SpeechView, "listenReady" | "speakReady">;
let readyCache: { at: number; ready: SpeechReady } | null = null;

const readySubs = new Set<() => void>();
/** `f` runs whenever this tab may have changed what voice can do (see resetListenCheck). */
export const onSpeechChange = (f: () => void): (() => void) => { readySubs.add(f); return () => { readySubs.delete(f); }; };
/** Forget the cached answer (the files just came, or a test starts). */
export const resetListenCheck = (): void => { readyCache = null; forgetSpeech(); readySubs.forEach((f) => f()); };

/** Whether voice can listen and speak, cached for LISTEN_CHECK_TTL_MS. When it cannot be checked both say true: the server is the backstop. */
export async function speechReady(load: () => Promise<ReadyView> = sharedSpeech, now: () => number = Date.now): Promise<SpeechReady> {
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

/** Whether voice can listen (see speechReady). */
export const listenReady = async (load?: () => Promise<ReadyView>, now?: () => number): Promise<boolean> => (await speechReady(load, now)).listen;

/** The speech view, re-read whenever `tick` changes. */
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

/** Removes the saved key of a service that is gone. */
export const removeSpeechKey = (id: OldKey["id"]) => sendJson<{ removed: boolean }>("DELETE", `${SPEECH_API}/key/${id}`, undefined, ANY);

/** "0.4 s", "12 s"; "" when unknown. */
export function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "";
  return ms < 10_000 ? `${Math.max(0.1, ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;
}
