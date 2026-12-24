import type { Database } from "bun:sqlite";
import { loadConfig } from "../config/config.store.ts";
import { HostDownError, hostCall, type CallOptions } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { telegramSettings } from "../telegram/telegram.config.ts";
import { NODE_LINK_TIMEOUT_MS } from "../telegram/telegram.nodes.link.ts";
import type { TelegramSettings } from "../telegram/telegram.types.ts";
import type { TelegramStatus } from "../telegram/telegram.verbs.types.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { fail, STATUS, trim } from "./policy.api.ts";
import { auditCloseApps, closeAppsLocalOnly, hostFailure, localOnly, mayWriteCloseApps, OWNER_PAGE, ownerPlace, TELEGRAM_CALL_TIMEOUT_MS } from "./telegram.api.guard.ts";
import { cleanTokenPaste, tokenSeenInPrompts } from "./telegram.leak.ts";
import { readDashboardKey } from "../telegram/telegram.dashkey.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// Settings › Telegram (the owner channel). Every route is the owner's alone: an agent caller gets 409, and only this computer
// or the owner's own ssh tunnel may use it (a phone or LAN browser may not). Pairing and token changes are dashboard-only (H3, M11).
//   GET    /api/telegram               { status | null, hostDown?, settings }  (the wizard resumes from this)
//   PUT    /api/telegram/token         { token }  -> { bot, leaked }; the token goes in, never out, and is never logged
//   DELETE /api/telegram/token         -> { removed }
//   POST   /api/telegram/pair | /pair/confirm { userId } | /unpair -> status;  POST /api/telegram/test -> { messageId }
//   POST   /api/telegram/afk           { on } -> status;  PUT /api/telegram/settings { key, value } -> { settings }
//   PUT    /api/telegram/close-apps    { on } -> status  (only the page on this very computer; every try is audited)

export const TELEGRAM_PATH = "/api/telegram";
const TOKEN_PATH = "/api/telegram/token";
const PAIR_PATH = "/api/telegram/pair";
const PAIR_CONFIRM_PATH = "/api/telegram/pair/confirm";
const UNPAIR_PATH = "/api/telegram/unpair";
const TEST_PATH = "/api/telegram/test";
const AFK_PATH = "/api/telegram/afk";
const SETTINGS_PATH = "/api/telegram/settings";
const CLOSE_APPS_PATH = "/api/telegram/close-apps";
/** Unpair and token changes also unlink the remotes over ssh (in parallel, one round each). */
const UNLINKING_TIMEOUT_MS = TELEGRAM_CALL_TIMEOUT_MS + NODE_LINK_TIMEOUT_MS;

/** GET /api/telegram. `status` is null while the host is down; settings come from config.json either way. */
export interface TelegramView { status: TelegramStatus | null; hostDown?: true; settings: TelegramSettings }
/** The `telegram.*` keys PUT /api/telegram/settings writes (without the prefix). */
export const TELEGRAM_SETTING_KEYS = ["enabled", "kinds", "quietHours", "summaryEveryMin", "managerId", "screenshots", "screenshotDirs", "screenshotDefaults", "reminders", "morning"] as const satisfies readonly (keyof TelegramSettings)[];

/** One host verb; injectable so tests need no socket. */
export type TelegramHostCaller = (req: HostCall, opts?: CallOptions) => Promise<unknown>;

type Route = "PUT token" | "DELETE token" | "POST pair" | "POST confirm" | "POST unpair" | "POST test" | "POST afk" | "PUT settings" | "PUT close-apps";
const ROUTES: Record<string, Route[]> = {
  [TOKEN_PATH]: ["PUT token", "DELETE token"], [PAIR_PATH]: ["POST pair"], [PAIR_CONFIRM_PATH]: ["POST confirm"], [UNPAIR_PATH]: ["POST unpair"],
  [TEST_PATH]: ["POST test"], [AFK_PATH]: ["POST afk"], [SETTINGS_PATH]: ["PUT settings"], [CLOSE_APPS_PATH]: ["PUT close-apps"],
};
const routeOf = (method: string, p: string): Route | undefined => ROUTES[trim(p)]?.find((r) => r.startsWith(`${method} `));
const isWrite = (method: string, p: string) => routeOf(method, p) !== undefined;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Kept here for the feedback and Claude routes that import it from this module. */
export { ownerPlace };

