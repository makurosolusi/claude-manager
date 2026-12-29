import type { Database } from "bun:sqlite";
import { loadConfig } from "../config/config.store.ts";
import { HostCallError, HostDownError, hostCall, type CallOptions } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { isTokenShape } from "../feedback/feedback.tokens.ts";
import { readVaultValue } from "../feedback/feedback.vault.ts";
import { removeSecret, storeSecret } from "../secrets/secrets.store.ts";
import { speechSettings } from "../speech/speech.config.ts";
import { systemMacVoice } from "../speech/speech.mac.ts";
import { anySpeakKey } from "../speech/speech.speak.ts";
import { TTS_TOKEN_SECRET, voiceSettings, type VoiceSettings } from "../voice/voice.config.ts";
import { pageId } from "../voice/voice.page.ts";
import { audioType } from "../voice/voice.tts.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { fail, STATUS, trim } from "./policy.api.ts";
import { hostFailure, localOnly, OWNER_PAGE, ownerPlace } from "./telegram.api.guard.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// Settings › Voice › Manager voice. Owner only, from this computer or the owner's own ssh tunnel; an agent caller gets 409.
//   GET  /api/voice            { settings, keySaved, speakReady, status | null, hostDown? | hostOld? }   (status is null: hostDown = host stopped, hostOld = host does not know voice yet)
//                              status.timing: the last spoken reply turns' speed (voice.timing.ts), shown as Response speed
//   PUT  /api/voice/key        { token } -> { saved }                    (the speech server key into the secret vault; never echoed)
//   DELETE /api/voice/key      -> { removed }
//   PUT  /api/voice/settings  { key, value } -> { settings }            (only the voice.* keys below)
//   POST /api/voice/test       { where? } -> { ok, ms, error?, kind?, id? }         (speaks one fixed sentence; where "here" answers a clip id for this tab)
//   POST /api/voice/preview    { voice } -> { ok, ms, error?, kind?, id? }          (a short sample of one voice as a clip id; not counted toward the hourly cap)
//   POST /api/voice/seen       { visible, audio, input?, page?, talk?, gone? } -> { ok }  (this tab is visible, sound can play in it, and `input`: the owner just clicked or typed; a heartbeat sends false)
//   POST /api/voice/stop       {} -> { ok, stopped }                      (the owner cut a spoken reply short: the host stops making it, this computer stops playing, every tab gets a stop frame)
//   GET  /api/voice/replies    -> { state | null, hostDown? | hostOld? }        (voice replies on or off per conversation; state is the host's `voice.replies` answer)
//   PUT  /api/voice/replies    { scope: "web" | "telegram", managerId?, on } -> { state }   (managerId is required for web; the host decides if turning on is allowed)
//   GET  /api/voice/clip/:id?page= -> audio (mpeg|wav) | 404                 (a spoken update the host announced; 404 also when another page reads it; no-store)

export const VOICE_PATH = "/api/voice";
const SETTINGS_PATH = "/api/voice/settings";
const TEST_PATH = "/api/voice/test";
const PREVIEW_PATH = "/api/voice/preview";
const SEEN_PATH = "/api/voice/seen";
const STOP_PATH = "/api/voice/stop";
const KEY_PATH = "/api/voice/key";
const REPLIES_PATH = "/api/voice/replies";
/** One synthesized sentence plus playback; longer than the usual host call. */
export const VOICE_TEST_TIMEOUT_MS = 40_000;
/** GET /api/voice/clip/:id; the id is a short token of letters, digits, _ and -. */
const CLIP = /^\/api\/voice\/clip\/([\w-]{1,64})$/;
const VOICE_WAITING = "Manager voice starts after the next update";
const UNAVAILABLE = 503;
const NOT_SERVED = 501;
const BAD_REQUEST = 400;

