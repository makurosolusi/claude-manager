import { hostCall, type CallOptions } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { ownerOnly } from "../policy/policy.owner.ts";
import { readDashboardKey } from "../telegram/telegram.dashkey.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { fail, STATUS, trim } from "./policy.api.ts";
import { hostFailure, localOnly, ownerPlace } from "./telegram.api.guard.ts";
import { checkWrite } from "./write.guard.ts";

// Settings › Telegram › Remotes: give the registered remotes the send-only link to the owner's bot, or take it back. The
// host runs the ssh calls (the token never reaches this process); every route is the owner's alone, from this computer or
// their own ssh tunnel, with this boot's dashboard key (H3).
//   POST /api/telegram/remotes/link   { nodes?: string[] } -> { results }
//   POST /api/telegram/remotes/unlink { nodes?: string[] } -> { results }

export const REMOTES_LINK_PATH = "/api/telegram/remotes/link";
export const REMOTES_UNLINK_PATH = "/api/telegram/remotes/unlink";
const VERB: Record<string, "telegram.nodes.link" | "telegram.nodes.unlink"> = { [REMOTES_LINK_PATH]: "telegram.nodes.link", [REMOTES_UNLINK_PATH]: "telegram.nodes.unlink" };
/** Most remote names one request may name. */
const NODES_MAX = 100;
const NOT_ALLOWED = 405;

/** One host verb; injectable so tests need no socket. */
export type RemotesHostCaller = (req: HostCall, opts?: CallOptions) => Promise<unknown>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nodesOf = (v: unknown): string[] | undefined | null =>
  v === undefined ? undefined : Array.isArray(v) && v.length <= NODES_MAX && v.every((n) => typeof n === "string") ? (v as string[]) : null;

/** The module, with the host caller and the dashboard key injectable for tests. */
export function makeTelegramRemotesModule(call: RemotesHostCaller, readKey: () => Promise<string | null> = readDashboardKey): ApiModule {
  return {
    matches: (p) => VERB[trim(p)] !== undefined,
    isWrite: (method, p) => method === "POST" && VERB[trim(p)] !== undefined,
    read: (_db, url) => fail(NOT_ALLOWED, `${trim(url.pathname)} takes POST only`),
    async write(req, _db, pathname, session, port) {
      const verb = VERB[trim(pathname)];
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: verb !== undefined && req.method === "POST" });
      if (!checked.ok) return checked.res;
      try {
        ownerOnly(callerOfRequest(req), "give the remotes the Telegram link (it carries the bot token)");
        if (!ownerPlace(req, port)) return localOnly();
        const body = checked.body ?? {};
        if (!isObject(body)) return fail(STATUS.badRequest, "body must be a JSON object");
        const nodes = nodesOf(body.nodes);
        if (nodes === null) return fail(STATUS.badRequest, `nodes: a list of up to ${NODES_MAX} remote names`);
        const key = await readKey();
        const args = { ...(nodes ? { nodes } : {}), ...(key ? { key } : {}) };
        // The host call waits the verb's own timeout (HOST_VERB_TIMEOUT_MS: one ssh round per remote, in parallel).
        return Response.json(await call({ verb: verb!, args } as HostCall), { headers: { "Cache-Control": "no-store" } });
      } catch (err) {
        return hostFailure(err, `${req.method} ${trim(pathname)}`);
      }
    },
  };
}

export const telegramRemotesModule: ApiModule = makeTelegramRemotesModule((req, opts) => hostCall(req, opts));
