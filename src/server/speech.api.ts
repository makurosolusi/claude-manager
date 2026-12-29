import type { Database } from "bun:sqlite";
import { managersSettings } from "../config/config.managers.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { isTokenShape } from "../feedback/feedback.tokens.ts";
import { readVaultValue } from "../feedback/feedback.vault.ts";
import { removeSecret, storeSecret } from "../secrets/secrets.store.ts";
import { type LocalFiles, localFiles } from "../speech/local/local.ready.ts";
import { accessPrint, addressKey, basesOf, baseUrlRefusal } from "../speech/speech.address.ts";
import { canDo, isProviderId, NO_KEY, OLD_KEYS, providerBase, providerIds, RETIRED_PROVIDER, SPEECH_PROVIDERS } from "../speech/speech.catalog.ts";
import { customOpen, namesRetired, ownLang, RETIRED_NOTICE, speechSettings } from "../speech/speech.config.ts";
import { SpeechHealth } from "../speech/speech.health.ts";
import { SpeechCallError, speechCall } from "../speech/speech.http.ts";
import { providerKey } from "../speech/speech.keys.ts";
import { type MacVoice, systemMacVoice } from "../speech/speech.mac.ts";
import { AUDIO_MAX_BYTES, audioFileName, SAY, SETTINGS_PLACE, transcribe } from "../speech/speech.listen.ts";
import { hasLang } from "../speech/speech.pick.ts";
import { probeProvider } from "../speech/speech.probe.ts";
import { noteAccess } from "../speech/speech.rank.ts";
import { appendUsage, readUsage } from "../speech/speech.usage.ts";
import type { OldKey, ProviderTest,SpeechProviderId, SpeechRole, SpeechView, UsageRow } from "../speech/speech.types.ts";
import { speechView } from "../speech/speech.view.ts";
import { listenLang, pickLang } from "../telegram/telegram.lang.ts";
import { noAddress, voiceSettings } from "../voice/voice.config.ts";
import { listenModelOf } from "../telegram/telegram.listen.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { OWNER_PAGE, ownerPlace } from "./telegram.api.guard.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// Settings › Voice › Speech providers, and the dashboard mic. Owner only, from this computer or the owner's own ssh
// tunnel; an agent caller gets 409 before any body is read.
//   GET    /api/speech                 -> SpeechView      (never starts the engine of this computer, id "local")
//   PUT    /api/speech/key/:id         { token } -> { saved, works: boolean | null, why? }   (the key into the vault; never echoed)
//   DELETE /api/speech/key/:id         -> { removed }
//          id "groq" (a retired provider): only DELETE works, the key is never read for a call; "local" has no key and no address: 400
//   PUT    /api/speech/address/:id     { baseUrl: string | null } -> SpeechView   (null = back to the default; the key goes only to a saved address)
//   POST   /api/speech/test/:id        { baseUrl? } -> ProviderTest   (the saved address and key; a baseUrl that isn't the saved one is
//          refused, so a key never leaves for an address the owner has not saved. Lists only: costs nothing. One run per provider at a time.
//          This computer says a short sentence instead.)
//   PUT    /api/speech/order           { role, ids } -> SpeechView        (speech.listen or speech.speak, and speech.auto=false)
//   PUT    /api/speech/auto            { auto } -> SpeechView                              (speech.auto: automatic order or My order)
//   POST   /api/speech/files           { role } -> SpeechView        (fetches what this computer needs for `role` in the owner's language, now)
//   POST   /api/speech/check           -> { results: CheckResult[] }   (each provider with a key, in parallel, KEY_CHECK_MS each;
//          one run at a time; no usage rows; a refused key is marked in health. The speech server is asked GET /models,
//          which proves it is reachable, not that it takes the key. This computer is left out: a check would start its engine.)
//   POST   /api/speech/transcribe      raw audio/* body, optional x-audio-seconds -> Heard | 422 { error, notice, code }
//          code: "no-key" (no listening provider has a key), "rate" (every keyed one is at its limit), "too-long", "silence",
//          "type" (audio kind not readable) or "failed" (anything else); `error` is the plain sentence to show.
//          An unreadable Content-Type is refused before the body is read: 415 { error, code: "type" }.

