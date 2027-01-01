import type { Config } from "../config/config.store.ts";
import { localHere } from "../speech/local/local.here.ts";
import { localFiles } from "../speech/local/local.ready.ts";
import { VOICE_TAKE } from "../speech/local/local.tts.ts";
import { ownLang, speakLang } from "../speech/speech.config.ts";
import { SpeechHealth } from "../speech/speech.health.ts";
import { audioFileName, SAY, transcribe } from "../speech/speech.listen.ts";
import { LOCAL_MODELS, localListener, localSpeaker, localVoice } from "../speech/speech.local.ts";
import { previewGet, previewKey, previewPut } from "../speech/speech.preview.ts";
import { cantSpeak, FilesComing, localTts, orFilesComing } from "../speech/speech.speak.ts";
import type { ModelsAnswer, SpeechPickRef, SpeechRole, TryHeard, UsageRow } from "../speech/speech.types.ts";
import { sampleText } from "../speech/speech.voices.known.ts";
import { voiceSettings } from "../voice/voice.config.ts";
import { audioType, synthesize, TtsError } from "../voice/voice.tts.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { AGENT_REFUSED, isObject, isRole, SPEECH_DEFAULT_DEPS, type SpeechApiDeps } from "./speech.api.ts";
import { ownerPlace } from "./telegram.api.guard.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// Settings › Voice: this computer's models and Try it. Owner only, from this computer or the owner's own ssh tunnel; an agent
// gets 409 and another machine 403 before any body is read. Nothing is sent anywhere and nothing costs money. A try is one per
// role at a time, TRY_GAP_MS apart, its row marked `try` (never counted in health). An `id` or `model` that an older tab still
// sends is not read: the model follows the language.
//   GET  /api/speech/models?role=listen|speak  -> ModelsAnswer
//   POST /api/speech/try/listen  raw audio/* (≤ TRY_AUDIO_MAX_BYTES, optional x-audio-seconds ≤ TRY_MAX_SECONDS)
//        -> TryHeard | 422 { error, code } | 415 before the body is read | 429 "One try at a time."
//   POST /api/speech/try/speak  { voice, text ≤ TRY_TEXT_MAX } -> audio, content-type from its bytes, x-speech-ms and
//        x-speech-usd | 400 | 422 { error, code }
//   POST /api/speech/preview  { voice } -> a voice sample in the spoken language (fixed sentence), cached on disk:
//        x-speech-cached 1|0, x-speech-ms, x-speech-usd. A hit starts no engine, writes no usage row, takes no lock;
//        a miss is one try/speak (same lock and gap, row marked try) | 400 | 422 { error, code } | 429 "One try at a time."

const MODELS_PATH = "/api/speech/models";
const TRY_LISTEN_PATH = "/api/speech/try/listen";
const TRY_SPEAK_PATH = "/api/speech/try/speak";
const PREVIEW_PATH = "/api/speech/preview";
export const TRY_AUDIO_MAX_BYTES = 2 * 1024 * 1024;
export const TRY_MAX_SECONDS = 60;
export const TRY_TEXT_MAX = 300;
/** Least time between two tries of one role. */
export const TRY_GAP_MS = 1_000;
const VOICE_RE = /^[\w.:/@+-]{1,128}$/;
const BAD_VOICE = "voice: a speaking voice id, up to 128 letters, digits or . _ : / @ + -";
const UNPROCESSABLE = 422;
const UNSUPPORTED = 415;
const FORBIDDEN = 403;
const BUSY = "One try at a time.";
const localOnly = () => Response.json({ error: "Voice can only be changed on the computer running claude-manager.", code: "local-only" }, { status: FORBIDDEN });

/** Why a try gave nothing: the HeardCode words. */
export type TryCode = "too-long" | "silence" | "type" | "failed";
const tryFail = (error: string, code: TryCode) => Response.json({ error, code }, { status: UNPROCESSABLE });

export interface SpeechModelsDeps extends SpeechApiDeps {
  now: () => number;
}

type Route = "POST try/listen" | "POST try/speak" | "POST preview";
const ROUTES: Readonly<Record<string, Route>> = { [TRY_LISTEN_PATH]: "POST try/listen", [TRY_SPEAK_PATH]: "POST try/speak", [PREVIEW_PATH]: "POST preview" };
const routeOf = (method: string, path: string): Route | undefined => (method === "POST" ? ROUTES[trim(path)] : undefined);

