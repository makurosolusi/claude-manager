import { managersSettings } from "../config/config.managers.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { readVaultValue } from "../feedback/feedback.vault.ts";
import { removeSecret } from "../secrets/secrets.store.ts";
import { type LocalFiles, localFiles } from "../speech/local/local.ready.ts";
import { OLD_KEYS } from "../speech/speech.catalog.ts";
import { ownLang } from "../speech/speech.config.ts";
import { SpeechHealth } from "../speech/speech.health.ts";
import { AUDIO_MAX_BYTES, audioFileName, SAY, transcribe, WAKE_PROMPT } from "../speech/speech.listen.ts";
import { type MacVoice, systemMacVoice } from "../speech/speech.mac.ts";
import type { OldKey, SpeechProviderId, SpeechRole, SpeechView, UsageRow } from "../speech/speech.types.ts";
import { appendUsage, clipFacts, type ClipRow, readUsage } from "../speech/speech.usage.ts";
import { cantHere, speechView } from "../speech/speech.view.ts";
import { pickLang } from "../telegram/telegram.lang.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { ownerPlace } from "./telegram.api.guard.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// Settings › Voice, and the dashboard mic: this computer listens and speaks by itself, nothing is sent anywhere. Owner only,
// from this computer or the owner's own ssh tunnel; an agent caller gets 409 before any body is read.
//   GET    /api/speech                 -> SpeechView      (never starts the engine of this computer)
//   DELETE /api/speech/key/:id         -> { removed }     (the saved key of a service that is gone: openai, openrouter, server or groq;
//          only its name was ever shown, its value is used by nothing)
//   POST   /api/speech/files           { role } -> SpeechView        (fetches what this computer needs for `role` in the owner's language, now)
//   POST   /api/speech/transcribe      raw audio/* body, optional x-audio-seconds -> Heard | 422 { error, notice, code }
//          x-live (LIVE_MISSES) and x-live-ms: why the live words were not used, and how long after Stop this was sent; kept in the usage row.
//          x-wake: 1 = a check for "hai manager": the recogniser gets WAKE_PROMPT; no usage row, no health record.
//          code: "too-long", "silence", "type" (audio kind not readable) or "failed" (anything else); `error` is the plain sentence to
//          show. An unreadable Content-Type is refused before the body is read: 415 { error, code: "type" }.

export const SPEECH_PATH = "/api/speech";
const FILES_PATH = "/api/speech/files";
const TRANSCRIBE_PATH = "/api/speech/transcribe";
const KEY_ROUTE = /^\/api\/speech\/key\/([a-z]{1,20})$/;
const UNPROCESSABLE = 422;
const UNSUPPORTED = 415;
const FORBIDDEN = 403;
const localOnly = () => Response.json({ error: "Voice can only be changed on the computer running claude-manager.", code: "local-only" }, { status: FORBIDDEN });
/** Why POST /api/speech/transcribe heard nothing, for the mic to react to. */
export type HeardCode = "too-long" | "silence" | "type" | "failed";
export const AGENT_REFUSED = "Only the owner can do this: it is about the owner's voice. Ask them.";

/** Stub until stage B: the answer of the key check that is gone, whose shape src/web/lib/voice.abilities.ts still names. */
export interface CheckResult { id: SpeechProviderId; works: boolean | null; ms: number | null; why?: string }

/** The vault, by key name; `read` only says whether one is saved. */
export interface SpeechVault { read: (name: string) => Promise<string | null>; remove: (name: string) => Promise<boolean> }
export interface SpeechApiDeps {
  vault: SpeechVault;
  config: () => Promise<Config>;
  rows: () => Promise<UsageRow[]>;
  usage: (row: ClipRow) => Promise<void>;
  health: SpeechHealth;
  /** Instead of the engine of this computer (tests). */
  fetch?: typeof fetch;
  /** The machine's own voice; absent = none. */
  builtIn?: MacVoice | null;
  /** The files of this computer (tests: never the network). */
  files?: LocalFiles;
}
export const SPEECH_DEFAULT_DEPS: SpeechApiDeps = {
  vault: { read: (name) => readVaultValue(name), remove: (name) => removeSecret(name) },
  config: loadConfig, rows: () => readUsage(0), usage: (row) => appendUsage(row), health: new SpeechHealth(), builtIn: systemMacVoice(),
};

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const isRole = (v: unknown): v is SpeechRole => v === "listen" || v === "speak";

/** The keys of the services that are gone which are still saved, by name; their values are not used. */
async function oldKeysOf(d: SpeechApiDeps): Promise<OldKey[]> {
  const saved = await Promise.all(OLD_KEYS.map(async (k) => !!(await d.vault.read(k.keyName).catch(() => null)))); // a vault that can't be read counts as no key
  return OLD_KEYS.filter((_, i) => saved[i]).map(({ id, name }) => ({ id, name }));
}