/** The voice.* keys PUT /api/voice/settings writes (without the prefix). */
export const VOICE_SETTING_KEYS = ["enabled", "where", "awayMin", "maxPerHour", "whenPresent", "baseUrl", "model", "voice", "lang"] as const;
/** GET /api/voice; `status` is the host's `voice.status` answer, passed through. `speakReady`: some speaking provider (speech.speak) has a key. */
export interface VoiceView { settings: VoiceSettings; status: unknown; keySaved: boolean; speakReady: boolean; hostDown?: true; hostOld?: true }

export type VoiceHostCaller = (req: HostCall, opts?: CallOptions) => Promise<unknown>;
export type VoiceSettingWriter = (key: string, value: unknown, db: Database) => Promise<void>;

type Route = "PUT settings" | "POST test" | "POST preview" | "POST seen" | "POST stop" | "PUT key" | "DELETE key" | "PUT replies";
const ROUTES: Record<string, Route[]> = { [REPLIES_PATH]: ["PUT replies"],[SETTINGS_PATH]: ["PUT settings"], [TEST_PATH]: ["POST test"], [PREVIEW_PATH]: ["POST preview"], [SEEN_PATH]: ["POST seen"], [STOP_PATH]: ["POST stop"], [KEY_PATH]: ["PUT key", "DELETE key"] };
const VOICE_NAME_MAX = 64;
const routeOf = (method: string, p: string): Route | undefined => ROUTES[trim(p)]?.find((r) => r.startsWith(`${method} `));

/** The speech server key in the secret vault (name `tts-token`); the engine re-reads it on every speak, so a change needs no restart. */
/** `speaks`: something can speak, as the host decides it (a key of a speech.speak provider, or the Mac's voice); missing means only the speech server key counts. */
export interface VoiceKeyVault { has: () => Promise<boolean>; put: (key: string) => Promise<void>; remove: () => Promise<boolean>; speaks?: () => Promise<boolean> }
const vaultKey: VoiceKeyVault = {
  has: async () => (await readVaultValue(TTS_TOKEN_SECRET)) !== null,
  speaks: async () => {
    if (systemMacVoice() !== null) return true;
    const c = await loadConfig();
    return (await anySpeakKey(speechSettings(c).speak, readVaultValue, c)) !== null;
  },
  put: (key) => storeSecret(TTS_TOKEN_SECRET, key, { note: "manager voice speech server key" }),
  remove: () => removeSecret(TTS_TOKEN_SECRET),
};
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** A host that predates voice answers 400 `unknown verb` (or 501). */
const unknownVerb = (err: unknown) => err instanceof HostCallError && (err.status === NOT_SERVED || (err.status === BAD_REQUEST && /unknown verb/.test(err.message)));

const currentSettings = async (): Promise<VoiceSettings> => voiceSettings(await loadConfig());

const writeSetting: VoiceSettingWriter = async (key, value, db) => {
  const { changeSetting } = await import("../control/config.change.ts"); // lazy, same import cycle as telegram.api.ts
  await changeSetting(`voice.${key}`, { value }, { db, caller: OWNER_PAGE, dryRun: false });
};

