import type { Database } from "bun:sqlite";
import { testConnection, TestThrottledError, type TestInput } from "../claude/connection.check.ts";
import { connectionView, saveConnection, StaleConnectionError, type ConnectionInput } from "../claude/connection.store.ts";
import type { ApiModule } from "./api.routes.ts";
import { errorResponse, fail, STATUS, trim } from "./policy.api.ts";
import { checkWrite } from "./write.guard.ts";

// GET/PUT /api/claude/connection and POST /api/claude/connection/test. The token goes in, never out: a view carries
// only `tokenSet` and the last four characters. PUT and /test need If-Match (the view's etag), like the other settings writes.
// /test answers 429 while one runs or within the cooldown after the last.

export const CONNECTION_PATH = "/api/claude/connection";
const TEST_PATH = `${CONNECTION_PATH}/test`;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function makeClaudeConnectionModule(run?: Parameters<typeof testConnection>[1]): ApiModule {
  const isWrite = (m: string, p: string) => (m === "PUT" && trim(p) === CONNECTION_PATH) || (m === "POST" && trim(p) === TEST_PATH);
  return {
    matches: (p) => [CONNECTION_PATH, TEST_PATH].includes(trim(p)),
    isWrite,
    read: (_db: Database, url: URL) => {
      if (trim(url.pathname) !== CONNECTION_PATH) return undefined;
      try {
        return Response.json(connectionView());
      } catch (err) {
        return errorResponse(err, `GET ${CONNECTION_PATH}`);
      }
    },
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, pathname) });
      if (!checked.ok) return checked.res;
      if (!isObj(checked.body)) return fail(STATUS.badRequest, "body must be a JSON object");
      try {
        const etag = req.headers.get("if-match");
        if (etag === null) return fail(STATUS.noEtag, "If-Match header is required");
        if (req.method === "POST") {
          if (etag !== connectionView().etag) return fail(STATUS.stale, new StaleConnectionError().message);
          return Response.json(await testConnection(checked.body as TestInput, run));
        }
        return Response.json(saveConnection(checked.body as unknown as ConnectionInput, etag));
      } catch (err) {
        if (err instanceof TestThrottledError) return fail(STATUS.tooMany, err.message);
        if (err instanceof StaleConnectionError) return fail(STATUS.stale, err.message);
        return errorResponse(err, `${req.method} ${trim(pathname)}`);
      }
    },
  };
}

export const claudeConnectionModule: ApiModule = makeClaudeConnectionModule();
