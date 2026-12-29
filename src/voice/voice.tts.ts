import { assertUrlUsable } from "../feedback/feedback.config.ts";
import { isLocalBase, LOCAL_BASE, localHere } from "../speech/local/local.here.ts";
import { localFiles } from "../speech/local/local.ready.ts";
import { authHeader, LOCAL_TIMEOUT_MS, retryAfterSeconds, sendsKey, speechFetch } from "../speech/speech.http.ts";
import { FALLBACK_VOICES } from "./voice.config.ts";
import type { VoiceInfo } from "./voice.types.ts";

// Client of an OpenAI-style speech server: POST {baseUrl}/audio/speech, GET {baseUrl}/audio/voices. The token goes only in
// the Authorization header and is never part of an error message.

export interface TtsConfig {
  baseUrl: string;
  model: string;
  voice: string;
  lang: string;
  /** "" or NO_KEY = no Authorization header. */
  token: string;
  /** Asked as `response_format`; absent = mp3. */
  format?: "mp3" | "wav";
}
export interface TtsOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Stops the request (the host ends). */
  signal?: AbortSignal;
}

export type TtsErrorCode = "auth" | "server" | "network" | "timeout" | "format" | "rate" | "billing" | "input";

export class TtsError extends Error {
  /** `retryAfterS`: seconds a 429 asked to wait (its retry-after), else null. */
  constructor(readonly code: TtsErrorCode, message: string, readonly retryAfterS: number | null = null) {
    super(`speech: ${message}`);
    this.name = "TtsError";
  }
}

export const TTS_TIMEOUT_MS = 20_000;
/** The API's input limit (characters). */
export const TTS_INPUT_MAX = 4096;
/** An answer larger than this is not a spoken update. */
export const TTS_AUDIO_MAX_BYTES = 5 * 1024 * 1024;
const LIMITS = { input: TTS_INPUT_MAX, bytes: TTS_AUDIO_MAX_BYTES, timeoutMs: TTS_TIMEOUT_MS };
/** This computer takes longer texts and time to start, and answers in WAV, about ten times the size of mp3. */
const LOCAL_LIMITS: typeof LIMITS = { input: 5_000, bytes: 60 * 1024 * 1024, timeoutMs: LOCAL_TIMEOUT_MS };
const VOICES_LIMIT = 50;
/** Statuses meaning this text was not accepted (another provider may still take it). */
const INPUT_STATUSES: ReadonlySet<number> = new Set([400, 413, 415, 422]);

const WARM_EVERY_MS = 20_000;
let warmedAt = -Infinity;

export interface WarmDeps {
  /** This computer can speak and has its speaking files. */
  ready(): boolean;
  fetch: typeof speechFetch;
  now(): number;
  log(line: string): void;
}
const WARM: WarmDeps = {
  ready: () => localHere() && localFiles.here("speak", "id"), // one set of files for every language
  fetch: speechFetch,
  now: Date.now,
  log: (line) => console.error(line),
};

