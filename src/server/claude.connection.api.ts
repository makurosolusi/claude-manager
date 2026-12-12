import type { Database } from "bun:sqlite";
import { testConnection, TestThrottledError, type TestInput } from "../claude/connection.check.ts";
import { loadList, StaleConnectionError, writeList } from "../claude/connection.store.ts";
import { HISTORY_DEFAULT_LIMIT, readHistory } from "../claude/connections.history.ts";
import { importSettingsEnv } from "../claude/connections.import.ts";
import { listFromInput } from "../claude/connections.input.ts";
import { findEntry, ownerPick } from "../claude/connections.use.ts";
import type { ConnectionsInput } from "../claude/connections.types.ts";
import { backupsView, connectionsView, restoreBackup } from "../claude/connections.view.ts";
import type { ConnUsedBy } from "../claude/connections.types.ts";
import { hostCall, HostDownError } from "../host/host.client.ts";
import type { HostCall } from "../host/host.types.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { checkWrite } from "./write.guard.ts";

// The owner's connection list. GET /api/claude/connections[?cwd=] (fingerprints, health, expiry, usedBy, quota "unknown"),
// PUT it (the whole list, If-Match; a token undefined keeps the saved one), POST /test {id}, GET /backups, POST /restore {id},
// POST /import-env {scope, cwd?}, POST /use {id} (Switch now), GET /history?limit=. Tokens go in, never out. Every write and the backups and history
// reads are the owner's: an agent caller gets 403 (and ops.catalog keeps the writes dashboard-only).

export const CONNECTIONS_PATH = "/api/claude/connections";
const TEST = `${CONNECTIONS_PATH}/test`;
const BACKUPS = `${CONNECTIONS_PATH}/backups`;
const RESTORE = `${CONNECTIONS_PATH}/restore`;
const IMPORT_ENV = `${CONNECTIONS_PATH}/import-env`;
const HISTORY = `${CONNECTIONS_PATH}/history`;
const USE = `${CONNECTIONS_PATH}/use`;
const PATHS = [CONNECTIONS_PATH, TEST, BACKUPS, RESTORE, IMPORT_ENV, HISTORY, USE];
const POSTS = [TEST, RESTORE, IMPORT_ENV, USE];
const FORBIDDEN = 403;
export const AGENT_REFUSED = "claude-manager: the Claude connection list is the owner's (API tokens for every chat on this host). Ask the owner to change it in Settings › Claude › Connections.";
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const refuseAgent = (req: Request | undefined) => (req && callerOfRequest(req)?.agent ? fail(FORBIDDEN, AGENT_REFUSED) : undefined);
const cwdOf = (url: URL) => {
  const cwd = url.searchParams.get("cwd");
  return cwd && cwd.startsWith("/") ? cwd : null;
};
/** `?limit=` as 1..HISTORY_DEFAULT_LIMIT; anything else is the default. */
const limitOf = (url: URL) => {
  const n = Number(url.searchParams.get("limit"));
  return Number.isInteger(n) && n > 0 ? Math.min(n, HISTORY_DEFAULT_LIMIT) : HISTORY_DEFAULT_LIMIT;
};

/** Who uses which entry, from the host; null when the host is down (the view then says usedBy is unknown). */
async function usedByNow(): Promise<Record<string, ConnUsedBy> | null> {
  try {
    return (await hostCall<{ usedBy: Record<string, ConnUsedBy> }>({ verb: "connections.usedBy", args: {} })).usedBy;
  } catch (err) {
    if (err instanceof HostDownError) return null;
    throw new Error(`connections.usedBy: ${(err as Error).message}`, { cause: err });
  }
}

/** After an owner change: quiet sessions hot-swap now. Host down is fine: the next spawn reads the file. */
async function applyNow(): Promise<void> {
  try {
    await hostCall({ verb: "connections.apply", args: {} });
  } catch (err) {
    if (!(err instanceof HostDownError)) throw new Error(`saved, but connections.apply failed: ${(err as Error).message}`, { cause: err });
  }
}