/** GET /api/speech's answer: the view, and the voice built into this machine. */
async function speechViewResponse(d: SpeechApiDeps): Promise<Response> {
  const [c, rows, oldKeys] = await Promise.all([d.config(), d.rows(), oldKeysOf(d)]);
  const v = speechView(c, rows, Date.now(), d.files, oldKeys);
  const lang = pickLang(managersSettings(c).settings.ownerLanguage, ""); // as the host speaks (host.voice.ts)
  const builtInVoice = d.builtIn ? { only: !v.speakReady, lacks: (await d.builtIn.lacks(lang)) ? new Intl.DisplayNames(["en"], { type: "language" }).of(lang)! : null } : undefined;
  return Response.json({ ...v, speakReady: v.speakReady || !!d.builtIn, ...(builtInVoice ? { builtInVoice } : {}) } satisfies SpeechView, { headers: { "Cache-Control": "no-store" } });
}

type Route = "DELETE key" | "POST files" | "POST transcribe";
function routeOf(method: string, path: string): Route | undefined {
  const p = trim(path);
  if (KEY_ROUTE.test(p)) return method === "DELETE" ? "DELETE key" : undefined;
  if (method !== "POST") return undefined;
  return p === FILES_PATH ? "POST files" : p === TRANSCRIBE_PATH ? "POST transcribe" : undefined;
}

/** The module, with the vault, config, ledger and engine injectable for tests. */
export function makeSpeechModule(over: Partial<SpeechApiDeps> = {}): ApiModule {
  const d: SpeechApiDeps = { ...SPEECH_DEFAULT_DEPS, ...over };

  async function removeKey(id: string | undefined): Promise<Response> {
    const key = OLD_KEYS.find((k) => k.id === id);
    return key ? Response.json({ removed: await d.vault.remove(key.keyName) }) : fail(STATUS.notFound, `no such saved key: use one of ${OLD_KEYS.map((k) => k.id).join(", ")}`);
  }

  async function postFiles(body: unknown): Promise<Response> {
    if (!isObject(body) || !isRole(body.role)) return fail(STATUS.badRequest, "role: expected listen or speak");
    const c = await d.config();
    if (!cantHere(c, body.role)) (d.files ?? localFiles).fetch(body.role, ownLang(c), undefined, true);
    return speechViewResponse(d);
  }

  /** `wake`: a check for a call, many a minute; it gets the hint and leaves no usage row and no mark on the health record. */
  async function heard(audio: Uint8Array, mime: string, seconds: number | undefined, facts: ReturnType<typeof clipFacts>, wake: boolean): Promise<Response> {
    const usage = (row: UsageRow) => d.usage({ ...row, ...facts });
    const kept = wake ? { prompt: WAKE_PROMPT, health: new SpeechHealth() } : { health: d.health, usage };
    const r = await transcribe(audio, mime, seconds === undefined ? {} : { seconds }, { lang: ownLang(await d.config()), fetch: d.fetch, files: d.files, ...kept });
    if (!("why" in r)) return Response.json(r);
    const code: HeardCode = r.why === SAY.silence ? "silence" : r.why === SAY.big ? "too-long" : r.why === SAY.type ? "type" : "failed";
    return Response.json({ error: r.why, notice: r.notice, code }, { status: UNPROCESSABLE });
  }

  return {
    matches: (p) => [SPEECH_PATH, FILES_PATH, TRANSCRIBE_PATH].includes(trim(p)) || KEY_ROUTE.test(trim(p)),
    isWrite: (method, p) => routeOf(method, p) !== undefined,
    async read(_db, url, req, session, port) {
      if (trim(url.pathname) !== SPEECH_PATH) return fail(STATUS.notFound, `unknown endpoint ${trim(url.pathname)}`);
      const denied = checkRead(req, session);
      if (denied) return denied;
      if (callerOfRequest(req!)?.agent) return fail(STATUS.conflict, AGENT_REFUSED);
      if (port === undefined || !ownerPlace(req!, port)) return localOnly();
      try {
        return await speechViewResponse(d);
      } catch (err) {
        return errorResponse(err, `GET ${SPEECH_PATH}`);
      }
    },
    async write(req, _db, pathname, session, port) {
      const route = routeOf(req.method, pathname);
      // Who and where come first: an agent or another machine never gets its body read.
      if (callerOfRequest(req)?.agent) return fail(STATUS.conflict, AGENT_REFUSED);
      if (!ownerPlace(req, port)) return localOnly();
      const listen = route === "POST transcribe";
      const mime = listen ? (req.headers.get("content-type") ?? "").trim() : "";
      if (listen && !audioFileName(mime)) return Response.json({ error: SAY.type, code: "type" satisfies HeardCode }, { status: UNSUPPORTED });
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: route !== undefined, ...(listen ? { raw: true, maxBytes: AUDIO_MAX_BYTES } : {}) });
      if (!checked.ok) return checked.res;
      try {
        if (listen) {
          const raw = Number(req.headers.get("x-audio-seconds"));
          return await heard(checked.body as Uint8Array, mime, Number.isFinite(raw) && raw > 0 ? raw : undefined, clipFacts(req.headers.get("x-live"), req.headers.get("x-live-ms")), req.headers.get("x-wake") === "1");
        }
        return route === "DELETE key" ? await removeKey(KEY_ROUTE.exec(trim(pathname))?.[1]) : await postFiles(checked.body);
      } catch (err) {
        return errorResponse(err, `${req.method} ${trim(pathname)}`);
      }
    },
  };
}

export const speechModule: ApiModule = makeSpeechModule();
