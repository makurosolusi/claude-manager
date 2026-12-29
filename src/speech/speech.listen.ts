import { accessPrint, savedBase } from "./speech.address.ts";
import { canDo, pickListenModel, SPEECH_PROVIDERS } from "./speech.catalog.ts";
import type { SpeechHealth } from "./speech.health.ts";
import { LISTEN_MS_PER_AUDIO_S, listenTimeoutMs, LOCAL_TIMEOUT_MS, readJsonCapped, SpeechCallError, speechCall } from "./speech.http.ts";
import { cleanTranscript } from "./speech.clean.ts";
import { localHere } from "./local/local.here.ts";
import { LISTEN_SETS } from "./local/local.pins.ts";
import { type LocalFiles, localFiles, notHereYet, setOf } from "./local/local.ready.ts";
import { localLang, localListener } from "./speech.local.ts";
import { listenFields } from "./speech.openai.ts";
import { priceUsd } from "./speech.pick.ts";
import { noteAccess } from "./speech.rank.ts";
import type { Heard, HeardFail, ModelPrice, SpeechFail, SpeechProviderId, UsageRow } from "./speech.types.ts";

// Listening: audio to text with automatic fallback down speech.listen. Audio stays in memory; logs and usage rows keep
// provider, seconds, ms and the character count, never the transcript or a key.

/** The Bot API download maximum. */
export const AUDIO_MAX_BYTES = 20 * 1024 * 1024;
export const AUDIO_MAX_SECONDS = 600;
/** How long an OpenRouter listening-model pick is kept. */
const MODEL_CACHE_MS = 24 * 3_600_000;

export interface ListenDeps {
  /** speech.listen, in order (speechSettings(c).listen). */
  order: readonly SpeechProviderId[];
  /** The provider's saved key, null when none (the caller reads the vault). */
  key: (id: SpeechProviderId) => string | null;
  /** Spoken language code, e.g. pickLang(ownerLanguage, "") = "id". */
  lang: string;
  /** The audio is a part of a longer recording: short answers at its edges are kept (speech.clean.ts). */
  keepEdges?: boolean;
  health: SpeechHealth;
  /** API base per provider; absent = the address the owner saved (speech.address.ts). */
  base?: Partial<Record<SpeechProviderId, string>>;
  fetch?: typeof fetch;
  /** Per request; absent = listenTimeoutMs of the clip's length (a short spoken turn gives up sooner than a long voice note). */
  timeoutMs?: number;
  now?: () => number;
  log?: (line: string) => void;
  /** Records a usage row (appendUsage); a failure is logged, the transcript still returns. */
  usage?: (row: UsageRow) => void | Promise<void>;
  /** The notice of the first provider changed: a text to show, or null to withdraw the shown one. */
  onNotice?: (text: string | null) => void;
  /** The provider's model and price (speech.pick.ts `pickFor`); null skips the provider. Absent = the catalog's (OpenRouter: from its list). */
  model?: (id: SpeechProviderId, key: string) => Promise<ListenPick | null>;
  /** The files of this computer (tests: never the network). */
  files?: LocalFiles;
}
/** `lang`: the language this computer is told; the others get `ListenDeps.lang`. */
interface ListenPick { model: string; price: ModelPrice | null; lang?: string }

const FILE_NAMES: Readonly<Record<string, string>> = {
  "audio/webm": "voice.webm", "video/webm": "voice.webm",
  "audio/ogg": "voice.ogg", "audio/opus": "voice.ogg", "application/ogg": "voice.ogg",
  "audio/mp4": "voice.m4a", "audio/m4a": "voice.m4a", "audio/x-m4a": "voice.m4a", "audio/aac": "voice.m4a", "video/mp4": "voice.m4a",
  "audio/mpeg": "voice.mp3", "audio/mp3": "voice.mp3",
  "audio/wav": "voice.wav", "audio/x-wav": "voice.wav", "audio/wave": "voice.wav",
};
/** The upload file name for an audio type (parameters such as `;codecs=opus` ignored); null = not readable. */
export const audioFileName = (mime: string): string | null => FILE_NAMES[mime.split(";")[0]!.trim().toLowerCase()] ?? null;

/** True for an empty transcript or one Whisper makes up on silence (speech.clean.ts). */
export const isSilence = (text: string): boolean => !cleanTranscript(text);

