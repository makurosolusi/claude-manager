import type { Database } from "bun:sqlite";
import { testConnection, TestThrottledError } from "../claude/connection.check.ts";
import { loadList, StaleConnectionError, writeList } from "../claude/connection.store.ts";
import { HISTORY_DEFAULT_LIMIT, readHistory } from "../claude/connections.history.ts";
import { importSettingsEnv } from "../claude/connections.import.ts";
import { listFromInput } from "../claude/connections.input.ts";
import { healthNow, readState } from "../claude/connections.state.ts";
import { findEntry } from "../claude/connections.use.ts";
import type { ConnectionsInput } from "../claude/connections.types.ts";
import { backupsView, connectionsView, restoreBackup } from "../claude/connections.view.ts";
import { HostCallError, HostDownError } from "../host/host.client.ts";
import { applyNow, hostEnvNow, importHostEnvNow, recordCheck, usedByNow, useConnection } from "./claude.connections.host.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { hostDownResponse } from "./host.down.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { detectConnection } from "./claude.connections.detect.api.ts";
import { connMeter } from "./claude.connection.meter.ts";
import { checkWrite } from "./write.guard.ts";

// The owner's connection list. GET /api/claude/connections[?cwd=] (fingerprints, health, expiry, usedBy, quota "unknown"),
// PUT it (the whole list, If-Match; a token undefined keeps the saved one), POST /test {id}, GET /backups, POST /restore {id},
// POST /import-env {scope, cwd?}, POST /detect {baseUrl, token?, id?} (API type and models; no If-Match needed), POST /use {id} (Switch now), GET /history?limit=, GET /host-env, POST /import-host-env,
// GET /meter?chat=<manager id> (that chat's connection, its quota asked now; open like the list). Tokens go in, never out. Every write and the backups and history
// reads are the owner's: an agent caller gets 403 (and ops.catalog keeps the writes dashboard-only).

export const CONNECTIONS_PATH = "/api/claude/connections";
const TEST = `${CONNECTIONS_PATH}/test`;
const BACKUPS = `${CONNECTIONS_PATH}/backups`;
const RESTORE = `${CONNECTIONS_PATH}/restore`;
const IMPORT_ENV = `${CONNECTIONS_PATH}/import-env`;
const HISTORY = `${CONNECTIONS_PATH}/history`;
const USE = `${CONNECTIONS_PATH}/use`;
const HOST_ENV = `${CONNECTIONS_PATH}/host-env`;
const IMPORT_HOST_ENV = `${CONNECTIONS_PATH}/import-host-env`;
const DETECT = `${CONNECTIONS_PATH}/detect`;
const METER = `${CONNECTIONS_PATH}/meter`;
const PATHS = [CONNECTIONS_PATH, TEST, BACKUPS, RESTORE, IMPORT_ENV, HISTORY, USE, HOST_ENV, IMPORT_HOST_ENV, DETECT, METER];
const POSTS = [TEST, RESTORE, IMPORT_ENV, USE, IMPORT_HOST_ENV, DETECT];
const UNAVAILABLE = 503;
/** 503 for a route that needs the running host (its own environment lives only there). */
const hostDown = (err: HostDownError) => fail(UNAVAILABLE, `the claude-manager host is not running, so its environment can't be read; start it and try again (${err.message})`);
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

/** The view after an owner change, once the host has been told. */
const applied = async (cwd: string | null = null) => {
  await applyNow();
  return Response.json(connectionsView(cwd, await usedByNow()));
};

type Run = Parameters<typeof testConnection>[1];

/** Test: one real call, recorded on the entry (ok clears its exhausted mark), then answered. */
async function testAndRecord(id: unknown, run?: Run) {
  const r = await testConnection({ id }, run);
  await recordCheck(id as string, r);
  return r;
}

