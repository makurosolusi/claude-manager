import { LOCAL_BASE, localHere } from "./local/local.here.ts";
import { LISTEN_SETS } from "./local/local.pins.ts";
import { type LocalFiles, localFiles, notHereYet, setOf } from "./local/local.ready.ts";
import { cleanTranscript } from "./speech.clean.ts";
import type { SpeechHealth } from "./speech.health.ts";
import { LISTEN_MS_PER_AUDIO_S, LOCAL_TIMEOUT_MS, NO_KEY, SpeechCallError, speechCall } from "./speech.http.ts";
import { localListener } from "./speech.local.ts";
import type { Heard, HeardFail, SpeechFail, UsageRow } from "./speech.types.ts";

// Listening: audio to text by this computer and nobody else. Audio stays in memory; logs and usage rows keep seconds, ms and
// the character count, never the transcript.

/** The Bot API download maximum. */
export const AUDIO_MAX_BYTES = 20 * 1024 * 1024;
export const AUDIO_MAX_SECONDS = 600;

export interface ListenDeps {
  /** Spoken language code, e.g. pickLang(ownerLanguage, "") = "id". */
  lang: string;
  /** The audio is a part of a longer recording: short answers at its edges are kept (speech.clean.ts). */
  keepEdges?: boolean;
  /** Words the recogniser should expect. */
  prompt?: string;
  health: SpeechHealth;
  /** Instead of the engine of this computer (tests). */
  fetch?: typeof fetch;
  /** Per request; absent = localTimeoutMs of the clip's length. */
  timeoutMs?: number;
  now?: () => number;
  log?: (line: string) => void;
  /** Records a usage row (appendUsage); a failure is logged, the transcript still returns. */
  usage?: (row: UsageRow) => void | Promise<void>;
  /** The files of this computer (tests: never the network). */
  files?: LocalFiles;
}

/** The words a check for a call expects. */
export const WAKE_PROMPT = "Hai manager. Oke manager.";

const FILE_NAMES: Readonly<Record<string, string>> = {
  "audio/webm": "voice.webm", "video/webm": "voice.webm",
  "audio/ogg": "voice.ogg", "audio/opus": "voice.ogg", "application/ogg": "voice.ogg",
  "audio/mp4": "voice.m4a", "audio/m4a": "voice.m4a", "audio/x-m4a": "voice.m4a", "audio/aac": "voice.m4a", "video/mp4": "voice.m4a",
  "audio/mpeg": "voice.mp3", "audio/mp3": "voice.mp3",
  "audio/wav": "voice.wav", "audio/x-wav": "voice.wav", "audio/wave": "voice.wav",
};
/** The upload file name for an audio type (parameters such as `;codecs=opus` ignored); null = not readable. */
export const audioFileName = (mime: string): string | null => FILE_NAMES[mime.split(";")[0]!.trim().toLowerCase()] ?? null;

const LANG_NAMES = new Intl.DisplayNames(["en"], { type: "language" });
const HEARS = new Intl.ListFormat("en-GB").format(Object.keys(LISTEN_SETS).map((l) => LANG_NAMES.of(l)!));
/** Why this computer can't write down `lang`. */
export const cantHear = (lang: string): string => `This computer can't hear ${/^[a-z]{2,3}$/.test(lang) ? LANG_NAMES.of(lang) : "that language"} yet. It hears ${HEARS}.`;

export const SAY = {
  type: "This kind of audio can't be read; send ogg, webm, m4a, mp3 or wav.",
  big: `Audio up to ${AUDIO_MAX_BYTES / 1024 / 1024} MB and ${AUDIO_MAX_SECONDS / 60} minutes is read; send it in parts or type it.`,
  silence: "Didn't catch any words.",
  /** The page knows a slow answer by these very words (CONV_SAY.slow in conversation.vad.ts) and keeps the talk going: change both together. */
  slow: "Couldn't hear you: speech service slow (timeout).",
  /** Nothing local runs here (speaking says it too). */
  cantHere: "Voice can't run on this computer: it needs 64-bit macOS, Windows, or Linux with glibc.",
} as const;