export const SPEECH_PATH = "/api/speech";
const ORDER_PATH = "/api/speech/order";
const AUTO_PATH = "/api/speech/auto";
const FILES_PATH = "/api/speech/files";
const CHECK_PATH = "/api/speech/check";
/** What POST /api/speech/check asks the speech server (it has no key check of its own). */
const SERVER_CHECK_PATH = "/models";
/** One provider's answer to POST /api/speech/check: works null = could not tell (unreachable, or no check). Never the key. */
export interface CheckResult { id: SpeechProviderId; works: boolean | null; ms: number | null; why?: string }
const TRANSCRIBE_PATH = "/api/speech/transcribe";
/** The routes about one provider: /api/speech/{key,address,test}/:id. */
const PER_PROVIDER = /^\/api\/speech\/(key|address|test)\/([a-z]{1,20})$/;
const PROVIDER_METHODS: Readonly<Record<string, readonly string[]>> = { key: ["PUT", "DELETE"], address: ["PUT"], test: ["POST"] };
/** How long the key check after a save may take. */
export const KEY_CHECK_MS = 5_000;
const UNPROCESSABLE = 422;
const UNSUPPORTED = 415;
const FORBIDDEN = 403;
const HERE_NO_KEY = "This computer needs no key.";
const HERE_NO_ADDRESS = "This computer has no address.";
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
  /** API base per provider instead of the saved address (tests: a local fake server). */
  base?: Partial<Record<SpeechProviderId, string>>;
  fetch?: typeof fetch;
  /** The machine's own voice; absent = none. */
  builtIn?: MacVoice | null;
  /** The files of this computer (tests: never the network). */
  files?: LocalFiles;
}

const vault: SpeechVault = {
  read: (name) => readVaultValue(name),
  put: (name, value) => storeSecret(name, value, { note: "speech provider key" }),
  remove: (name) => removeSecret(name),
};
const writeSetting = async (key: string, value: unknown, db: Database) => {
  const { changeSetting } = await import("../control/config.change.ts"); // lazy, same import cycle as voice.api.ts
  await changeSetting(key, value === null ? null : { value }, { db, caller: OWNER_PAGE, dryRun: false }); // null = back to the default
};
export const SPEECH_DEFAULT_DEPS: SpeechApiDeps = { vault, config: loadConfig, write: writeSetting, rows: () => readUsage(0), usage: (row) => appendUsage(row), health: new SpeechHealth(), builtIn: systemMacVoice() };

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const isRole = (v: unknown): v is SpeechRole => v === "listen" || v === "speak";

/** The keys of `ids` (speech.keys.ts); only with `c` Custom with speech.customOpen needs none, and the automatic order learns which keys are in use. */
export async function speechKeys(d: SpeechApiDeps, ids: readonly SpeechProviderId[], c?: Config): Promise<Map<SpeechProviderId, string | null>> {
  const keys = new Map(await Promise.all(ids.map(async (id) => [id, await providerKey(id, c ?? {}, d.vault.read)] as const)));
  if (c) for (const [id, key] of keys) noteAccess(id, key, baseFor(d, id, c));
  return keys;
}

/** `id` is Custom with no address saved: not set up, so nothing is asked of it. */
const unset = (id: SpeechProviderId, c: Config): boolean => id === "server" && noAddress(voiceSettings(c));
/** The address `id` is called at, without a trailing slash. */
const baseFor = (d: SpeechApiDeps, id: SpeechProviderId, c: Config): string => (d.base?.[id] ?? providerBase(id, c)).replace(/\/+$/, "");
/** What health and the ledger hold a failure against: the key at its address; null when no key is saved. */
export const printFor = (d: SpeechApiDeps, id: SpeechProviderId, c: Config, key: string | null | undefined): string | null => (key ? accessPrint(id, key, baseFor(d, id, c)) : null);