/** The module, with the host caller injectable for tests. */
export function makeTelegramModule(call: TelegramHostCaller, readKey: () => Promise<string | null> = readDashboardKey): ApiModule {
  /** Every verb carries this boot's dashboard key (H3): the host refuses pairing and token changes without it. */
  const verb = async (v: HostCall["verb"], args: Record<string, unknown> = {}, opts?: CallOptions) => {
    const key = await readKey();
    return call({ verb: v, args: { ...args, ...(key ? { key } : {}) } } as HostCall, opts);
  };

  async function token(req: Request, db: Database, body: Record<string, unknown>): Promise<Response> {
    if (req.method === "DELETE") return Response.json(await verb("telegram.token.remove", {}, { timeoutMs: UNLINKING_TIMEOUT_MS }));
    if (typeof body.token !== "string") return fail(STATUS.badRequest, "token: required");
    const clean = cleanTokenPaste(body.token);
    if (!clean) return Response.json({ error: "That does not look like a bot token (digits, a colon, then 35 letters, digits, _ or -)", code: "token-format" }, { status: STATUS.badRequest });
    const leaked = tokenSeenInPrompts(db, clean);
    try {
      const r = (await verb("telegram.token.set", { token: clean }, { timeoutMs: UNLINKING_TIMEOUT_MS })) as { bot: unknown; remotes?: unknown };
      return Response.json({ bot: r.bot, leaked, ...(r.remotes ? { remotes: r.remotes } : {}) });
    } catch (err) {
      return hostFailure(err, `PUT ${TOKEN_PATH}`, clean);
    }
  }

  async function settings(db: Database, body: Record<string, unknown>): Promise<Response> {
    const key = body.key;
    if (typeof key !== "string" || !(TELEGRAM_SETTING_KEYS as readonly string[]).includes(key)) return fail(STATUS.badRequest, `key: use one of ${TELEGRAM_SETTING_KEYS.join(", ")}`);
    if (!("value" in body)) return fail(STATUS.badRequest, `${key}: send { key, value }`);
    const { changeSetting } = await import("../control/config.change.ts"); // lazy, same import cycle as config.api.ts
    await changeSetting(`telegram.${key}`, { value: body.value }, { db, caller: OWNER_PAGE, dryRun: false });
    return Response.json({ settings: telegramSettings(await loadConfig()) });
  }

  async function run(route: Route, req: Request, db: Database, body: Record<string, unknown>): Promise<Response> {
    switch (route) {
      case "PUT token": case "DELETE token": return token(req, db, body);
      case "PUT settings": return settings(db, body);
      case "PUT close-apps": {
        if (typeof body.on !== "boolean") return fail(STATUS.badRequest, "on: expected true or false");
        const status = await verb("telegram.closeApps.set", { on: body.on });
        auditCloseApps(OWNER_PAGE, `changed:telegram.closeApps=${body.on ? "on" : "off"}`, "allow");
        return Response.json(status);
      }
      case "POST pair": return Response.json(await verb("telegram.pair", {}, { timeoutMs: TELEGRAM_CALL_TIMEOUT_MS }));
      case "POST confirm":
        // The candidate the owner saw: the host refuses when another one has replaced it meanwhile.
        if (typeof body.userId !== "number" || !Number.isSafeInteger(body.userId)) return fail(STATUS.badRequest, "userId: the candidate's Telegram user id is required");
        return Response.json(await verb("telegram.pair.confirm", { userId: body.userId }, { timeoutMs: TELEGRAM_CALL_TIMEOUT_MS }));
      case "POST unpair": return Response.json(await verb("telegram.unpair", {}, { timeoutMs: UNLINKING_TIMEOUT_MS }));
      case "POST test": return Response.json(await verb("telegram.test", {}, { timeoutMs: TELEGRAM_CALL_TIMEOUT_MS }));
      case "POST afk":
        if (typeof body.on !== "boolean") return fail(STATUS.badRequest, "on: expected true or false");
        return Response.json(await verb("telegram.afk", { on: body.on }));
    }
  }

  return {
    matches: (p) => trim(p) === TELEGRAM_PATH || ROUTES[trim(p)] !== undefined,
    isWrite,
    async read(_db, url, req, session, port) {
      if (trim(url.pathname) !== TELEGRAM_PATH) return fail(STATUS.notFound, `unknown endpoint ${trim(url.pathname)}`);
      const denied = checkRead(req, session);
      if (denied) return denied;
      if (callerOfRequest(req!)?.agent) return fail(STATUS.conflict, "Only the owner can do this: read the Telegram settings (they hold the pairing link). Ask them.");
      if (port === undefined || !ownerPlace(req!, port)) return localOnly();
      const settings = telegramSettings(await loadConfig());
      try {
        return Response.json({ status: (await verb("telegram.status")) as TelegramStatus, settings } satisfies TelegramView, { headers: { "Cache-Control": "no-store" } });
      } catch (err) {
        if (err instanceof HostDownError) return Response.json({ status: null, hostDown: true, settings } satisfies TelegramView);
        return hostFailure(err, `GET ${TELEGRAM_PATH}`);
      }
    },
    async write(req, db, pathname, session, port) {
      const route = routeOf(req.method, pathname);
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: route !== undefined });
      const caller = callerOfRequest(req);
      // Every refusal of the close-apps switch is on record, whoever tried.
      const refusedSwitch = () => auditCloseApps(caller ?? { agent: false, id: null, by: "dashboard (not this computer)" }, "refused-change:telegram.closeApps", "error");
      if (!checked.ok) {
        if (route === "PUT close-apps") refusedSwitch();
        return checked.res;
      }
      try {
        const body = checked.body ?? {};
        if (route === "PUT close-apps" && !mayWriteCloseApps(req, port)) {
          refusedSwitch();
          if (!caller?.agent) return closeAppsLocalOnly();
        }
        ownerOnly(caller, "change the Telegram channel (token, pairing, settings)");
        if (!ownerPlace(req, port)) return localOnly();
        if (!isObject(body)) return fail(STATUS.badRequest, "body must be a JSON object");
        return await run(route!, req, db, body);
      } catch (err) {
        return hostFailure(err, `${req.method} ${trim(pathname)}`);
      }
    },
  };
}

export const telegramModule: ApiModule = makeTelegramModule((req, opts) => hostCall(req, opts));