/** The module, with the host caller and the config writer injectable for tests. */
export function makeVoiceModule(call: VoiceHostCaller, write: VoiceSettingWriter = writeSetting, vault: VoiceKeyVault = vaultKey): ApiModule {
  const verb = (v: string, args: Record<string, unknown> = {}, opts?: CallOptions) => call({ verb: v, args } as unknown as HostCall, opts);

  async function settings(db: Database, body: Record<string, unknown>): Promise<Response> {
    const key = body.key;
    if (typeof key !== "string" || !(VOICE_SETTING_KEYS as readonly string[]).includes(key)) return fail(STATUS.badRequest, `key: use one of ${VOICE_SETTING_KEYS.join(", ")}`);
    if (!("value" in body)) return fail(STATUS.badRequest, `${key}: send { key, value }`);
    await write(key, body.value, db);
    return Response.json({ settings: await currentSettings() });
  }

  /** Stores the pasted key; the answer and every error leave the value out. */
  async function putKey(body: Record<string, unknown>): Promise<Response> {
    const key = typeof body.token === "string" ? body.token.trim() : "";
    if (!isTokenShape(key)) return fail(STATUS.badRequest, "That does not look like a speech server key: 16 or more letters, digits or . _ ~ + / = - with no spaces");
    await vault.put(key);
    return Response.json({ saved: true });
  }

  async function test(body: Record<string, unknown>): Promise<Response> {
    const where = body.where;
    if (where !== undefined && where !== "computer" && where !== "browser" && where !== "here") return fail(STATUS.badRequest, "where: expected computer, browser or here");
    try {
      return Response.json(await verb("voice.test", where ? { where } : {}, { timeoutMs: VOICE_TEST_TIMEOUT_MS }));
    } catch (err) {
      if (unknownVerb(err)) return fail(UNAVAILABLE, VOICE_WAITING);
      throw err;
    }
  }

  async function preview(body: Record<string, unknown>): Promise<Response> {
    const voice = typeof body.voice === "string" ? body.voice.trim() : "";
    if (!voice || voice.length > VOICE_NAME_MAX) return fail(STATUS.badRequest, "voice: send the voice name to preview");
    try {
      return Response.json(await verb("voice.preview", { voice }, { timeoutMs: VOICE_TEST_TIMEOUT_MS }));
    } catch (err) {
      if (unknownVerb(err)) return fail(UNAVAILABLE, VOICE_WAITING);
      throw err;
    }
  }

  /** The owner cut a spoken reply short in a tab: the host stops the rest of it everywhere. A host that is down or too old: `ok: false`. */
  async function stop(): Promise<Response> {
    try {
      const r = (await verb("voice.stop", {})) as { stopped?: unknown } | null;
      return Response.json({ ok: true, stopped: r?.stopped === true });
    } catch (err) {
      if (err instanceof HostDownError || unknownVerb(err)) return Response.json({ ok: false, stopped: false });
      throw err;
    }
  }

  /** A host that is down or too old is no reason to bother the page: the dashboard just keeps sending. */
  async function seen(body: Record<string, unknown>): Promise<Response> {
    if (typeof body.visible !== "boolean" || typeof body.audio !== "boolean") return fail(STATUS.badRequest, "send { visible, audio } as true or false");
    if (body.input !== undefined && typeof body.input !== "boolean") return fail(STATUS.badRequest, "input: expected true or false");
    try {
      // `input` is sent as given; the host reads a missing one as true (a real click or key), so the page always sends it.
      const page = pageId(body.page);
      const who = page ? { page, talk: body.talk === true, gone: body.gone === true } : {};
      await verb("voice.seen", { visible: body.visible, audio: body.audio, ...(body.input === undefined ? {} : { input: body.input }), ...who });
      return Response.json({ ok: true });
    } catch (err) {
      if (err instanceof HostDownError || unknownVerb(err)) return Response.json({ ok: false });
      throw err;
    }
  }

  /** The host's voice-replies state; a stopped or older host gives `state: null` so the page just hides its chip. */
  async function repliesState(): Promise<Response> {
    try {
      return Response.json({ state: await verb("voice.replies") }, { headers: { "Cache-Control": "no-store" } });
    } catch (err) {
      if (err instanceof HostDownError) return Response.json({ state: null, hostDown: true });
      if (unknownVerb(err)) return Response.json({ state: null, hostOld: true });
      return hostFailure(err, `GET ${REPLIES_PATH}`);
    }
  }

  async function setReplies(body: Record<string, unknown>): Promise<Response> {
    const { scope, managerId, on } = body;
    if (scope !== "web" && scope !== "telegram") return fail(STATUS.badRequest, "scope: expected web or telegram");
    if (typeof on !== "boolean") return fail(STATUS.badRequest, "on: expected true or false");
    if (scope === "web" && (typeof managerId !== "string" || managerId === "")) return fail(STATUS.badRequest, "managerId: send the manager for a web conversation");
    try {
      return Response.json({ state: await verb("voice.replies", { scope, on, by: "owner", ...(scope === "web" ? { managerId } : {}) }) });
    } catch (err) {
      if (unknownVerb(err)) return fail(UNAVAILABLE, VOICE_WAITING);
      throw err;
    }
  }

  /** One spoken clip for the page to play: the host answers it as base64, or null once it is gone. */
  async function clip(id: string, asking: string | null): Promise<Response> {
    try {
      const page = pageId(asking);
      const b64 = await verb("voice.clip", { id, ...(page ? { page } : {}) });
      if (typeof b64 !== "string" || b64 === "") return fail(STATUS.notFound, "That clip is gone");
      const audio = Buffer.from(b64, "base64");
      return new Response(audio, { headers: { "Content-Type": audioType(audio), "Cache-Control": "no-store" } });
    } catch (err) {
      if (err instanceof HostDownError || unknownVerb(err)) return fail(STATUS.notFound, VOICE_WAITING);
      return hostFailure(err, `GET ${VOICE_PATH}/clip`);
    }
  }

  return {
    matches: (p) => trim(p) === VOICE_PATH || trim(p) === REPLIES_PATH || ROUTES[trim(p)] !== undefined || CLIP.test(trim(p)),
    isWrite: (method, p) => routeOf(method, p) !== undefined,
    async read(_db, url, req, session, port) {
      const clipId = CLIP.exec(trim(url.pathname))?.[1];
      const replies = trim(url.pathname) === REPLIES_PATH;
      if (trim(url.pathname) !== VOICE_PATH && !clipId && !replies) return fail(STATUS.notFound, `unknown endpoint ${trim(url.pathname)}`);
      const denied = checkRead(req, session);
      if (denied) return denied;
      if (callerOfRequest(req!)?.agent) return fail(STATUS.conflict, "Only the owner can do this: read the Manager voice settings. Ask them.");
      if (port === undefined || !ownerPlace(req!, port)) return localOnly();
      if (clipId) return clip(clipId, url.searchParams.get("page"));
      if (replies) return repliesState();
      const view = await currentSettings();
      const keySaved = await vault.has().catch(() => false);
      const speakReady = vault.speaks ? await vault.speaks().catch(() => keySaved) : keySaved;
      try {
        return Response.json({ settings: view, keySaved, speakReady, status: await verb("voice.status") } satisfies VoiceView, { headers: { "Cache-Control": "no-store" } });
      } catch (err) {
        if (err instanceof HostDownError) return Response.json({ settings: view, keySaved, speakReady, status: null, hostDown: true } satisfies VoiceView);
        if (unknownVerb(err)) return Response.json({ settings: view, keySaved, speakReady, status: null, hostOld: true } satisfies VoiceView);
        return hostFailure(err, `GET ${VOICE_PATH}`);
      }
    },
    async write(req, db, pathname, session, port) {
      const route = routeOf(req.method, pathname);
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: route !== undefined });
      if (!checked.ok) return checked.res;
      try {
        ownerOnly(callerOfRequest(req), "change the Manager voice settings");
        if (!ownerPlace(req, port)) return localOnly();
        const body = checked.body ?? {};
        if (!isObject(body)) return fail(STATUS.badRequest, "body must be a JSON object");
        if (route === "PUT key") return await putKey(body);
        if (route === "DELETE key") return Response.json({ removed: await vault.remove() });
        if (route === "PUT settings") return await settings(db, body);
        if (route === "PUT replies") return await setReplies(body);
        if (route === "POST test") return await test(body);
        if (route === "POST preview") return await preview(body);
        if (route === "POST stop") return await stop();
        return await seen(body);
      } catch (err) {
        return hostFailure(err, `${req.method} ${trim(pathname)}`);
      }
    },
  };
}

export const voiceModule: ApiModule = makeVoiceModule((req, opts) => hostCall(req, opts));
