import type { Database } from "bun:sqlite";
import { managersSettings } from "../config/config.managers.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { isTokenShape } from "../feedback/feedback.tokens.ts";
import { readVaultValue } from "../feedback/feedback.vault.ts";
import { removeSecret, storeSecret } from "../secrets/secrets.store.ts";
import { canDo, isProviderId, NO_KEY, providerBase, SPEECH_PROVIDER_IDS, SPEECH_PROVIDERS } from "../speech/speech.catalog.ts";
import { customOpen, speechSettings } from "../speech/speech.config.ts";
import { keyPrint, SpeechHealth } from "../speech/speech.health.ts";
import { SpeechCallError, speechCall } from "../speech/speech.http.ts";
import { AUDIO_MAX_BYTES, audioFileName, SAY, transcribe } from "../speech/speech.listen.ts";
import { appendUsage, readUsage } from "../speech/speech.usage.ts";
import type { SpeechProviderId, SpeechRole, SpeechView, UsageRow } from "../speech/speech.types.ts";
import { speechView } from "../speech/speech.view.ts";
import { listenLang } from "../telegram/telegram.lang.ts";
import { listenModelOf } from "../telegram/telegram.listen.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { OWNER_PAGE, ownerPlace } from "./telegram.api.guard.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// Settings › Voice › Speech providers, and the dashboard mic. Owner only, from this computer or the owner's own ssh
// tunnel; an agent caller gets 409 before any body is read.
//   GET    /api/speech                 -> SpeechView
//   PUT    /api/speech/key/:id         { token } -> { saved, works: boolean | null, why? }   (the key into the vault; never echoed)
//   DELETE /api/speech/key/:id         -> { removed }
//   PUT    /api/speech/order           { role, ids } -> SpeechView        (speech.listen or speech.speak, and speech.auto=false)
//   PUT    /api/speech/auto            { auto } -> SpeechView                              (speech.auto: automatic order or My order)
//   POST   /api/speech/check           -> { results: CheckResult[] }   (each provider with a key, in parallel, KEY_CHECK_MS each;
//          one run at a time; no usage rows; a refused key is marked in health. The speech server is asked GET /models,
//          which proves it is reachable, not that it takes the key.)
//   POST   /api/speech/transcribe      raw audio/* body, optional x-audio-seconds -> Heard | 422 { error, notice, code }
//          code: "no-key" (no listening provider has a key), "rate" (every keyed one is at its limit), "too-long", "silence",
//          "type" (audio kind not readable) or "failed" (anything else); `error` is the plain sentence to show.
//          An unreadable Content-Type is refused before the body is read: 415 { error, code: "type" }.

export const SPEECH_PATH = "/api/speech";
const ORDER_PATH = "/api/speech/order";
const AUTO_PATH = "/api/speech/auto";
const CHECK_PATH = "/api/speech/check";
/** What POST /api/speech/check asks the speech server (it has no key check of its own). */
const SERVER_CHECK_PATH = "/models";
/** One provider's answer to POST /api/speech/check: works null = could not tell (unreachable, or no check). Never the key. */
export interface CheckResult { id: SpeechProviderId; works: boolean | null; ms: number | null; why?: string }
const TRANSCRIBE_PATH = "/api/speech/transcribe";
const KEY = /^\/api\/speech\/key\/([a-z]{1,20})$/;
/** How long the key check after a save may take. */
export const KEY_CHECK_MS = 5_000;
const UNPROCESSABLE = 422;
const UNSUPPORTED = 415;
const FORBIDDEN = 403;
const localOnly = () => Response.json({ error: "Speech keys can only be changed on the computer running claude-manager.", code: "local-only" }, { status: FORBIDDEN });
/** Why POST /api/speech/transcribe heard nothing, for the mic to react to. */
export type HeardCode = "no-key" | "rate" | "too-long" | "silence" | "type" | "failed";
const AGENT_REFUSED = "Only the owner can do this: speech providers carry the owner's keys and voice. Ask them.";

