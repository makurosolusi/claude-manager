import { useEffect, useState } from "react";
import type { ModelsAnswer, SpeechModel, SpeechRole, TryHeard } from "../../speech/speech.types.ts";
import { getSession, loadSession } from "@/lib/api.write.ts";
import { sendAudio } from "@/lib/mic.record.ts";

// Client of the speech model routes (src/server/speech.models.api.ts): this computer's voices, Try it and the voice samples.

export type { ModelsAnswer, SpeechModel, TryHeard };
export const MODELS_API = "/api/speech/models";
export const TRY_LISTEN_API = "/api/speech/try/listen";
const TRY_SPEAK_API = "/api/speech/try/speak";
const PREVIEW_API = "/api/speech/preview";
/** The server's own limit for a clip (TRY_AUDIO_MAX_BYTES). */
export const TRY_CLIP_MAX_BYTES = 2 * 1024 * 1024;
/** The server's own limit for a sentence. */
export const TRY_TEXT_MAX = 300;
const ANY = "*";
const FORBIDDEN = 403;
export const TRY_SAY = {
  big: "That clip is too big to try. Use one under 2 MB.",
  network: "The try did not reach the dashboard. Try again.",
} as const;

export { SAMPLE_TEXT, sampleText } from "../../speech/speech.voices.known.ts";

const pageToken = async () => (getSession() ?? (await loadSession())).token ?? "";
/** Runs a request with the page token, once more with a new one when the dashboard restarted. */
export async function withToken(run: (token: string) => Promise<Response>): Promise<Response> {
  const res = await run(await pageToken());
  if (res.status !== FORBIDDEN) return res;
  return run((await loadSession()).token ?? "");
}
export const errorOf = async (res: Response): Promise<{ error: string; code?: string }> => {
  const b = (await res.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
  const error = typeof b?.error === "string" ? b.error : `The try failed (${res.status}).`;
  return typeof b?.code === "string" ? { error, code: b.code } : { error };
};

/** GET /api/speech/models for `role`. */
export async function getModels(role: SpeechRole, signal?: AbortSignal): Promise<ModelsAnswer> {
  const res = await withToken((token) => fetch(`${MODELS_API}?role=${role}`, { signal, cache: "no-store", headers: token ? { "X-CM-Token": token } : {} }));
  if (!res.ok) throw new Error(`GET ${MODELS_API} failed (${res.status}): ${(await errorOf(res)).error}`);
  return (await res.json()) as ModelsAnswer;
}

export interface ModelsState { data: ModelsAnswer | undefined; error: Error | undefined }
/** The models of `role`, re-read whenever `tick` changes. */
export function useModels(role: SpeechRole, tick: number): ModelsState {
  const [state, setState] = useState<ModelsState>({ data: undefined, error: undefined });
  useEffect(() => {
    const ctrl = new AbortController();
    getModels(role, ctrl.signal).then(
      (data) => setState({ data, error: undefined }),
      (error: unknown) => { if (!ctrl.signal.aborted) setState((s) => ({ data: s.data, error: error instanceof Error ? error : new Error(String(error)) })); },
    );
    return () => ctrl.abort();
  }, [role, tick]);
  return state;
}

export type TryListenResult = { text: string; ms: number } | { error: string; code?: string };
/** Sends an uploaded clip to be written down. */
export async function tryListen(blob: Blob, mime: string, seconds = 0): Promise<TryListenResult> {
  if (blob.size > TRY_CLIP_MAX_BYTES) return { error: TRY_SAY.big, code: "too-long" };
  const clip = blob.type === mime ? blob : new Blob([blob], { type: mime });
  const out = await sendAudio(clip, seconds, await pageToken().catch(() => ""), fetch, TRY_LISTEN_API);
  if ("error" in out) return out.code ? { error: out.error, code: out.code } : { error: out.error };
  return { text: out.text, ms: out.ms ?? 0 };
}

/** POSTs `body` as JSON with the page token; null when the request never reached the dashboard. */
async function postJson(url: string, body: unknown): Promise<Response | null> {
  try {
    return await withToken((token) => fetch(url, {
      method: "POST",
      headers: { "If-Match": ANY, "Content-Type": "application/json", ...(token ? { "X-CM-Token": token } : {}) },
      body: JSON.stringify(body),
    }));
  } catch {
    return null; // the caller says TRY_SAY.network
  }
}
/** A number header ("x-speech-ms"); null when missing or not a number. */
const headerNum = (res: Response, h: string): number | null => {
  const v = res.headers.get(h);
  return v === null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);
};

/** A spoken try: an object URL of the audio (revoke it when done) and how long it took. */
export type TrySpoken = { url: string; ms: number | null } | { error: string; code?: string };
export async function trySpeak(body: { voice: string; text: string }): Promise<TrySpoken> {
  const res = await postJson(TRY_SPEAK_API, body);
  if (!res) return { error: TRY_SAY.network };
  if (!res.ok) return errorOf(res);
  return { url: URL.createObjectURL(await res.blob()), ms: headerNum(res, "x-speech-ms") };
}

/** A voice sample from POST /api/speech/preview (the server picks the sentence); `cached` = the server's stored copy. */
export type PreviewHeard = { url: string; cached: boolean; ms: number | null; usd: number | null } | { error: string; code?: string };
export async function previewVoice(body: { voice: string }): Promise<PreviewHeard> {
  const res = await postJson(PREVIEW_API, { voice: body.voice });
  if (!res) return { error: TRY_SAY.network };
  if (!res.ok) return errorOf(res);
  const cached = res.headers.get("x-speech-cached") === "1";
  return { url: URL.createObjectURL(await res.blob()), cached, ms: headerNum(res, "x-speech-ms"), usd: headerNum(res, "x-speech-usd") };
}

/** A language tag's English name ("id" -> "Indonesian"); the tag itself when unknown. */
export function langName(tag: string): string {
  try {
    const name = new Intl.DisplayNames(["en"], { type: "language" }).of(tag);
    return name && name !== tag ? name : tag;
  } catch {
    return tag;
  }
}
