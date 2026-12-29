import type { Database } from "bun:sqlite";
import { managersSettings } from "../config/config.managers.ts";
import type { Config } from "../config/config.store.ts";
import { localFiles } from "../speech/local/local.ready.ts";
import { canDo, isProviderId, providerBase, providerIds, SPEECH_PROVIDERS } from "../speech/speech.catalog.ts";
import { AUTO, ownLang, speakLang, speechSettings } from "../speech/speech.config.ts";
import { SpeechHealth } from "../speech/speech.health.ts";
import { audioFileName, SAY, SETTINGS_PLACE, transcribe } from "../speech/speech.listen.ts";
import { localVoice } from "../speech/speech.local.ts";
import { listModels, type ProviderModels, providerModels } from "../speech/speech.models.fetch.ts";
import { speakConfig } from "../speech/speech.openai.ts";
import { choiceOf, customVoice, pickFor, priceUsd, recommend } from "../speech/speech.pick.ts";
import { previewGet, previewKey, previewPut } from "../speech/speech.preview.ts";
import { usesOf } from "../speech/speech.probe.ts";
import { FilesComing, orFilesComing } from "../speech/speech.speak.ts";
import { pickWhy } from "../speech/speech.why.ts";
import { sampleText } from "../speech/speech.voices.known.ts";
import type { ModelsAnswer, ProviderModelsAnswer, SpeechModel, SpeechPickRef, SpeechProviderId, SpeechRole, TryHeard, UsageRow, UseFilter } from "../speech/speech.types.ts";
import { listenLang } from "../telegram/telegram.lang.ts";
import { audioType, synthesize, TtsError } from "../voice/voice.tts.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { isObject, isRole, printFor, SPEECH_DEFAULT_DEPS, type SpeechApiDeps, speechKeys, speechViewResponse } from "./speech.api.ts";
import { ownerPlace } from "./telegram.api.guard.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// Settings › Voice › Listening and Speaking: live models with prices, the owner's choice, and Try it. Owner only, from this
// computer or the owner's own ssh tunnel; an agent gets 409 and another machine 403 before any body is read. Keys are never
// in an answer or a log. Tries cost real money: one per role at a time, TRY_GAP_MS apart, rows marked `try` (counted in the
// month's spend, never in health or ranking).
//   GET  /api/speech/models?role=listen|speak[&refresh=1]  -> ModelsAnswer   (every provider)
//   GET  /api/speech/models?provider=<id>&use=listen|speak|live|realtime|other|unknown[&refresh=1]  -> ProviderModelsAnswer
//        exactly that provider's models; `primary` is the owner's chosen provider for the role (SpeechChoice.primary)
//   PUT  /api/speech/choice  { role, primary?: id|null, id?, model?, voice? } -> SpeechView
//        primary "local" also fetches its files for `role`; model and voice apply to `id` (default: primary); "auto" lets the list decide. Custom speaking writes voice.model/voice.voice;
//        this computer ("local") writes only voice.voice, as its model follows the language.
//   PUT  /api/speech/custom  { open } -> SpeechView               (speech.customOpen; the address stays PUT /api/voice/settings)
//   POST /api/speech/try/listen?id=&model=  raw audio/* (≤ TRY_AUDIO_MAX_BYTES, optional x-audio-seconds ≤ TRY_MAX_SECONDS)
//        -> TryHeard | 422 { error, code } | 415 before the body is read | 429 "One try at a time."
//   POST /api/speech/try/speak  { id, model, voice, text ≤ TRY_TEXT_MAX } -> audio, content-type from its bytes,
//        x-speech-ms and x-speech-usd (absent when the price is unknown) | 400 | 422 { error, code }
//   POST /api/speech/preview  { id, model, voice } -> a voice sample in the voice's language (fixed sentence), cached on disk:
//        x-speech-cached 1|0, x-speech-ms, x-speech-usd (0 on a hit). A hit makes no provider call, no usage row, takes no lock;
//        a miss is one try/speak (same lock and gap, row marked try) | 400 | 422 { error, code } | 429 "One try at a time."

