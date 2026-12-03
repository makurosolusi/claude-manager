import { requestInfo } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { deviceOf } from "./devices.store.ts";
import type { UndoResult } from "../host/shadow.types.ts";
import { rootParam } from "./workspace.api.ts";
import { defaultCaller, errorResponse, fail, type HostCaller } from "./workspace.http.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// /api/workspace/changes{,/diff,/undo} (PLAN/workspace.phase2 routes 7-8): thin proxies over the host verbs changes.list/diff/undo.

const BASE = "/api/workspace/changes";
const UNDO = `${BASE}/undo`;
/** The Undo route path, for the server to lift its idle timeout on it. */
export const UNDO_PATH = UNDO;
const DIFF = `${BASE}/diff`;
const HTTP = { badRequest: 400, conflict: 409 } as const;
const LOOPBACK = "loopback";

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const actedBy = (req: Request) => (requestInfo(req).loopback ? LOOPBACK : (deviceOf(req)?.id ?? "unknown"));

/** The module, with the host caller injectable for tests. A host that is down answers 503 here (hostDownOk turns a GET into 200 `hostDown`). */
export function makeChangesModule(call: HostCaller): ApiModule {
  return {
    matches: (p) => [BASE, DIFF, UNDO].includes(clean(p)),
    isWrite: (method, p) => method === "POST" && clean(p) === UNDO,
    read(db, url, req, session) {
      const denied = checkRead(req, session);
      if (denied) return denied;
      return (async () => {
        try {
          const cwd = rootParam(db, url);
          if (clean(url.pathname) === DIFF) {
            const entryId = url.searchParams.get("entry");
            const path = url.searchParams.get("path");
            if (!entryId || !path) return fail(HTTP.badRequest, "changes/diff: entry and path are required");
            return Response.json(await call({ verb: "changes.diff", args: { cwd, entryId, path } }));
          }
          const limit = url.searchParams.get("limit");
          const before = url.searchParams.get("before");
          return Response.json(await call({ verb: "changes.list", args: { cwd, ...(limit ? { limit: Number(limit) } : {}), ...(before ? { before } : {}) } }));
        } catch (err) {
          return errorResponse(err, `GET ${url.pathname}`);
        }
      })();
    },
    async write(req, db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: clean(pathname) === UNDO });
      if (!checked.ok) return checked.res;
      const body = isObject(checked.body) ? checked.body : {};
      const { entryId, path, force } = body;
      if (typeof entryId !== "string" || !entryId) return fail(HTTP.badRequest, "entryId: expected a string");
      if (path !== undefined && typeof path !== "string") return fail(HTTP.badRequest, "path: expected a string");
      if (force !== undefined && typeof force !== "boolean") return fail(HTTP.badRequest, "force: expected a boolean");
      try {
        const cwd = rootParam(db, new URL(req.url));
        const out = (await call({ verb: "changes.undo", args: { cwd, entryId, by: actedBy(req), ...(path ? { path } : {}), ...(force ? { force } : {}) } })) as UndoResult;
        // The host writes nothing when there are conflicts and no force; the UI then offers "Undo anyway".
        if (out.conflicts.length > 0 && out.entry === null) return fail(HTTP.conflict, "changed since", { code: "changed-since", conflicts: out.conflicts });
        return Response.json(out);
      } catch (err) {
        return errorResponse(err, `POST ${pathname}`);
      }
    },
  };
}

export const changesModule: ApiModule = makeChangesModule(defaultCaller);