/** Whether the retired provider's key is still saved; its value is not used. */
const hasRetiredKey = async (d: SpeechApiDeps): Promise<boolean> => (await d.vault.read(RETIRED_PROVIDER.keyName).catch(() => null)) !== null;
/** The keys of the services that are gone which are still saved, by name; their values are not used. */
async function oldKeysOf(d: SpeechApiDeps): Promise<OldKey[]> {
  const saved = await Promise.all(OLD_KEYS.map(async (k) => !!(await d.vault.read(k.keyName).catch(() => null)))); // a vault that can't be read counts as no key
  return OLD_KEYS.filter((_, i) => saved[i]).map(({ id, name }) => ({ id, name }));
}

/** GET /api/speech's answer: the view, with a key the save check found refused reading Refused. */
export async function speechViewResponse(d: SpeechApiDeps): Promise<Response> {
  const [c, saved, rows, retired, oldKeys] = await Promise.all([d.config(), speechKeys(d, providerIds()), d.rows(), hasRetiredKey(d), oldKeysOf(d)]);
  const print = (id: SpeechProviderId) => printFor(d, id, c, saved.get(id));
  const v = speechView(c, print, rows, Date.now(), retired, d.files, oldKeys);
  const open = customOpen(c); // Custom with "No key needed" works without a saved key, and never gets one
  // A key the save check found refused (kept in health, not the usage ledger) reads Refused, not Ready.
  const refused = (id: SpeechProviderId) => d.health.view(id, print(id) ?? (id === "server" && open ? printFor(d, id, c, NO_KEY) : null)).status === "refused";
  // This computer hears a few languages only: where the owner's is none of them, it can't listen for him.
  const deaf = (id: SpeechProviderId) => id === "local" && !hasLang(c, id, "listen", "");
  const providers = v.providers.map((p) => (deaf(p.id) ? { ...p, can: p.can.filter((r) => r !== "listen"), listen: null } : unset(p.id, c) ? { ...p, status: "needs-key" as const, until: null }
    : p.status === "ready" && refused(p.id) ? { ...p, status: "refused" as const } : p));
  const ready = (role: SpeechRole) => providers.some((p) => p[role] !== null && !unset(p.id, c) && (p.keySaved || (p.id === "server" && open)) && p.status !== "refused" && hasLang(c, p.id, role, role === "speak" ? lang : ""));
  const lang = pickLang(managersSettings(c).settings.ownerLanguage, ""); // as the host speaks (host.voice.ts)
  const speaks = ready("speak");
  const builtInVoice = d.builtIn ? { only: !speaks, lacks: (await d.builtIn.lacks(lang)) ? new Intl.DisplayNames(["en"], { type: "language" }).of(lang)! : null } : undefined;
  return Response.json({ ...v, providers, listenReady: ready("listen"), speakReady: speaks || !!d.builtIn, ...(builtInVoice ? { builtInVoice } : {}) } satisfies SpeechView, { headers: { "Cache-Control": "no-store" } });
}