/** Where a provider's key and address are, in every sentence that sends the owner there. */
export const SETTINGS_PLACE = "Settings › Voice, step 1";
export const SAY = {
  type: "This kind of audio can't be read; send ogg, webm, m4a, mp3 or wav.",
  big: `Audio up to ${AUDIO_MAX_BYTES / 1024 / 1024} MB and ${AUDIO_MAX_SECONDS / 60} minutes is read; send it in parts or type it.`,
  silence: "Didn't catch any words.",
  /** Every provider tried timed out (the conversation's CONV_SAY.slow says the same, T-877). */
  slow: "Couldn't hear you: speech service slow (timeout).",
  /** This computer has no model for the language and nobody else has a key. */
  lang: `This computer can't listen in that language; add an OpenAI or OpenRouter key in ${SETTINGS_PLACE}.`,
  /** The same while this computer is the only choice. */
  langHere: `This computer only hears ${new Intl.ListFormat("en-GB").format(Object.keys(LISTEN_SETS).map((l) => new Intl.DisplayNames(["en"], { type: "language" }).of(l)!))}. You can pick another service in ${SETTINGS_PLACE}.`,
  /** This computer is chosen and can't run here (speaking says it too). */
  cantHere: `This computer can't do voice here. You can pick another service in ${SETTINGS_PLACE}.`,
} as const;

const clock = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const nameOf = (id: SpeechProviderId) => SPEECH_PROVIDERS[id].name;
const ADD_KEY = `To use voice, add an OpenAI or OpenRouter key in ${SETTINGS_PLACE}.`;

/** The notice for the first provider's state; null when it is fine (or simply has no key while another one works). */
function noticeText(first: SpeechProviderId, status: string, until: number | null, via: SpeechProviderId | null): string | null {
  const meanwhile = via ? `Listening now uses ${nameOf(via)}: ` : "";
  if (status === "limit") return `${meanwhile}${nameOf(first)}'s ${SPEECH_PROVIDERS[first].free ? "free " : ""}limit is used up until ${clock(until!)}.`;
  if (status === "down") return `${meanwhile}${nameOf(first)} is not answering; it is tried again after ${clock(until!)}.`;
  if (status === "refused") return `${nameOf(first)} refused its key. Paste a new one in ${SETTINGS_PLACE}.${via ? ` Listening uses ${nameOf(via)} meanwhile.` : ""}`;
  return null;
}

const FAIL_WHY: Readonly<Record<SpeechFail, string>> = {
  rate: "Every listening provider is at its limit right now; try again later or type it.",
  billing: "Every listening provider is at its limit right now; try again later or type it.",
  auth: `The listening key was refused. Paste a new one in ${SETTINGS_PLACE}.`,
  input: "The audio could not be read; try again or type it.",
  server: "Listening is not answering right now; try again or type it.",
  network: "Listening is not answering right now; try again or type it.",
  timeout: SAY.slow,
};

interface Answer { text: string; duration: number | null; usageSeconds: number | null; cost: number | null }
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

const modelCache = new Map<string, { model: string; at: number }>();
/** OpenRouter's best listening model from its list (cached a day); the catalog's when the list can't be read. */
async function openrouterModel(base: string, key: string, d: ListenDeps, now: number): Promise<string> {
  const fallback = SPEECH_PROVIDERS.openrouter.listenModel!;
  const hit = modelCache.get(base);
  if (hit && now - hit.at < MODEL_CACHE_MS) return hit.model;
  try {
    const res = await speechCall(`${base}/audio/transcriptions/models`, { method: "GET" }, key, { fetch: d.fetch, timeoutMs: d.timeoutMs });
    const json = (await readJsonCapped(res)) as { data?: { id?: unknown }[] } | null;
    const ids = (Array.isArray(json?.data) ? json.data : []).map((m) => m?.id).filter((v): v is string => typeof v === "string");
    const model = pickListenModel(ids, fallback);
    modelCache.set(base, { model, at: now });
    return model;
  } catch (err) {
    d.log?.(`speech: openrouter model list not read, using ${fallback}: ${(err as Error).message}`);
    return fallback;
  }
}

const baseOf = (id: SpeechProviderId, d: ListenDeps) => (d.base?.[id] ?? savedBase(id)).replace(/\/+$/, "");