const MODELS_PATH = "/api/speech/models";
const CHOICE_PATH = "/api/speech/choice";
const CUSTOM_PATH = "/api/speech/custom";
const TRY_LISTEN_PATH = "/api/speech/try/listen";
const TRY_SPEAK_PATH = "/api/speech/try/speak";
const PREVIEW_PATH = "/api/speech/preview";
export const TRY_AUDIO_MAX_BYTES = 2 * 1024 * 1024;
export const TRY_MAX_SECONDS = 60;
export const TRY_TEXT_MAX = 300;
/** Least time between two tries of one role. */
export const TRY_GAP_MS = 1_000;
const MODEL_RE = /^[\w.:/-]{1,128}$/;
const VOICE_RE = /^[\w.:/@+-]{1,128}$/;
const UNPROCESSABLE = 422;
const UNSUPPORTED = 415;
const FORBIDDEN = 403;
const BUSY = "One try at a time.";
const AGENT_REFUSED = "Only the owner can do this: speech providers carry the owner's keys and voice. Ask them.";
const localOnly = () => Response.json({ error: "Speech settings can only be changed on the computer running claude-manager.", code: "local-only" }, { status: FORBIDDEN });

/** Why a try gave nothing: the HeardCode words, plus a refused key, no key, or no usable address. */
export type TryCode = "no-key" | "refused" | "rate" | "too-long" | "silence" | "type" | "no-address" | "failed";
const tryFail = (error: string, code: TryCode) => Response.json({ error, code }, { status: UNPROCESSABLE });
const nameOf = (id: SpeechProviderId) => SPEECH_PROVIDERS[id].name;
const refused = (id: SpeechProviderId) => `${nameOf(id)} refused the key. Replace it in ${SETTINGS_PLACE}.`;

export interface SpeechModelsDeps extends SpeechApiDeps {
  now: () => number;
}

type Route = "PUT choice" | "PUT custom" | "POST try/listen" | "POST try/speak" | "POST preview";
function routeOf(method: string, path: string): Route | undefined {
  const p = trim(path);
  if (p === CHOICE_PATH && method === "PUT") return "PUT choice";
  if (p === CUSTOM_PATH && method === "PUT") return "PUT custom";
  if (p === TRY_LISTEN_PATH && method === "POST") return "POST try/listen";
  if (p === TRY_SPEAK_PATH && method === "POST") return "POST try/speak";
  if (p === PREVIEW_PATH && method === "POST") return "POST preview";
  return undefined;
}

const USES: readonly UseFilter[] = ["listen", "speak", "live", "realtime", "other", "unknown"];
const isUse = (v: unknown): v is UseFilter => (USES as readonly unknown[]).includes(v);

/** The language a role is judged in: what the owner speaks for listening, the spoken language for speaking. */
const langOf = (c: Config, role: SpeechRole) => (role === "listen" ? listenLang(managersSettings(c).settings.ownerLanguage) || (canDo("local", role) ? ownLang(c) : speakLang(c)) : speakLang(c));
/** The voice a try is spoken with: on Custom and this computer one the model has, as in every other call. */
const voiceAt = (c: Config, id: SpeechProviderId, model: string, voice: string, m: SpeechModel | undefined): string =>
  (id === "local" ? localVoice(voice) : id === "server" ? customVoice(model, voice, langOf(c, "speak"), m ? [m] : null) : voice);
/** A list good enough to pick from; null (unreadable or empty) sends `pickFor` to the catalog. */
const usable = (g: ProviderModels) => (g.list.state === "failed" || g.list.state === "no-address" || !g.models.length ? null : g.models);