/** Has the engine load its voice before the first sentence. Returns at once, never throws, never starts a download. */
export function warmVoice(d: WarmDeps = WARM): void {
  const run = async () => {
    if (d.now() - warmedAt < WARM_EVERY_MS || !d.ready()) return;
    warmedAt = d.now();
    const res = await d.fetch(`${LOCAL_BASE}/warm`, { method: "POST", body: JSON.stringify({ speak: true }), signal: AbortSignal.timeout(LOCAL_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`the engine answered HTTP ${res.status}`);
  };
  void run().catch((err: Error) => d.log(`voice: the voice could not be loaded ahead: ${err.message}`));
}

/** One request with the bearer token; 401/403,402, 429 and redirects throw `TtsError`, other statuses return. */
export async function call(url: string, init: RequestInit, token: string, o: TtsOptions): Promise<Response> {
  assertUrlUsable(url, "voice.baseUrl");
  const f = o.fetch ?? speechFetch;
  try {
    const res = await f(url, { ...init, headers: { ...init.headers, ...authHeader(token) }, redirect: "manual", signal: AbortSignal.any([AbortSignal.timeout(o.timeoutMs ?? TTS_TIMEOUT_MS), ...(o.signal ? [o.signal] : [])]) });
    if (res.status === 401 || res.status === 403) throw new TtsError("auth", `refused the token (${res.status})`);
    if (res.status === 429) throw new TtsError("rate", "is at its limit (429)", retryAfterSeconds(res.headers.get("retry-after"), Date.now()));
    if (res.status === 402) throw new TtsError("billing", "needs credit (402)");
    if (res.status >= 300 && res.status < 400) throw new TtsError("server", `redirected (${res.status}); use the final address`);
    return res;
  } catch (err) {
    if (err instanceof TtsError) throw err;
    const name = (err as Error).name;
    if (name === "TimeoutError" || name === "AbortError") throw new TtsError("timeout", "did not answer in time");
    const message = (err as Error).message;
    throw new TtsError("network", `request failed: ${sendsKey(token) ? message.replaceAll(token, "***") : message}`.slice(0, 200));
  }
}

/** The content type of spoken audio from its first bytes: RIFF is wav, anything else is taken as mp3. */
export const audioType = (bytes: Uint8Array): "audio/wav" | "audio/mpeg" =>
  bytes.length >= 4 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 ? "audio/wav" : "audio/mpeg";

/** The audio for `input` (mp3 unless `cfg.format` asks for wav). Throws `TtsError`. */
export async function synthesize(cfg: TtsConfig, input: string, o: TtsOptions = {}): Promise<Uint8Array<ArrayBuffer>> {
  const max = isLocalBase(cfg.baseUrl) ? LOCAL_LIMITS : LIMITS;
  const body = JSON.stringify({ model: cfg.model, voice: cfg.voice, input: input.slice(0, max.input), response_format: cfg.format ?? "mp3", lang: cfg.lang });
  const res = await call(`${cfg.baseUrl}/audio/speech`, { method: "POST", headers: { "content-type": "application/json" }, body }, cfg.token, { ...o, timeoutMs: o.timeoutMs ?? max.timeoutMs });
  if (!res.ok) throw new TtsError(INPUT_STATUSES.has(res.status) ? "input" : "server", `answered ${res.status}`);
  let audio: Uint8Array<ArrayBuffer>;
  try {
    audio = new Uint8Array(await res.arrayBuffer());
  } catch (err) {
    throw new TtsError("network", `audio not received: ${(err as Error).message}`.slice(0, 200));
  }
  if (audio.length === 0 || audio.length > max.bytes) throw new TtsError("format", `audio of ${audio.length} bytes`);
  return audio;
}

/** Voice names the server offers; the built-in list when it has no such route or an unknown shape. A refused token still throws. */
export async function listVoices(cfg: TtsConfig, o: TtsOptions = {}): Promise<string[]> {
  let res: Response;
  try {
    res = await call(`${cfg.baseUrl}/audio/voices`, { method: "GET" }, cfg.token, o);
  } catch (err) {
    if (err instanceof TtsError && err.code === "auth") throw err;
    return [...FALLBACK_VOICES];
  }
  if (!res.ok) return [...FALLBACK_VOICES];
  const json: unknown = await res.json().catch(() => null);
  const list = Array.isArray(json) ? json : json && typeof json === "object" && Array.isArray((json as { voices?: unknown }).voices) ? (json as { voices: unknown[] }).voices : null;
  const names = (list ?? []).map((v) => (typeof v === "string" ? v : v && typeof v === "object" ? ((v as { id?: unknown; name?: unknown }).id ?? (v as { name?: unknown }).name) : null)).filter((v): v is string => typeof v === "string" && v.length > 0 && v.length <= 64);
  return names.length > 0 ? names.slice(0, VOICES_LIMIT) : [...FALLBACK_VOICES];
}

const DESCRIPTION_MAX = 120;
const genderOf = (v: unknown): VoiceInfo["gender"] => {
  const g = typeof v === "string" ? v.trim().toLowerCase() : "";
  return g === "female" || g === "f" || g === "woman" ? "female" : g === "male" || g === "m" || g === "man" ? "male" : null;
};
/** Gender from a name like F2 or M1 (the Supertonic naming), else null. */
export const genderFromName = (id: string): VoiceInfo["gender"] => (/^f\d*$/i.test(id) ? "female" : /^m\d*$/i.test(id) ? "male" : null);

/** The server's voices with `gender` and `description` when it sends them; gender otherwise from the F/M prefix. Same fallbacks as `listVoices`. */
export async function listVoiceInfo(cfg: TtsConfig, o: TtsOptions = {}): Promise<VoiceInfo[]> {
  const fallback = () => FALLBACK_VOICES.map((id) => ({ id, gender: genderFromName(id) }));
  let res: Response;
  try {
    res = await call(`${cfg.baseUrl}/audio/voices`, { method: "GET" }, cfg.token, o);
  } catch (err) {
    if (err instanceof TtsError && err.code === "auth") throw err;
    return fallback();
  }
  if (!res.ok) return fallback();
  const json: unknown = await res.json().catch(() => null);
  const list = Array.isArray(json) ? json : json && typeof json === "object" && Array.isArray((json as { voices?: unknown }).voices) ? (json as { voices: unknown[] }).voices : [];
  const out: VoiceInfo[] = [];
  for (const v of list) {
    const rec = v && typeof v === "object" ? (v as { id?: unknown; name?: unknown; gender?: unknown; description?: unknown }) : null;
    const id = typeof v === "string" ? v : (rec?.id ?? rec?.name);
    if (typeof id !== "string" || !id || id.length > 64) continue;
    const description = typeof rec?.description === "string" && rec.description.trim() ? rec.description.trim().slice(0, DESCRIPTION_MAX) : undefined;
    out.push({ id, gender: genderOf(rec?.gender) ?? genderFromName(id), ...(description ? { description } : {}) });
  }
  return out.length ? out.slice(0, VOICES_LIMIT) : fallback();
}

/** Model ids of GET {baseUrl}/models (OpenAI-style `{ data: [{ id }] }`); empty when the server has no such list, so the caller keeps its default. */
export async function listModels(cfg: Pick<TtsConfig, "baseUrl" | "token">, o: TtsOptions = {}): Promise<string[]> {
  let res: Response;
  try {
    res = await call(`${cfg.baseUrl}/models`, { method: "GET" }, cfg.token, o);
  } catch {
    return []; // detection is a nicety: a server without /models, or a refused key, keeps the default model
  }
  if (!res.ok) return [];
  const json: unknown = await res.json().catch(() => null);
  const data = json && typeof json === "object" && Array.isArray((json as { data?: unknown }).data) ? (json as { data: unknown[] }).data : [];
  return data.map((m) => (m && typeof m === "object" ? (m as { id?: unknown }).id : null)).filter((v): v is string => typeof v === "string" && v.length > 0 && v.length <= 64).slice(0, VOICES_LIMIT);
}

const TTS_LIKE = /tts|speech|supertonic/i;
/** The first speech-looking model the server lists, else `fallback`. */
export const pickModel = (models: readonly string[], fallback: string): string => models.find((m) => TTS_LIKE.test(m)) ?? fallback;