/** The vault, by provider key name; `read` answers the value, used only to say whether one is saved or to call the provider. */
export interface SpeechVault { read: (name: string) => Promise<string | null>; put: (name: string, value: string) => Promise<void>; remove: (name: string) => Promise<boolean> }
export interface SpeechApiDeps {
  vault: SpeechVault;
  config: () => Promise<Config>;
  write: (key: string, value: unknown, db: Database) => Promise<void>;
  rows: () => Promise<UsageRow[]>;
  usage: (row: UsageRow) => Promise<void>;
  health: SpeechHealth;
  /** API base per provider instead of the catalog's (tests: a local fake server). */
  base?: Partial<Record<SpeechProviderId, string>>;
  fetch?: typeof fetch;
}

const vault: SpeechVault = {
  read: (name) => readVaultValue(name),
  put: (name, value) => storeSecret(name, value, { note: "speech provider key" }),
  remove: (name) => removeSecret(name),
};
const writeSetting = async (key: string, value: unknown, db: Database) => {
  const { changeSetting } = await import("../control/config.change.ts"); // lazy, same import cycle as voice.api.ts
  await changeSetting(key, { value }, { db, caller: OWNER_PAGE, dryRun: false });
};
export const SPEECH_DEFAULT_DEPS: SpeechApiDeps = { vault, config: loadConfig, write: writeSetting, rows: () => readUsage(0), usage: (row) => appendUsage(row), health: new SpeechHealth() };

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const isRole = (v: unknown): v is SpeechRole => v === "listen" || v === "speak";

/** The saved keys of `ids`; Custom with speech.customOpen and no key reads NO_KEY (called with no Authorization header). */
export async function speechKeys(d: SpeechApiDeps, ids: readonly SpeechProviderId[], c?: Config): Promise<Map<SpeechProviderId, string | null>> {
  const open = c ? customOpen(c) : false;
  return new Map(await Promise.all(ids.map(async (id) => [id, (await d.vault.read(SPEECH_PROVIDERS[id].keyName).catch(() => null)) || (id === "server" && open ? NO_KEY : null)] as const)));
}

/** GET /api/speech's answer: the view, with a key the save check found refused reading Refused. */
export async function speechViewResponse(d: SpeechApiDeps): Promise<Response> {
  const [c, saved, rows] = await Promise.all([d.config(), speechKeys(d, SPEECH_PROVIDER_IDS), d.rows()]);
  const print = (id: SpeechProviderId) => (saved.get(id) ? keyPrint(saved.get(id)!) : null);
  const v = speechView(c, print, rows);
  // A key the save check found refused (kept in health, not the usage ledger) reads Refused, not Ready.
  const providers = v.providers.map((p) => (p.status === "ready" && d.health.view(p.id, print(p.id)).status === "refused" ? { ...p, status: "refused" as const } : p));
  const ready = (role: SpeechRole) => providers.some((p) => p[role] !== null && p.keySaved && p.status !== "refused");
  return Response.json({ ...v, providers, listenReady: ready("listen"), speakReady: ready("speak") } satisfies SpeechView, { headers: { "Cache-Control": "no-store" } });
}

type Route = "PUT key" | "DELETE key" | "PUT order" | "PUT auto" | "POST check" | "POST transcribe";
function routeOf(method: string, path: string): Route | undefined {
  const p = trim(path);
  if (KEY.test(p)) return method === "PUT" ? "PUT key" : method === "DELETE" ? "DELETE key" : undefined;
  if (p === ORDER_PATH && method === "PUT") return "PUT order";
  if (p === AUTO_PATH && method === "PUT") return "PUT auto";
  if (p === CHECK_PATH && method === "POST") return "POST check";
  if (p === TRANSCRIBE_PATH && method === "POST") return "POST transcribe";
  return undefined;
}