/** The module, with the vault, config, ledger, provider addresses and clock injectable for tests. */
export function makeSpeechModelsModule(over: Partial<SpeechModelsDeps> = {}): ApiModule {
  const d: SpeechModelsDeps = { ...SPEECH_DEFAULT_DEPS, now: Date.now, ...over };
  const listOf = (c: Config, id: SpeechProviderId, role: SpeechRole, keys: Map<SpeechProviderId, string | null>, refresh = false) =>
    providerModels(id, role, { config: c, key: (x) => keys.get(x) ?? null, base: d.base, fetch: d.fetch }, { refresh });

  async function models(role: SpeechRole, refresh: boolean): Promise<ModelsAnswer> {
    const c = await d.config();
    const ids = providerIds().filter((id) => canDo(id, role));
    const keys = await speechKeys(d, ids, c);
    const got = await Promise.all(ids.map((id) => listOf(c, id, role, keys, refresh)));
    const lang = langOf(c, role);
    const ready = ids.filter((id) => keys.get(id) && d.health.view(id, printFor(d, id, c, keys.get(id))).status !== "refused");
    let using: SpeechPickRef | null = null;
    const then: SpeechProviderId[] = [];
    for (const id of speechSettings(c)[role].filter((x) => ready.includes(x))) {
      const p = pickFor(c, id, role, lang, usable(got[ids.indexOf(id)]!));
      if (!p) continue;
      if (using) then.push(id);
      else using = { id, model: p.model, ...(p.voice ? { voice: p.voice } : {}) };
    }
    const all = got.flatMap((g) => g.models);
    const recommended = recommend(all, role, lang, ready);
    // The reasons for the voice the hero shows: the one in use, else (nothing can speak as chosen) the recommended one.
    const why = role === "speak" ? pickWhy(all, using ?? recommended, lang, ready) : [];
    return { role, lang, models: all, providers: got.map((g) => g.list), recommended, using, then, ...(why.length ? { why } : {}) };
  }

  /** Provider `id`'s models of `use` and nothing else, whichever provider is chosen or cheapest. */
  async function modelsFor(id: SpeechProviderId, use: UseFilter, refresh: boolean): Promise<ProviderModelsAnswer> {
    const c = await d.config();
    const keys = await speechKeys(d, [id], c);
    if (isRole(use)) {
      const got = await listOf(c, id, use, keys, refresh);
      const lang = langOf(c, use);
      const p = keys.get(id) ? pickFor(c, id, use, lang, usable(got)) : null;
      return { provider: id, use, lang, models: got.models, list: got.list, pick: p && { id, model: p.model, ...(p.voice ? { voice: p.voice } : {}) }, primary: choiceOf(c, use).primary };
    }
    const all = await listModels(id, "all", { config: c, key: (x) => keys.get(x) ?? null, base: d.base, fetch: d.fetch }, { refresh });
    return { provider: id, use, lang: speakLang(c), models: all.models.filter((m) => usesOf(m).includes(use)), list: all.list, pick: null, primary: null };
  }

  /** The listed model `model` of provider `id`, undefined when the list has none by that id or can't be read. */
  async function listed(c: Config, id: SpeechProviderId, role: SpeechRole, model: string): Promise<{ m: SpeechModel | undefined; checkable: boolean }> {
    const g = await listOf(c, id, role, await speechKeys(d, [id], c));
    const mine = g.models.filter((m) => m.provider === id && m.role === role);
    return { m: mine.find((m) => m.id === model), checkable: g.list.state === "ok" && mine.length > 0 };
  }

  async function putChoice(db: Database, body: Record<string, unknown>): Promise<Response> {
    const { role, primary, model, voice } = body;
    if (!isRole(role)) return fail(STATUS.badRequest, "role: expected listen or speak");
    const able = (v: unknown): v is SpeechProviderId => isProviderId(v) && canDo(v, role);
    if (primary !== undefined && primary !== null && !able(primary)) return fail(STATUS.badRequest, `primary: send null (Automatic) or one of ${providerIds().join(", ")}`);
    const id = body.id === undefined ? primary : body.id;
    if (body.id !== undefined && !able(body.id)) return fail(STATUS.badRequest, `id: send one of ${providerIds().join(", ")}`);
    if ((model !== undefined || voice !== undefined) && !able(id)) return fail(STATUS.badRequest, "id: say whose model or voice this is");
    if (model !== undefined && (typeof model !== "string" || (model !== AUTO && !MODEL_RE.test(model)))) return fail(STATUS.badRequest, "model: up to 128 letters, digits or . _ : / -");
    if (voice !== undefined && (role !== "speak" || typeof voice !== "string" || (voice !== AUTO && !VOICE_RE.test(voice)))) return fail(STATUS.badRequest, "voice: a speaking voice id, up to 128 letters, digits or . _ : / @ + -");
    const who = id as SpeechProviderId;
    if (typeof model === "string" && model !== AUTO) {
      const { m, checkable } = await listed(await d.config(), who, role, model);
      if (checkable && !m) return fail(STATUS.badRequest, `${nameOf(who)} has no ${role === "listen" ? "listening" : "speaking"} model ${model}`);
      if (m && typeof voice === "string" && voice !== AUTO && m.voices.length && !m.voices.some((v) => v.id === voice)) return fail(STATUS.badRequest, `${m.name} has no voice ${voice}`);
    }
    if (who === "server" && role === "speak" && voice === AUTO) return fail(STATUS.badRequest, "voice: Custom needs a voice name");
    const here = who === "local"; // its model follows the language, its voice is the one of voice.voice
    if (here && typeof voice === "string" && voice !== AUTO && localVoice(voice) !== voice) return fail(STATUS.badRequest, `${nameOf(who)} has no voice ${voice}`);
    if (primary !== undefined) await d.write(`speech.primary.${role}`, primary, db);
    if (primary === "local") (d.files ?? localFiles).fetch(role, ownLang(await d.config()), undefined, true);
    if (here) {
      if (typeof voice === "string") await d.write("voice.voice", voice === AUTO ? null : voice, db);
      return speechViewResponse(d);
    }
    const custom = who === "server" && role === "speak";
    if (typeof model === "string") await d.write(custom ? "voice.model" : `speech.models.${role}.${who}`, model, db);
    if (typeof voice === "string") await d.write(custom ? "voice.voice" : `speech.voices.${who}`, voice, db);
    return speechViewResponse(d);
  }

  async function putCustom(db: Database, body: Record<string, unknown>): Promise<Response> {
    if (typeof body.open !== "boolean") return fail(STATUS.badRequest, "open: expected true or false");
    await d.write("speech.customOpen", body.open, db);
    return speechViewResponse(d);
  }

  /** The provider, model and key a try runs with, or the answer why not. */
  async function tryTarget(rawId: unknown, model: unknown, role: SpeechRole): Promise<Response | { c: Config; id: SpeechProviderId; model: string; key: string; base: string }> {
    if (!isProviderId(rawId) || !canDo(rawId, role)) return fail(STATUS.badRequest, `id: send one of ${providerIds().join(", ")}`);
    if (typeof model !== "string" || !MODEL_RE.test(model)) return fail(STATUS.badRequest, "model: up to 128 letters, digits or . _ : / -");
    const c = await d.config();
    const key = (await speechKeys(d, [rawId], c)).get(rawId);
    if (!key) return tryFail(`${nameOf(rawId)} has no key yet. Add one in ${SETTINGS_PLACE}.`, "no-key");
    const base = (d.base?.[rawId] ?? providerBase(rawId, c)).replace(/\/+$/, "");
    if (!base) return tryFail(`${nameOf(rawId)} has no usable address. Fix it in ${SETTINGS_PLACE}.`, "no-address");
    return { c, id: rawId, model, key, base };
  }

  async function tryListen(url: URL, audio: Uint8Array, mime: string, seconds: number | undefined): Promise<Response> {
    if (seconds !== undefined && seconds > TRY_MAX_SECONDS) return tryFail(`Try with a clip up to ${TRY_MAX_SECONDS} seconds.`, "too-long");
    const t = await tryTarget(url.searchParams.get("id"), url.searchParams.get("model"), "listen");
    if (t instanceof Response) return t;
    const { m } = await listed(t.c, t.id, "listen", t.model);
    let row: UsageRow | null = null;
    const r = await transcribe(audio, mime, seconds === undefined ? {} : { seconds }, {
      order: [t.id], key: () => t.key, lang: listenLang(managersSettings(t.c).settings.ownerLanguage), // as listening itself: any other language is left to the provider
      health: new SpeechHealth(d.now), base: { [t.id]: t.base }, fetch: d.fetch, now: d.now, files: d.files,
      model: async () => ({ model: t.model, price: m?.price ?? null, lang: ownLang(t.c) }),
      usage: async (u) => {
        row = { ...u, try: true };
        await d.usage(row);
      },
    });
    const done = row as UsageRow | null;
    if ("text" in r) return Response.json({ text: r.text, id: t.id, model: t.model, ms: r.ms, seconds: r.seconds, usd: done?.usd ?? null } satisfies TryHeard);
    const code: TryCode = r.why === SAY.silence ? "silence" : r.why === SAY.big ? "too-long" : r.why === SAY.type ? "type"
      : done?.cls === "auth" ? "refused" : done?.cls === "rate" || done?.cls === "billing" ? "rate" : "failed";
    return tryFail(code === "refused" ? refused(t.id) : r.why, code);
  }

  async function trySpeak(body: Record<string, unknown>): Promise<Response> {
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text || text.length > TRY_TEXT_MAX) return fail(STATUS.badRequest, `text: 1 to ${TRY_TEXT_MAX} characters`);
    if (typeof body.voice !== "string" || !VOICE_RE.test(body.voice)) return fail(STATUS.badRequest, "voice: a speaking voice id, up to 128 letters, digits or . _ : / @ + -");
    const t = await tryTarget(body.id, body.model, "speak");
    if (t instanceof Response) return t;
    const { m } = await listed(t.c, t.id, "speak", t.model);
    if (m?.maxChars !== undefined && text.length > m.maxChars) return fail(STATUS.badRequest, `${m.name} speaks at most ${m.maxChars} characters at a time.`);
    const r = await speakTry(t, m, voiceAt(t.c, t.id, t.model, body.voice, m), text);
    if ("res" in r) return r.res;
    return new Response(r.audio, { headers: { "Content-Type": audioType(r.audio), "Cache-Control": "no-store", "x-speech-ms": String(r.ms), ...(r.usd === null ? {} : { "x-speech-usd": String(r.usd) }) } });
  }

  /** One paid speaking call with a usage row marked try: the audio, its price and time, or the 422 answer why not. */
  async function speakTry(t: { c: Config; id: SpeechProviderId; model: string; key: string; base: string }, m: SpeechModel | undefined, voice: string, text: string): Promise<{ audio: Uint8Array<ArrayBuffer>; usd: number | null; ms: number } | { res: Response }> {
    const started = d.now();
    const row = (ok: Partial<UsageRow>) => d.usage({ at: new Date(d.now()).toISOString(), id: t.id, role: "speak", chars: text.length, usd: t.id === "local" ? 0 : null, ms: d.now() - started, model: t.model, try: true, ok: true, ...ok });
    try {
      const audio = await synthesize(speakConfig(t.id, { baseUrl: t.base, model: t.model, voice, lang: langOf(t.c, "speak"), token: t.key, ...(m?.format ? { format: m.format } : {}) }), text, { fetch: d.fetch });
      const usd = priceUsd(m?.price ?? null, { chars: text.length });
      const ms = d.now() - started;
      await row({ usd });
      return { audio, usd, ms };
    } catch (err) {
      if (!(err instanceof TtsError)) throw err;
      const coming = t.id === "local" ? orFilesComing(err, d.files ?? localFiles, langOf(t.c, "speak")) : err;
      if (coming instanceof FilesComing) return { res: tryFail(coming.message, "failed") };
      const cls = err.code === "format" ? "server" : err.code;
      await row({ ok: false, cls });
      if (cls === "auth") return { res: tryFail(refused(t.id), "refused") };
      if (cls === "rate" || cls === "billing") return { res: tryFail(`${nameOf(t.id)} is at its limit right now; try again later.`, "rate") };
      return { res: tryFail(`${nameOf(t.id)} could not speak it: ${err.message}`, "failed") };
    }
  }

  /** A voice sample: the cached one at no cost and no lock, else one paid try (same lock and gap as try/speak) that is then stored. */
  async function previewSpeak(body: Record<string, unknown>): Promise<Response> {
    if (typeof body.voice !== "string" || !VOICE_RE.test(body.voice)) return fail(STATUS.badRequest, "voice: a speaking voice id, up to 128 letters, digits or . _ : / @ + -");
    if (!isProviderId(body.id) || !canDo(body.id, "speak")) return fail(STATUS.badRequest, `id: send one of ${providerIds().join(", ")}`);
    if (typeof body.model !== "string" || !MODEL_RE.test(body.model)) return fail(STATUS.badRequest, "model: up to 128 letters, digits or . _ : / -");
    const started = d.now();
    const c = await d.config();
    const { m } = await listed(c, body.id, "speak", body.model);
    const voice = voiceAt(c, body.id, body.model, body.voice, m);
    const text = sampleText(m?.voices.find((v) => v.id === voice)?.lang ?? langOf(c, "speak"));
    const key = previewKey(body.id, body.model, voice, text);
    const hit = await previewGet(key);
    const sample = (audio: Uint8Array<ArrayBuffer>, cached: boolean, usd: number | null, ms: number) =>
      new Response(audio, { headers: { "Content-Type": audioType(audio), "Cache-Control": "no-store", "x-speech-cached": cached ? "1" : "0", "x-speech-ms": String(ms), ...(usd === null ? {} : { "x-speech-usd": String(usd) }) } });
    if (hit) return sample(hit.bytes, true, 0, d.now() - started);
    const t = await tryTarget(body.id, body.model, "speak");
    if (t instanceof Response) return t;
    const release = take("speak");
    if (!release) return fail(STATUS.tooMany, BUSY);
    try {
      const r = await speakTry(t, m, voice, text);
      if ("res" in r) return r.res;
      await previewPut(key, r.audio, audioType(r.audio) === "audio/wav" ? "wav" : "mp3").catch((err) => console.warn(`speech preview: not cached: ${err instanceof Error ? err.message : String(err)}`));
      return sample(r.audio, false, r.usd, r.ms);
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
    matches: (p) => [MODELS_PATH, CHOICE_PATH, CUSTOM_PATH, TRY_LISTEN_PATH, TRY_SPEAK_PATH, PREVIEW_PATH].includes(trim(p)),
    isWrite: (method, p) => routeOf(method, p) !== undefined,
    async read(_db, url, req, session, port) {
      if (trim(url.pathname) !== MODELS_PATH) return fail(STATUS.notFound, `unknown endpoint ${trim(url.pathname)}`);
      const denied = checkRead(req, session);
      if (denied) return denied;
      if (callerOfRequest(req!)?.agent) return fail(STATUS.conflict, AGENT_REFUSED);
      if (port === undefined || !ownerPlace(req!, port)) return localOnly();
      const role = url.searchParams.get("role");
      const provider = url.searchParams.get("provider");
      const use = url.searchParams.get("use");
      const byProvider = provider !== null || use !== null;
      if (byProvider && !isProviderId(provider)) return fail(STATUS.badRequest, `provider: send one of ${providerIds().join(", ")}`);
      if (byProvider && !isUse(use)) return fail(STATUS.badRequest, `use: send one of ${USES.join(", ")}`);
      if (!byProvider && !isRole(role)) return fail(STATUS.badRequest, "role: expected listen or speak");
      const refresh = url.searchParams.get("refresh") === "1";
      try {
        return Response.json(isProviderId(provider) && isUse(use) ? await modelsFor(provider, use, refresh) : await models(role as SpeechRole, refresh), { headers: { "Cache-Control": "no-store" } });
      } catch (err) {
        return errorResponse(err, `GET ${MODELS_PATH}`);
      }
    },
    async write(req, db, pathname, session, port) {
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
          return await tryListen(new URL(req.url), checked.body as Uint8Array, mime, Number.isFinite(raw) && raw > 0 ? raw : undefined);
        }
        const body = checked.body ?? {};
        if (!isObject(body)) return fail(STATUS.badRequest, "body must be a JSON object");
        if (route === "POST try/speak") return await trySpeak(body);
        if (route === "POST preview") return await previewSpeak(body);
        if (route === "PUT custom") return await putCustom(db, body);
        return await putChoice(db, body);
      } catch (err) {
        return errorResponse(err, `${req.method} ${trim(pathname)}`);
      } finally {
        release?.(ran);
      }
    },
  };
}

export const speechModelsModule: ApiModule = makeSpeechModelsModule();