/** The model `id` listens with; null = skip it (no model known). */
async function modelOf(id: SpeechProviderId, key: string, d: ListenDeps, now: number): Promise<ListenPick | null> {
  if (d.model) return d.model(id, key);
  if (id === "local") {
    const m = localListener(d.lang);
    return m ? { model: m.id, price: m.price, lang: d.lang } : null;
  }
  if (id === "openrouter") return { model: await openrouterModel(baseOf(id, d), key, d, now), price: null };
  const model = SPEECH_PROVIDERS[id].listenModel;
  return model ? { model, price: null } : null;
}

/** What this computer answers while its files are not here. */
const NOT_HERE_STATUS = 503;
/** This computer also gets time to start its engine, and never less for a long clip; a clip of unknown length may be the longest. */
export const localTimeoutMs = (seconds = AUDIO_MAX_SECONDS): number => LOCAL_TIMEOUT_MS + Math.max(0, seconds) * LISTEN_MS_PER_AUDIO_S;

async function ask(id: SpeechProviderId, key: string, model: string, audio: Uint8Array, mime: string, file: string, d: ListenDeps): Promise<Answer> {
  const base = baseOf(id, d);
  const form = new FormData();
  form.append("file", new Blob([audio as Uint8Array<ArrayBuffer>], { type: mime }), file);
  form.append("model", model);
  for (const [name, value] of listenFields(id, model, d.lang)) form.append(name, value);
  form.append("temperature", "0");
  const res = await speechCall(`${base}/audio/transcriptions`, { method: "POST", body: form }, key, { fetch: d.fetch, timeoutMs: d.timeoutMs, now: d.now });
  const json = (await res.json().catch(() => null)) as { text?: unknown; duration?: unknown; usage?: { seconds?: unknown; cost?: unknown } } | null;
  if (!json || typeof json.text !== "string") throw new SpeechCallError("server", "answered without a transcript");
  return { text: json.text.trim(), duration: num(json.duration), usageSeconds: num(json.usage?.seconds), cost: num(json.usage?.cost) };
}

/** Audio to text, trying speech.listen in order with automatic fallback. Never throws for a provider problem. The
 *  transcript is cleaned (speech.clean.ts); the clip's length bounds its speech, so a lone "terima kasih" in a short clip is dropped. */