/** Switch now: an exhausted token entry gets a real call first, so a stale mark never makes the pick a silent no-op. 409 when it still fails. */
async function switchTo(id: unknown, run?: Run): Promise<Response> {
  const entry = findEntry(loadList().list, id);
  if (entry.kind === "token" && healthNow(entry, readState()).status === "exhausted") {
    const r = await testAndRecord(entry.id, run);
    if (!r.ok) return fail(STATUS.conflict, `${entry.name} is still unusable: ${r.message}`);
  }
  await useConnection(entry.id);
  return Response.json(connectionsView(null, await usedByNow()));
}

/** Routes one write after the guard; `etag` is the If-Match the caller read. */
async function routeWrite(path: string, method: string, body: Record<string, unknown>, etag: string, run?: Run): Promise<Response> {
  if (method === "PUT") {
    const cur = loadList();
    if (cur.etag !== etag) throw new StaleConnectionError();
    writeList(listFromInput(body as ConnectionsInput, cur.list), etag);
    return applied();
  }
  if (path === TEST) {
    if (etag !== loadList().etag) throw new StaleConnectionError();
    return Response.json(await testAndRecord(body.id, run));
  }
  if (path === RESTORE) {
    restoreBackup(body.id, etag);
    return applied();
  }
  if (path === USE) {
    if (etag !== loadList().etag) throw new StaleConnectionError();
    return switchTo(body.id, run);
  }
  if (path === IMPORT_HOST_ENV) {
    if (etag !== loadList().etag) throw new StaleConnectionError();
    await importHostEnvNow();
    return applied();
  }
  await importSettingsEnv(body.scope, body.cwd, etag);
  return applied(typeof body.cwd === "string" ? body.cwd : null);
}

export function makeClaudeConnectionModule(run?: Run): ApiModule {
  const isWrite = (m: string, p: string) => (m === "PUT" && trim(p) === CONNECTIONS_PATH) || (m === "POST" && POSTS.includes(trim(p)));
  return {
    matches: (p) => PATHS.includes(trim(p)),
    isWrite,
    read: (_db: Database, url: URL, req?: Request) => {
      const path = trim(url.pathname);
      if (![CONNECTIONS_PATH, BACKUPS, HISTORY, HOST_ENV, METER].includes(path)) return undefined;
      const answer = async () => {
        if (path === CONNECTIONS_PATH) return Response.json(connectionsView(cwdOf(url), await usedByNow()));
        if (path === METER) return Response.json(await connMeter(url.searchParams.get("chat") ?? undefined));
        if (path === BACKUPS) return refuseAgent(req) ?? Response.json(backupsView());
        if (path === HOST_ENV) return refuseAgent(req) ?? Response.json({ found: await hostEnvNow() });
        return refuseAgent(req) ?? Response.json({ events: readHistory(limitOf(url)) });
      };
      return answer().catch((err) => (err instanceof HostDownError ? (path === METER ? hostDownResponse(err.message) : hostDown(err)) : errorResponse(err, `GET ${path}`)));
    },
    async write(req, _db, pathname, session, port) {
      const path = trim(pathname);
      const refused = refuseAgent(req);
      if (refused) return refused;
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
      if (!checked.ok) return checked.res;
      const body = checked.body;
      if (!isObj(body)) return fail(STATUS.badRequest, "body must be a JSON object");
      if (path === DETECT) return detectConnection(body).catch((err) => errorResponse(err, `POST ${path}`)); // a probe, not a change: no If-Match needed
      const etag = req.headers.get("if-match");
      if (etag === null) return fail(STATUS.noEtag, "If-Match header is required");
      try {
        return await routeWrite(path, req.method, body, etag, run);
      } catch (err) {
        if (err instanceof TestThrottledError) return fail(STATUS.tooMany, err.message);
        if (err instanceof StaleConnectionError) return fail(STATUS.stale, err.message);
        if (err instanceof HostDownError) return hostDown(err);
        if (err instanceof HostCallError) return fail(err.status, err.message);
        return errorResponse(err, `${req.method} ${path}`);
      }
    },
  };
}

export const claudeConnectionModule: ApiModule = makeClaudeConnectionModule();