type ProviderRoute = "PUT key" | "DELETE key" | "PUT address" | "POST test";
type Route = ProviderRoute | "PUT order" | "PUT auto" | "POST files" | "POST check" | "POST transcribe";
const PROVIDER_ROUTES: ReadonlySet<Route | undefined> = new Set<Route>(["PUT key", "DELETE key", "PUT address", "POST test"]);
function routeOf(method: string, path: string): Route | undefined {
  const p = trim(path);
  const what = PER_PROVIDER.exec(p)?.[1];
  if (what) return PROVIDER_METHODS[what]!.includes(method) ? (`${method} ${what}` as ProviderRoute) : undefined;
  if (p === ORDER_PATH && method === "PUT") return "PUT order";
  if (p === AUTO_PATH && method === "PUT") return "PUT auto";
  if (p === FILES_PATH && method === "POST") return "POST files";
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
    const base = baseFor(d, id, c);
    if (!base) return { works: null, why: `${SPEECH_PROVIDERS[id].name} has no usable address. Fix it in ${SETTINGS_PLACE}.` };
    try {
      await speechCall(`${base}${path}`, { method: "GET" }, key, { fetch: d.fetch, timeoutMs: KEY_CHECK_MS });
      return { works: true };
    } catch (err) {
      const cls = err instanceof SpeechCallError ? err.cls : "network";
      if (cls === "auth") return { works: false, why: `${SPEECH_PROVIDERS[id].name} refused this key. Check you copied all of it, or make a new one.` };
      return { works: null, why: saving ? `Saved, but ${SPEECH_PROVIDERS[id].name} could not be reached to check it; it is tried when you next talk.` : `${SPEECH_PROVIDERS[id].name} is not answering.` };
    }
  }

  async function putKey(id: SpeechProviderId, keyName: string, body: Record<string, unknown>): Promise<Response> {
    const key = typeof body.token === "string" ? body.token.trim() : "";
    const name = SPEECH_PROVIDERS[id].name;
    if (!isTokenShape(key)) return fail(STATUS.badRequest, `That does not look like ${/^[aeiou]/i.test(name) ? "an" : "a"} ${name} key: 16 or more letters, digits or . _ ~ + / = - with no spaces.`);
    await d.vault.put(keyName, key);
    const c = await d.config();
    const checked = await check(id, key, c);
    if (checked.works === false) d.health.fail(id, "auth", { keyPrint: printFor(d, id, c, key)! }); // the row reads Refused and the key is not tried
    return Response.json({ saved: true, ...checked });
  }

  /** Saves the owner's address for `id`, or goes back to the default (null). Nothing is sent anywhere. */
  async function putAddress(id: SpeechProviderId, db: Database, body: Record<string, unknown>): Promise<Response> {
    const baseUrl = typeof body.baseUrl === "string" && !body.baseUrl.trim() && id === "server" ? null : body.baseUrl; // empty clears Custom
    if (baseUrl !== null && typeof baseUrl !== "string") return fail(STATUS.badRequest, "baseUrl: send the address, or null for the default");
    const why = baseUrl === null ? null : baseUrlRefusal(baseUrl);
    if (why) return fail(STATUS.badRequest, why);
    await d.write(addressKey(id), typeof baseUrl === "string" ? baseUrl.trim().replace(/\/+$/, "") : null, db);
    return view();
  }

  const testing = new Map<string, Promise<ProviderTest>>();
  /** Tests `id` as saved. An address typed but not saved gets no request, so no key goes there. */
  async function testProvider(id: SpeechProviderId, body: Record<string, unknown>): Promise<Response> {
    const c = await d.config();
    const base = providerBase(id, c);
    if (id !== "local" && body.baseUrl !== undefined && (typeof body.baseUrl !== "string" || body.baseUrl.trim().replace(/\/+$/, "") !== base)) {
      return fail(STATUS.conflict, "Save the address first: your key is only sent to an address you saved.");
    }
    const key = (x: SpeechProviderId) => providerKey(x, c, d.vault.read);
    const at = `${id}|${base}`;
    const run = testing.get(at) ?? probeProvider(id, { config: c, key, base: d.base, fetch: d.fetch, files: d.files }, (print) => d.health.fail(id, "auth", { keyPrint: print })).finally(() => testing.delete(at));
    testing.set(at, run);
    return Response.json(await run);
  }

  async function putOrder(db: Database, body: Record<string, unknown>): Promise<Response> {
    const { role, ids } = body;
    if (!isRole(role)) return fail(STATUS.badRequest, "role: expected listen or speak");
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every(isProviderId)) return fail(STATUS.badRequest, `ids: send one or more of ${providerIds().join(", ")}`);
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

  async function postFiles(body: Record<string, unknown>): Promise<Response> {
    const { role } = body;
    if (!isRole(role)) return fail(STATUS.badRequest, "role: expected listen or speak");
    if (canDo("local", role)) (d.files ?? localFiles).fetch(role, ownLang(await d.config()), undefined, true);
    return view();
  }

  /** Checks every provider with a saved key, in parallel; no usage rows. A refused key is marked in health, as a save does. */
  async function checkAll(): Promise<CheckResult[]> {
    const c = await d.config();
    const saved = await speechKeys(d, providerIds(), c);
    const keyed = providerIds().filter((id) => id !== "local" && saved.get(id) && !unset(id, c));
    return Promise.all(keyed.map(async (id): Promise<CheckResult> => {
      const key = saved.get(id)!;
      const started = Date.now();
      const r = await check(id, key, c, SPEECH_PROVIDERS[id].keyCheckPath ?? SERVER_CHECK_PATH, false);
      if (r.works === false) d.health.fail(id, "auth", { keyPrint: printFor(d, id, c, key)! });
      return { id, works: r.works, ms: r.works === true ? Date.now() - started : null, ...(r.why ? { why: r.why } : {}) };
    }));
  }
  let checking: Promise<CheckResult[]> | null = null;
  const checkOnce = () => (checking ??= checkAll().finally(() => { checking = null; }));

  async function heard(audio: Uint8Array, mime: string, seconds: number | undefined): Promise<Response> {
    const c = await d.config();
    const saved = await speechKeys(d, providerIds(), c); // before the order, which counts only calls with these keys
    const order = speechSettings(c).listen.filter((id) => !unset(id, c));
    const lang = listenLang(managersSettings(c).settings.ownerLanguage);
    const r = await transcribe(audio, mime, seconds === undefined ? {} : { seconds }, {
      order, key: (id) => saved.get(id) ?? null, lang, health: d.health, base: { ...basesOf(order, c), ...d.base }, fetch: d.fetch, usage: d.usage, files: d.files,
      model: (id, key) => listenModelOf(c, id, lang, key, { base: d.base, fetch: d.fetch }),
    });
    if (!("why" in r)) return Response.json(r);
    const keyed = order.filter((id) => saved.get(id) && hasLang(c, id, "listen", lang));
    const code: HeardCode = r.why === SAY.lang ? "failed" : !keyed.length ? "no-key" : r.why === SAY.silence ? "silence" : r.why === SAY.big ? "too-long" : r.why === SAY.type ? "type" // "no-key" would show the mic's own sentence
      : keyed.every((id) => d.health.view(id, printFor(d, id, c, saved.get(id))).status === "limit") ? "rate" : "failed";
    const error = code === "no-key" && (namesRetired(c) || (await hasRetiredKey(d))) ? RETIRED_NOTICE : r.why;
    return Response.json({ error, notice: r.notice && error, code }, { status: UNPROCESSABLE });
  }

  return {
    matches: (p) => [SPEECH_PATH, ORDER_PATH, AUTO_PATH, FILES_PATH, CHECK_PATH, TRANSCRIBE_PATH].includes(trim(p)) || PER_PROVIDER.test(trim(p)),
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
        const id = PER_PROVIDER.exec(trim(pathname))?.[2];
        if (route === "DELETE key" && id === RETIRED_PROVIDER.id) return Response.json({ removed: await d.vault.remove(RETIRED_PROVIDER.keyName) });
        if (PROVIDER_ROUTES.has(route) && !isProviderId(id)) return fail(STATUS.notFound, `unknown speech provider: use one of ${providerIds().join(", ")}`);
        const who = id as SpeechProviderId; // checked above for the routes that use it
        const keyName = PROVIDER_ROUTES.has(route) ? SPEECH_PROVIDERS[who].keyName : null;
        if ((route === "PUT key" || route === "DELETE key") && keyName === null) return fail(STATUS.badRequest, HERE_NO_KEY);
        if (route === "PUT address" && who === "local") return fail(STATUS.badRequest, HERE_NO_ADDRESS);
        if (route === "DELETE key") return Response.json({ removed: await d.vault.remove(keyName!) });
        const body = checked.body ?? {};
        if (!isObject(body)) return fail(STATUS.badRequest, "body must be a JSON object");
        if (route === "PUT key") return await putKey(who, keyName!, body);
        if (route === "PUT address") return await putAddress(who, db, body);
        if (route === "POST test") return await testProvider(who, body);
        if (route === "POST files") return await postFiles(body);
        if (route === "PUT auto") return await putAuto(db, body);
        return await putOrder(db, body);
      } catch (err) {
        return errorResponse(err, `${req.method} ${trim(pathname)}`);
      }
    },
  };
}

export const speechModule: ApiModule = makeSpeechModule();