/** The model this computer listens or speaks with, and the voice; null when it can't. */
function using(c: Config, role: SpeechRole): SpeechPickRef | null {
  const m = !localHere() ? undefined : role === "listen" ? localListener(ownLang(c)) : localSpeaker(speakLang(c));
  return m ? { id: "local", model: m.id, ...(role === "speak" ? { voice: localVoice(voiceSettings(c).voice) } : {}) } : null;
}

/** The module, with the config, ledger, engine and clock injectable for tests. */
export function makeSpeechModelsModule(over: Partial<SpeechModelsDeps> = {}): ApiModule {
  const d: SpeechModelsDeps = { ...SPEECH_DEFAULT_DEPS, now: Date.now, ...over };

  async function models(role: SpeechRole): Promise<ModelsAnswer> {
    const c = await d.config();
    const pick = using(c, role);
    return {
      role, lang: role === "listen" ? ownLang(c) : speakLang(c), models: localHere() ? LOCAL_MODELS.filter((m) => m.role === role) : [],
      providers: localHere() ? [{ id: "local", state: "ok", fetchedAt: null }] : [], recommended: pick, using: pick, then: [],
    };
  }

  async function tryListen(audio: Uint8Array, mime: string, seconds: number | undefined): Promise<Response> {
    if (seconds !== undefined && seconds > TRY_MAX_SECONDS) return tryFail(`Try with a clip up to ${TRY_MAX_SECONDS} seconds.`, "too-long");
    let model = "";
    const r = await transcribe(audio, mime, seconds === undefined ? {} : { seconds }, {
      lang: ownLang(await d.config()), health: new SpeechHealth(d.now), fetch: d.fetch, now: d.now, files: d.files,
      usage: (u) => {
        model = u.model ?? "";
        return d.usage({ ...u, try: true });
      },
    });
    if ("text" in r) return Response.json({ text: r.text, id: "local", model, ms: r.ms, seconds: r.seconds, usd: 0 } satisfies TryHeard);
    return tryFail(r.why, r.why === SAY.silence ? "silence" : r.why === SAY.big ? "too-long" : r.why === SAY.type ? "type" : "failed");
  }

  const audioAnswer = (audio: Uint8Array<ArrayBuffer>, ms: number, more: Record<string, string> = {}) =>
    new Response(audio, { headers: { "Content-Type": audioType(audio), "Cache-Control": "no-store", ...more, "x-speech-ms": String(ms), "x-speech-usd": "0" } });

  async function trySpeak(body: Record<string, unknown>): Promise<Response> {
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text || text.length > TRY_TEXT_MAX) return fail(STATUS.badRequest, `text: 1 to ${TRY_TEXT_MAX} characters`);
    if (typeof body.voice !== "string" || !VOICE_RE.test(body.voice)) return fail(STATUS.badRequest, BAD_VOICE);
    const r = await speakTry(await d.config(), body.voice, text);
    return r instanceof Response ? r : audioAnswer(r.audio, r.ms);
  }

  /** One sentence by this computer with a usage row marked try, or the 422 answer why not. */
  async function speakTry(c: Config, voice: string, text: string): Promise<{ audio: Uint8Array<ArrayBuffer>; ms: number } | Response> {
    const lang = speakLang(c);
    const m = localHere() ? localSpeaker(lang) : undefined;
    if (!m) return tryFail(cantSpeak(lang), "failed");
    const files = d.files ?? localFiles;
    const started = d.now();
    const row = (ok: Partial<UsageRow>) => d.usage({ at: new Date(d.now()).toISOString(), id: "local", role: "speak", chars: text.length, usd: 0, ms: d.now() - started, model: m.id, try: true, ok: true, ...ok });
    if (!files.here("speak", lang)) files.fetch("speak", lang);
    try {
      const audio = await synthesize(localTts(m, { voice, lang }), text, { fetch: d.fetch });
      const ms = d.now() - started;
      await row({});
      return { audio, ms };
    } catch (err) {
      if (!(err instanceof TtsError)) throw err;
      const coming = orFilesComing(err, files, lang);
      if (coming instanceof FilesComing) return tryFail(coming.message, "failed");
      await row({ ok: false, cls: err.code === "format" ? "server" : err.code });
      return tryFail(`This computer could not speak it: ${err.message}`, "failed");
    }
  }

  /** A voice sample: the cached one without a lock, else one try (same lock and gap as try/speak) that is then stored. */
  async function previewSpeak(body: Record<string, unknown>): Promise<Response> {
    if (typeof body.voice !== "string" || !VOICE_RE.test(body.voice)) return fail(STATUS.badRequest, BAD_VOICE);
    const started = d.now();
    const c = await d.config();
    const voice = localVoice(body.voice);
    const lang = speakLang(c);
    const text = sampleText(lang);
    const key = previewKey("local", `${localSpeaker(lang)?.id ?? ""}@${VOICE_TAKE}`, voice, text);
    const hit = await previewGet(key);
    if (hit) return audioAnswer(hit.bytes, d.now() - started, { "x-speech-cached": "1" });
    const release = take("speak");
    if (!release) return fail(STATUS.tooMany, BUSY);
    try {
      const r = await speakTry(c, voice, text);
      if (r instanceof Response) return r;
      await previewPut(key, r.audio, audioType(r.audio) === "audio/wav" ? "wav" : "mp3").catch((err) => console.warn(`speech preview: not cached: ${err instanceof Error ? err.message : String(err)}`));
      return audioAnswer(r.audio, r.ms, { "x-speech-cached": "0" });
    } finally {
      release(true);
    }
  }

  // One try per role at a time, TRY_GAP_MS apart; a try that never ran (refused before its body) gives its turn back.
  const busy: Record<SpeechRole, boolean> = { listen: false, speak: false };
  const lastAt: Record<SpeechRole, number> = { listen: -Infinity, speak: -Infinity };
  function take(role: SpeechRole): ((ran: boolean) => void) | null {
    const now = d.now();
    if (busy[role] || now - lastAt[role] < TRY_GAP_MS) return null;
    const before = lastAt[role];
    busy[role] = true;
    lastAt[role] = now;
    return (ran) => {
      busy[role] = false;
      if (!ran) lastAt[role] = before;
    };
  }

  return {
    matches: (p) => trim(p) === MODELS_PATH || ROUTES[trim(p)] !== undefined,
    isWrite: (method, p) => routeOf(method, p) !== undefined,
    async read(_db, url, req, session, port) {
      if (trim(url.pathname) !== MODELS_PATH) return fail(STATUS.notFound, `unknown endpoint ${trim(url.pathname)}`);
      const denied = checkRead(req, session);
      if (denied) return denied;
      if (callerOfRequest(req!)?.agent) return fail(STATUS.conflict, AGENT_REFUSED);
      if (port === undefined || !ownerPlace(req!, port)) return localOnly();
      const role = url.searchParams.get("role");
      if (!isRole(role)) return fail(STATUS.badRequest, "role: expected listen or speak");
      try {
        return Response.json(await models(role), { headers: { "Cache-Control": "no-store" } });
      } catch (err) {
        return errorResponse(err, `GET ${MODELS_PATH}`);
      }
    },
    async write(req, _db, pathname, session, port) {
      const route = routeOf(req.method, pathname);
      // Who and where come first: an agent or another machine never gets its body read.
      if (callerOfRequest(req)?.agent) return fail(STATUS.conflict, AGENT_REFUSED);
      if (!ownerPlace(req, port)) return localOnly();
      const listen = route === "POST try/listen";
      const mime = listen ? (req.headers.get("content-type") ?? "").trim() : "";
      if (listen && !audioFileName(mime)) return Response.json({ error: SAY.type, code: "type" satisfies TryCode }, { status: UNSUPPORTED });
      const role: SpeechRole | null = listen ? "listen" : route === "POST try/speak" ? "speak" : null;
      const release = role ? take(role) : null;
      if (role && !release) return fail(STATUS.tooMany, BUSY);
      let ran = false;
      try {
        const checked = await checkWrite(req, { ...session, port, isWriteRoute: route !== undefined, ...(listen ? { raw: true, maxBytes: TRY_AUDIO_MAX_BYTES } : {}) });
        if (!checked.ok) return checked.res;
        ran = true;
        if (listen) {
          const raw = Number(req.headers.get("x-audio-seconds"));
          return await tryListen(checked.body as Uint8Array, mime, Number.isFinite(raw) && raw > 0 ? raw : undefined);
        }
        const body = checked.body ?? {};
        if (!isObject(body)) return fail(STATUS.badRequest, "body must be a JSON object");
        return route === "POST try/speak" ? await trySpeak(body) : await previewSpeak(body);
      } catch (err) {
        return errorResponse(err, `${req.method} ${trim(pathname)}`);
      } finally {
        release?.(ran);
      }
    },
  };
}

export const speechModelsModule: ApiModule = makeSpeechModelsModule();
