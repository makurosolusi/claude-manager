import type { ApiModule } from "./api.routes.ts";
import { requestInfo } from "./access.guard.ts";
import { rootParam } from "./workspace.api.ts";
import { detect } from "./workspace.detect.ts";
import { errorResponse, fail } from "./workspace.http.ts";
import { previews, type PreviewRegistry, type PreviewSpec } from "./workspace.preview.ts";
import { checkRead, checkWrite } from "./write.guard.ts";

// /api/workspace/preview{,/detect} (phase 4 decision 5): loopback only while phone development is on hold; a read-only dashboard gets 403.

export const PREVIEW_PATH = "/api/workspace/preview";
export const DETECT_PATH = `${PREVIEW_PATH}/detect`;
const HTTP = { badRequest: 400, forbidden: 403, notFound: 404 } as const;
const MAX_PORT = 65535;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const notLoopback = (req: Request) => (requestInfo(req).loopback ? undefined : fail(HTTP.forbidden, "web preview is only available from this computer"));

/** The REST module over `registry` (the dashboard's own by default). `findDetect` is injectable so tests need no lsof. */
export function makePreviewModule(registry: PreviewRegistry = previews, findDetect: typeof detect = detect): ApiModule {
  return {
    matches: (p) => [PREVIEW_PATH, DETECT_PATH].includes(clean(p)),
    isWrite: (method, p) => (method === "POST" || method === "DELETE") && clean(p) === PREVIEW_PATH,
    read: async (db, url, req, session) => {
      const refused = checkRead(req, session) ?? notLoopback(req!);
      if (refused) return refused;
      const headers = { "Cache-Control": "no-store" };
      try {
        const root = rootParam(db, url);
        if (clean(url.pathname) === DETECT_PATH) return Response.json(await findDetect(root), { headers });
        return Response.json({ items: await registry.list(root) }, { headers });
      } catch (err) {
        return errorResponse(err, `GET ${url.pathname}`);
      }
    },
    write: async (req, db, pathname, session, port) => {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: clean(pathname) === PREVIEW_PATH });
      if (!checked.ok) return checked.res;
      const refused = notLoopback(req);
      if (refused) return refused;
      const url = new URL(req.url);
      try {
        const root = rootParam(db, url);
        if (req.method === "DELETE") {
          const id = url.searchParams.get("id") ?? "";
          return registry.close(id, root) ? Response.json({ closed: true }) : fail(HTTP.notFound, `preview ${id || "(none)"}: not found in this project`);
        }
        const body = (checked.body ?? {}) as { kind?: unknown; port?: unknown };
        let spec: PreviewSpec;
        if (body.kind === "static") spec = { kind: "static" };
        else if (body.kind === "port" && typeof body.port === "number" && Number.isInteger(body.port) && body.port >= 1 && body.port <= MAX_PORT) spec = { kind: "port", port: body.port };
        else return fail(HTTP.badRequest, `body must be {"kind":"static"} or {"kind":"port","port":1-${MAX_PORT}}`);
        if (spec.kind === "port" && (spec.port === port || registry.owns(spec.port))) return fail(HTTP.badRequest, "that port is the dashboard or another preview, not a dev server");
        return Response.json(registry.start(root, spec, port), { status: 201 });
      } catch (err) {
        return errorResponse(err, `${req.method} ${PREVIEW_PATH}`);
      }
    },
  };
}

export const previewModule: ApiModule = makePreviewModule();