/** The module, with the vault, config, ledger and provider addresses injectable for tests. */
export function makeSpeechModule(over: Partial<SpeechApiDeps> = {}): ApiModule {
  const d: SpeechApiDeps = { ...SPEECH_DEFAULT_DEPS, ...over };
  const view = () => speechViewResponse(d);

  /** Does the provider take the key? null when it has no check (the save check of the owner's own speech server). */
  async function check(id: SpeechProviderId, key: string, c: Config, path = SPEECH_PROVIDERS[id].keyCheckPath, saving = true): Promise<{ works: boolean | null; why?: string }> {
    if (!path) return { works: null };
    const base = (d.base?.[id] ?? providerBase(id, c)).replace(/\/+$/, "");
    if (!base) return { works: null, why: `${SPEECH_PROVIDERS[id].name} has no usable address; fix it under Speech server.` };
    try {
      await speechCall(`${base}${path}`, { method: "GET" }, key, { fetch: d.fetch, timeoutMs: KEY_CHECK_MS });
      return { works: true };
    } catch (err) {
      const cls = err instanceof SpeechCallError ? err.cls : "network";
      if (cls === "auth") return { works: false, why: `${SPEECH_PROVIDERS[id].name} refused this key. Check you copied all of it, or make a new one.` };
      return { works: null, why: saving ? `Saved, but ${SPEECH_PROVIDERS[id].name} could not be reached to check it; it is tried when you next talk.` : `${SPEECH_PROVIDERS[id].name} is not answering.` };
    }
  }

  async function putKey(id: SpeechProviderId, body: Record<string, unknown>): Promise<Response> {
    const key = typeof body.token === "string" ? body.token.trim() : "";
    const name = SPEECH_PROVIDERS[id].name;
    if (!isTokenShape(key)) return fail(STATUS.badRequest, `That does not look like ${/^[aeiou]/i.test(name) ? "an" : "a"} ${name} key: 16 or more letters, digits or . _ ~ + / = - with no spaces.`);
    await d.vault.put(SPEECH_PROVIDERS[id].keyName, key);
    const checked = await check(id, key, await d.config());
    if (checked.works === false) d.health.fail(id, "auth", { keyPrint: keyPrint(key) }); // the row reads Refused and the key is not tried
    return Response.json({ saved: true, ...checked });
  }

  async function putOrder(db: Database, body: Record<string, unknown>): Promise<Response> {
    const { role, ids } = body;
    if (!isRole(role)) return fail(STATUS.badRequest, "role: expected listen or speak");
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every(isProviderId)) return fail(STATUS.badRequest, `ids: send one or more of ${SPEECH_PROVIDER_IDS.join(", ")}`);
    if (new Set(ids).size !== ids.length) return fail(STATUS.badRequest, "ids: each provider once");
    const unable = ids.find((id) => !canDo(id, role));
    if (unable) return fail(STATUS.badRequest, `${SPEECH_PROVIDERS[unable].name} can't ${role === "listen" ? "listen" : "speak"}`);
    await d.write(`speech.${role}`, ids, db);
    await d.write("speech.auto", false, db); // ordering by hand means My order
    return view();
  }

  async function putAuto(db: Database, body: Record<string, unknown>): Promise<Response> {
    if (typeof body.auto !== "boolean") return fail(STATUS.badRequest, "auto: expected true or false");
    await d.write("speech.auto", body.auto, db);
    return view();
  }

  /** Checks every provider with a saved key, in parallel; no usage rows. A refused key is marked in health, as a save does. */
  async function checkAll(): Promise<CheckResult[]> {
    const c = await d.config();
    const saved = await speechKeys(d, SPEECH_PROVIDER_IDS, c);
    const keyed = SPEECH_PROVIDER_IDS.filter((id) => saved.get(id));
    return Promise.all(keyed.map(async (id): Promise<CheckResult> => {
      const key = saved.get(id)!;
      const started = Date.now();
      const r = await check(id, key, c, SPEECH_PROVIDERS[id].keyCheckPath ?? SERVER_CHECK_PATH, false);
      if (r.works === false) d.health.fail(id, "auth", { keyPrint: keyPrint(key) });
      return { id, works: r.works, ms: r.works === true ? Date.now() - started : null, ...(r.why ? { why: r.why } : {}) };
    }));
  }
  let checking: Promise<CheckResult[]> | null = null;
  const checkOnce = () => (checking ??= checkAll().finally(() => { checking = null; }));

  async function heard(audio: Uint8Array, mime: string, seconds: number | undefined): Promise<Response> {
    const c = await d.config();
    const order = speechSettings(c).listen;
    const saved = await speechKeys(d, order, c);
    const lang = listenLang(managersSettings(c).settings.ownerLanguage);
    const r = await transcribe(audio, mime, seconds === undefined ? {} : { seconds }, {
      order, key: (id) => saved.get(id) ?? null, lang, health: d.health, base: d.base, fetch: d.fetch, usage: d.usage,
      model: (id, key) => listenModelOf(c, id, lang, key, { base: d.base, fetch: d.fetch }),
    });
    if (!("why" in r)) return Response.json(r);
    const keyed = order.filter((id) => saved.get(id));
    const code: HeardCode = !keyed.length ? "no-key" : r.why === SAY.silence ? "silence" : r.why === SAY.big ? "too-long" : r.why === SAY.type ? "type"
      : keyed.every((id) => d.health.view(id, keyPrint(saved.get(id)!)).status === "limit") ? "rate" : "failed";
    return Response.json({ error: r.why, notice: r.notice, code }, { status: UNPROCESSABLE });
  }

  return {
    matches: (p) => [SPEECH_PATH, ORDER_PATH, AUTO_PATH, CHECK_PATH, TRANSCRIBE_PATH].includes(trim(p)) || KEY.test(trim(p)),
    isWrite: (method, p) => routeOf(method, p) !== undefined,
    async read(_db, url, req, session, port) {
      if (trim(url.pathname) !== SPEECH_PATH) return fail(STATUS.notFound, `unknown endpoint ${trim(url.pathname)}`);
      const denied = checkRead(req, session);
      if (denied) return denied;
      if (callerOfRequest(req!)?.agent) return fail(STATUS.conflict, AGENT_REFUSED);
      if (port === undefined || !ownerPlace(req!, port)) return localOnly();
      try {
        return await view();
      } catch (err) {
        return errorResponse(err, `GET ${SPEECH_PATH}`);
      }
    },
    async write(req, db, pathname, session, port) {
      const route = routeOf(req.method, pathname);
      // Who and where come first: an agent or another machine never gets its body read.
      if (callerOfRequest(req)?.agent) return fail(STATUS.conflict, AGENT_REFUSED);
      if (!ownerPlace(req, port)) return localOnly();
      const mime = route === "POST transcribe" ? (req.headers.get("content-type") ?? "").trim() : "";
      if (route === "POST transcribe" && !audioFileName(mime)) return Response.json({ error: SAY.type, code: "type" satisfies HeardCode }, { status: UNSUPPORTED });
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: route !== undefined, ...(route === "POST transcribe" ? { raw: true, maxBytes: AUDIO_MAX_BYTES } : {}) });
      if (!checked.ok) return checked.res;
      try {
        if (route === "POST transcribe") {
          const raw = Number(req.headers.get("x-audio-seconds"));
          return await heard(checked.body as Uint8Array, mime, Number.isFinite(raw) && raw > 0 ? raw : undefined);
        }
        if (route === "POST check") return Response.json({ results: await checkOnce() });
        const id = KEY.exec(trim(pathname))?.[1];
        if (route === "PUT key" || route === "DELETE key") {
          if (!isProviderId(id)) return fail(STATUS.notFound, `unknown speech provider: use one of ${SPEECH_PROVIDER_IDS.join(", ")}`);
          if (route === "DELETE key") return Response.json({ removed: await d.vault.remove(SPEECH_PROVIDERS[id].keyName) });
        }
        const body = checked.body ?? {};
        if (!isObject(body)) return fail(STATUS.badRequest, "body must be a JSON object");
        if (route === "PUT key") return await putKey(id as SpeechProviderId, body);
        if (route === "PUT auto") return await putAuto(db, body);
        return await putOrder(db, body);
      } catch (err) {
        return errorResponse(err, `${req.method} ${trim(pathname)}`);
      }
    },
  };
}

export const speechModule: ApiModule = makeSpeechModule();
