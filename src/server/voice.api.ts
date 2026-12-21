import type { Database } from "bun:sqlite";
import { loadConfig } from "../config/config.store.ts";
import { HostCallError, HostDownError, hostCall, type CallOptions } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { voiceSettings, type VoiceSettings } from "../voice/voice.config.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { fail, STATUS, trim } from "./policy.api.ts";
import { hostFailure, localOnly, OWNER_PAGE, ownerPlace } from "./telegram.api.guard.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// Settings › Notifications › Manager voice. Owner only, from this computer or the owner's own ssh tunnel; an agent caller gets 409.
//   GET  /api/voice            { settings, status | null, hostDown? }   (status is null while the host is down or does not know voice yet)
//   PUT  /api/voice/settings   { key, value } -> { settings }            (only the voice.* keys below)
//   POST /api/voice/test       { where? } -> { ok, ms }                  (speaks one fixed sentence)
//   POST /api/voice/seen       { visible, audio, input? } -> { ok }      (this tab is visible, sound can play in it, and `input`: the owner just clicked or typed; a heartbeat sends false)
//   GET  /api/voice/clip/:id   -> audio/mpeg | 404                       (a spoken update the host announced; no-store)

export const VOICE_PATH = "/api/voice";
const SETTINGS_PATH = "/api/voice/settings";
const TEST_PATH = "/api/voice/test";
const SEEN_PATH = "/api/voice/seen";
/** One synthesized sentence plus playback; longer than the usual host call. */
export const VOICE_TEST_TIMEOUT_MS = 40_000;
/** GET /api/voice/clip/:id; the id is a short token of letters, digits, _ and -. */
const CLIP = /^\/api\/voice\/clip\/([\w-]{1,64})$/;
const VOICE_WAITING = "Manager voice starts after the next update";
const UNAVAILABLE = 503;
const NOT_SERVED = 501;
const BAD_REQUEST = 400;

/** The voice.* keys PUT /api/voice/settings writes (without the prefix). */
export const VOICE_SETTING_KEYS = ["enabled", "where", "awayMin", "maxPerHour", "baseUrl", "model", "voice", "lang"] as const;
/** GET /api/voice; `status` is the host's `voice.status` answer, passed through. */
export interface VoiceView { settings: VoiceSettings; status: unknown; hostDown?: true }

export type VoiceHostCaller = (req: HostCall, opts?: CallOptions) => Promise<unknown>;
export type VoiceSettingWriter = (key: string, value: unknown, db: Database) => Promise<void>;

type Route = "PUT settings" | "POST test" | "POST seen";
const ROUTES: Record<string, Route> = { [SETTINGS_PATH]: "PUT settings", [TEST_PATH]: "POST test", [SEEN_PATH]: "POST seen" };
const routeOf = (method: string, p: string): Route | undefined => {
  const r = ROUTES[trim(p)];
  return r?.startsWith(`${method} `) ? r : undefined;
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
export function makeVoiceModule(call: VoiceHostCaller, write: VoiceSettingWriter = writeSetting): ApiModule {
  const verb = (v: string, args: Record<string, unknown> = {}, opts?: CallOptions) => call({ verb: v, args } as unknown as HostCall, opts);

  async function settings(db: Database, body: Record<string, unknown>): Promise<Response> {
    const key = body.key;
    if (typeof key !== "string" || !(VOICE_SETTING_KEYS as readonly string[]).includes(key)) return fail(STATUS.badRequest, `key: use one of ${VOICE_SETTING_KEYS.join(", ")}`);
    if (!("value" in body)) return fail(STATUS.badRequest, `${key}: send { key, value }`);
    await write(key, body.value, db);
    return Response.json({ settings: await currentSettings() });
  }

  async function test(body: Record<string, unknown>): Promise<Response> {
    const where = body.where;
    if (where !== undefined && where !== "computer" && where !== "browser" && where !== "telegram") return fail(STATUS.badRequest, "where: expected computer, browser or telegram");
    try {
      return Response.json(await verb("voice.test", where ? { where } : {}, { timeoutMs: VOICE_TEST_TIMEOUT_MS }));
    } catch (err) {
      if (unknownVerb(err)) return fail(UNAVAILABLE, VOICE_WAITING);
      throw err;
    }
  }

  /** A host that is down or too old is no reason to bother the page: the dashboard just keeps sending. */
  async function seen(body: Record<string, unknown>): Promise<Response> {
    if (typeof body.visible !== "boolean" || typeof body.audio !== "boolean") return fail(STATUS.badRequest, "send { visible, audio } as true or false");
    if (body.input !== undefined && typeof body.input !== "boolean") return fail(STATUS.badRequest, "input: expected true or false");
    try {
      // `input` is sent as given; the host reads a missing one as true (a real click or key), so the page always sends it.
      await verb("voice.seen", { visible: body.visible, audio: body.audio, ...(body.input === undefined ? {} : { input: body.input }) });
      return Response.json({ ok: true });
    } catch (err) {
      if (err instanceof HostDownError || unknownVerb(err)) return Response.json({ ok: false });
      throw err;
    }
  }

  /** One spoken clip for the page to play: the host answers it as base64, or null once it is gone. */
  async function clip(id: string): Promise<Response> {
    try {
      const b64 = await verb("voice.clip", { id });
      if (typeof b64 !== "string" || b64 === "") return fail(STATUS.notFound, "That clip is gone");
      return new Response(Buffer.from(b64, "base64"), { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
    } catch (err) {
      if (err instanceof HostDownError || unknownVerb(err)) return fail(STATUS.notFound, VOICE_WAITING);
      return hostFailure(err, `GET ${VOICE_PATH}/clip`);
    }
  }

  return {
    matches: (p) => trim(p) === VOICE_PATH || ROUTES[trim(p)] !== undefined || CLIP.test(trim(p)),
    isWrite: (method, p) => routeOf(method, p) !== undefined,
    async read(_db, url, req, session, port) {
      const clipId = CLIP.exec(trim(url.pathname))?.[1];
      if (trim(url.pathname) !== VOICE_PATH && !clipId) return fail(STATUS.notFound, `unknown endpoint ${trim(url.pathname)}`);
      const denied = checkRead(req, session);
      if (denied) return denied;
      if (callerOfRequest(req!)?.agent) return fail(STATUS.conflict, "Only the owner can do this: read the Manager voice settings. Ask them.");
      if (port === undefined || !ownerPlace(req!, port)) return localOnly();
      if (clipId) return clip(clipId);
      const view = await currentSettings();
      try {
        return Response.json({ settings: view, status: await verb("voice.status") } satisfies VoiceView, { headers: { "Cache-Control": "no-store" } });
      } catch (err) {
        if (err instanceof HostDownError || unknownVerb(err)) return Response.json({ settings: view, status: null, hostDown: true } satisfies VoiceView);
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
        if (route === "PUT settings") return await settings(db, body);
        if (route === "POST test") return await test(body);
        return await seen(body);
      } catch (err) {
        return hostFailure(err, `${req.method} ${trim(pathname)}`);
      }
    },
  };
}

export const voiceModule: ApiModule = makeVoiceModule((req, opts) => hostCall(req, opts));