/**
 * Owner pick ("Switch now", `connection use`): the host runs ownerPick, hot-swaps and notifies; with the host down the
 * pick is written here (new spawns read it). The caller checks the owner.
 */
export async function useConnection(id: string): Promise<void> {
  try {
    // TODO(connections T2): drop the cast once HostVerbs has "connections.use" { id } (T2 adds it with the host side).
    await hostCall({ verb: "connections.use", args: { id } } as unknown as HostCall);
  } catch (err) {
    if (!(err instanceof HostDownError)) throw new Error(`connections.use ${id}: ${(err as Error).message}`, { cause: err });
    ownerPick(id);
  }
}

/** The view after an owner change, once the host has been told. */
const applied = async (cwd: string | null = null) => {
  await applyNow();
  return Response.json(connectionsView(cwd, await usedByNow()));
};

/** Routes one write after the guard; `etag` is the If-Match the caller read. */
async function routeWrite(path: string, method: string, body: Record<string, unknown>, etag: string, run?: Parameters<typeof testConnection>[1]): Promise<Response> {
  if (method === "PUT") {
    const cur = loadList();
    if (cur.etag !== etag) throw new StaleConnectionError();
    writeList(listFromInput(body as ConnectionsInput, cur.list), etag);
    return applied();
  }
  if (path === TEST) {
    if (etag !== loadList().etag) throw new StaleConnectionError();
    return Response.json(await testConnection(body as TestInput, run));
  }
  if (path === RESTORE) {
    restoreBackup(body.id, etag);
    return applied();
  }
  if (path === USE) {
    if (etag !== loadList().etag) throw new StaleConnectionError();
    await useConnection(findEntry(loadList().list, body.id).id);
    return Response.json(connectionsView(null, await usedByNow()));
  }
  await importSettingsEnv(body.scope, body.cwd, etag);
  return applied(typeof body.cwd === "string" ? body.cwd : null);
}

export function makeClaudeConnectionModule(run?: Parameters<typeof testConnection>[1]): ApiModule {
  const isWrite = (m: string, p: string) => (m === "PUT" && trim(p) === CONNECTIONS_PATH) || (m === "POST" && POSTS.includes(trim(p)));
  return {
    matches: (p) => PATHS.includes(trim(p)),
    isWrite,
    read: (_db: Database, url: URL, req?: Request) => {
      const path = trim(url.pathname);
      if (![CONNECTIONS_PATH, BACKUPS, HISTORY].includes(path)) return undefined;
      const answer = async () => {
        if (path === CONNECTIONS_PATH) return Response.json(connectionsView(cwdOf(url), await usedByNow()));
        if (path === BACKUPS) return refuseAgent(req) ?? Response.json(backupsView());
        return refuseAgent(req) ?? Response.json({ events: readHistory(limitOf(url)) });
      };
      return answer().catch((err) => errorResponse(err, `GET ${path}`));
    },
    async write(req, _db, pathname, session, port) {
      const path = trim(pathname);
      const refused = refuseAgent(req);
      if (refused) return refused;
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
      if (!checked.ok) return checked.res;
      if (!isObj(checked.body)) return fail(STATUS.badRequest, "body must be a JSON object");
      const etag = req.headers.get("if-match");
      if (etag === null) return fail(STATUS.noEtag, "If-Match header is required");
      try {
        return await routeWrite(path, req.method, checked.body, etag, run);
      } catch (err) {
        if (err instanceof TestThrottledError) return fail(STATUS.tooMany, err.message);
        if (err instanceof StaleConnectionError) return fail(STATUS.stale, err.message);
        return errorResponse(err, `${req.method} ${path}`);
      }
    },
  };
}

export const claudeConnectionModule: ApiModule = makeClaudeConnectionModule();