export async function transcribe(audio: Uint8Array, mime: string, hint: { seconds?: number }, deps: ListenDeps): Promise<Heard | HeardFail> {
  const base = Object.fromEntries(deps.order.map((id) => [id, baseOf(id, deps)])); // read once: the call and its health record mean the same address
  const d: ListenDeps = { ...deps, base, timeoutMs: deps.timeoutMs ?? listenTimeoutMs(hint.seconds) };
  const now = d.now ?? Date.now;
  const file = audioFileName(mime);
  if (!file) return { why: SAY.type, notice: null };
  if (audio.length === 0 || audio.length > AUDIO_MAX_BYTES || (hint.seconds ?? 0) > AUDIO_MAX_SECONDS) return { why: audio.length === 0 ? SAY.silence : SAY.big, notice: null };
  if (d.order.includes("local") && !localHere()) return { why: SAY.cantHere, notice: null }; // only where it is chosen is it in the list then
  const all = d.order.filter((id) => canDo(id, "listen") && base[id]); // no address (none saved, or unusable): nothing is sent, no key is read
  const keys = new Map(all.map((id) => [id, d.key(id)]));
  // Without a model for the language this computer is not in this call at all, so the next one is first and covers for nobody.
  const own = keys.get("local") ? await modelOf("local", keys.get("local")!, d, now()) : null;
  const mute = !!keys.get("local") && !own;
  const able = mute ? all.filter((id) => id !== "local") : all;
  const print = (id: SpeechProviderId) => (keys.get(id) ? accessPrint(id, keys.get(id)!, baseOf(id, d)) : null);
  // While its files are not here somebody else does the work, as if this computer were not there; it is asked only when they all failed.
  const files = d.files ?? localFiles;
  const ownLang = own ? localLang(own.model, own.lang ?? d.lang) : "";
  const missing = own !== null && !files.here("listen", ownLang);
  const ready = d.health.plan(able, print);
  const others = ready.filter((id) => id !== "local");
  const spared = missing && ready.includes("local") && others.length > 0;
  if (missing && ready[0] === "local") files.fetch("listen", ownLang, d.log);
  const order = spared ? able.filter((id) => id !== "local") : able;
  const withKey = order.find((id) => keys.get(id));
  // With no service that can be called, this computer is the first one: nobody before it is missing a key.
  const first = order.some((id) => id !== "local" && keys.get(id)) ? order[0] : (withKey ?? order[0]);
  if (!first || !withKey) {
    if (mute) return { why: deps.order.every((id) => id === "local") ? SAY.langHere : SAY.lang, notice: null };
    return { why: ADD_KEY, notice: d.health.firstChanged("listen", "no-key") ? ADD_KEY : null };
  }
  for (const id of all) noteAccess(id, keys.get(id), baseOf(id, d));
  const record = async (row: Omit<UsageRow, "at" | "role" | "print">) => {
    try {
      await d.usage?.({ at: new Date(now()).toISOString(), role: "listen", ...row, print: print(row.id) ?? "" });
    } catch (err) {
      d.log?.(`speech: usage row not written: ${(err as Error).message}`);
    }
  };
  const notice = (via: SpeechProviderId | null): string | null => {
    const v = d.health.view(first, print(first));
    const text = noticeText(first, v.status, v.until, via);
    if (!d.health.firstChanged("listen", text === null ? "ready" : `${v.status}:${via ?? ""}`)) return null;
    d.onNotice?.(text);
    return text;
  };

  let tries = Infinity; // an input failure allows one more provider, not the whole list
  let last: SpeechFail = "auth"; // an empty plan means every provider with a key refused it
  for (const id of spared ? [...others, "local" as const] : ready) {
    if (tries-- <= 0) break;
    const started = now();
    let model: string | undefined;
    try {
      const pick = await modelOf(id, keys.get(id)!, d, started);
      if (!pick) {
        d.log?.(`speech: listen ${id} has no model; skipped`);
        continue;
      }
      model = pick.model;
      const a = await ask(id, keys.get(id)!, pick.model, audio, mime, file, id === "local" ? { ...d, lang: ownLang, timeoutMs: deps.timeoutMs ?? localTimeoutMs(hint.seconds) } : d);
      const ms = now() - started;
      d.health.ok(id);
      const seconds = a.duration ?? a.usageSeconds ?? hint.seconds ?? null;
      const usd = id === "local" ? 0 : a.cost ?? priceUsd(pick.price, { seconds });
      await record({ id, ok: true, ...(seconds !== null ? { seconds } : {}), usd, ...(id !== first ? { fallback: true } : {}), ms, model: pick.model });
      d.log?.(`speech: listen ${id} ok, ${seconds ?? "?"} s, ${ms} ms, ${a.text.length} chars`);
      if (id === "local" && setOf("listen", ownLang) === "listen") files.fetch("listen", "en", d.log); // for the English sentences of an Indonesian owner
      const shown = notice(id);
      const text = cleanTranscript(a.text, { speechMs: seconds === null ? null : seconds * 1000, keepEdges: d.keepEdges });
      if (!text) return { why: SAY.silence, notice: shown };
      return { text, via: id, seconds, ms, notice: shown };
    } catch (err) {
      const e = err instanceof SpeechCallError ? err : new SpeechCallError("network", (err as Error).message);
      if (id === "local" && missing && (e.status === NOT_HERE_STATUS || e.cls === "timeout")) {
        d.log?.("speech: listen local: its files are not here yet");
        return { why: notHereYet("listen", files.state("listen", ownLang)), notice: null, filesComing: true };
      }
      last = e.cls;
      const until = d.health.fail(id, e.cls, { retryAfterS: e.retryAfterS, keyPrint: print(id) ?? "" });
      await record({ id, ok: false, cls: e.cls, usd: id === "local" ? 0 : null, ...(until !== null ? { until: new Date(until).toISOString() } : {}), ...(id !== first ? { fallback: true } : {}), ms: now() - started, ...(model ? { model } : {}) });
      d.log?.(`speech: listen ${id} failed (${e.cls}): ${e.message}${until !== null ? `; paused until ${new Date(until).toISOString()}` : ""}`);
      if (e.cls === "input") tries = Math.min(tries, 1);
    }
  }
  return { why: FAIL_WHY[last], notice: notice(null) };
}