const NO_ANSWER = "This computer could not listen just now; try again or type it.";
const whyOf = (cls: SpeechFail): string => (cls === "input" ? "The audio could not be read; try again or type it." : cls === "timeout" ? SAY.slow : NO_ANSWER);

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/** What this computer answers while its files are not here. */
const NOT_HERE_STATUS = 503;
/** Time for the engine to start, and more for a long clip; a clip of unknown length may be the longest. */
export const localTimeoutMs = (seconds = AUDIO_MAX_SECONDS): number => LOCAL_TIMEOUT_MS + Math.max(0, seconds) * LISTEN_MS_PER_AUDIO_S;

async function ask(model: string, audio: Uint8Array, mime: string, file: string, timeoutMs: number, d: ListenDeps): Promise<{ text: string; duration: number | null }> {
  const form = new FormData();
  form.append("file", new Blob([audio as Uint8Array<ArrayBuffer>], { type: mime }), file);
  form.append("model", model);
  form.append("language", d.lang);
  form.append("response_format", "verbose_json");
  form.append("temperature", "0");
  if (d.prompt) form.append("prompt", d.prompt);
  const res = await speechCall(`${LOCAL_BASE}/audio/transcriptions`, { method: "POST", body: form }, NO_KEY, { fetch: d.fetch, timeoutMs, now: d.now });
  const json = (await res.json().catch(() => null)) as { text?: unknown; duration?: unknown } | null;
  if (!json || typeof json.text !== "string") throw new SpeechCallError("server", "answered without a transcript");
  return { text: json.text.trim(), duration: num(json.duration) };
}

/** Audio to text on this computer. Never throws when it can't: `why` says it in one sentence. The transcript is cleaned
 *  (speech.clean.ts); the clip's length bounds its speech, so a lone "terima kasih" in a short clip is dropped. */
export async function transcribe(audio: Uint8Array, mime: string, hint: { seconds?: number }, d: ListenDeps): Promise<Heard | HeardFail> {
  const now = d.now ?? Date.now;
  const no = (why: string, more: Partial<HeardFail> = {}): HeardFail => ({ why, notice: null, ...more });
  const file = audioFileName(mime);
  if (!file) return no(SAY.type);
  if (audio.length === 0) return no(SAY.silence);
  if (audio.length > AUDIO_MAX_BYTES || (hint.seconds ?? 0) > AUDIO_MAX_SECONDS) return no(SAY.big);
  if (!localHere()) return no(SAY.cantHere, { cant: "machine" });
  const model = localListener(d.lang)?.id;
  if (!model) return no(cantHear(d.lang), { cant: "language" });
  const files = d.files ?? localFiles;
  const missing = !files.here("listen", d.lang);
  if (missing) files.fetch("listen", d.lang, d.log);
  const record = async (row: Omit<UsageRow, "at" | "role" | "id" | "usd" | "model">) => {
    try {
      await d.usage?.({ at: new Date(now()).toISOString(), id: "local", role: "listen", usd: 0, model, ...row });
    } catch (err) {
      d.log?.(`speech: usage row not written: ${(err as Error).message}`);
    }
  };
  const started = now();
  try {
    const a = await ask(model, audio, mime, file, d.timeoutMs ?? localTimeoutMs(hint.seconds), d);
    const ms = now() - started;
    d.health.ok("local");
    const seconds = a.duration ?? hint.seconds ?? null;
    await record({ ok: true, ...(seconds !== null ? { seconds } : {}), ms });
    d.log?.(`speech: listen ok, ${seconds ?? "?"} s, ${ms} ms, ${a.text.length} chars`);
    if (setOf("listen", d.lang) === "listen") files.fetch("listen", "en", d.log); // for the English sentences of an Indonesian owner
    const text = cleanTranscript(a.text, { speechMs: seconds === null ? null : seconds * 1000, keepEdges: d.keepEdges });
    return text ? { text, via: "local", seconds, ms, notice: null } : no(SAY.silence);
  } catch (err) {
    const e = err instanceof SpeechCallError ? err : new SpeechCallError("network", (err as Error).message);
    if (missing && (e.status === NOT_HERE_STATUS || e.cls === "timeout")) {
      d.log?.("speech: listen: the files of this computer are not here yet");
      return no(notHereYet("listen", files.state("listen", d.lang)), { filesComing: true });
    }
    const until = d.health.fail("local", e.cls, { retryAfterS: e.retryAfterS });
    await record({ ok: false, cls: e.cls, ...(until !== null ? { until: new Date(until).toISOString() } : {}), ms: now() - started });
    d.log?.(`speech: listen failed (${e.cls}): ${e.message}`);
    return no(whyOf(e.cls));
  }
}
