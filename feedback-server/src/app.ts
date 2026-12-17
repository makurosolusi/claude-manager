import { Elysia } from "elysia";
import type { Database } from "bun:sqlite";
import pkg from "../package.json" with { type: "json" };
import { admin } from "./admin.route.ts";
import { identify, safeEqual } from "./auth.ts";
import { consoleAsset } from "./console.route.ts";
import { IMPORT_MAX_BYTES, type Config } from "./config.ts";
import { fail, intParam, json, readJson } from "./http.ts";
import { inbox, inboxAction, inboxItem, me } from "./inbox.route.ts";
import { MergedSourceError } from "./items.merge.ts";
import { getFeedback, listFeedback, updateFeedback } from "./items.store.ts";
import { createPeersRoute } from "./peers.route.ts";
import { createRateLimiter } from "./rate.limit.ts";
import { submit } from "./submit.route.ts";
import { parsePatch, normalizeStatus, STATUSES, LEGACY_STATUSES, type Status } from "./validate.ts";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
/** Device ids in relay paths are redacted from the request log: they would record who is linked to whom. */
const PEER_ID_PATH = /^\/v1\/peers\/(links|blocks|devices)\/[^/]+/;
const ACTIONS =new Set(["claim", "release", "resolve", "comments"]);

/** Builds the HTTP app. Logs one line per request (method, path, status) and never the query or headers. */
export function createApp(cfg: Config, db: Database, log: (line: string) => void = console.log) {
  const limiter = createRateLimiter(cfg.limits.perIpPerHour);
  const peers = createPeersRoute(cfg, db);

  /** The legacy admin routes (GET/PATCH /v1/feedback): 401 or 403 unless the admin token. */
  const needAdmin = (req: Request): Response | null => {
    const who = identify(req.headers.get("authorization"), cfg, db);
    if (!who) return fail(401, "missing or invalid token", "unauthorized");
    return who.role === "admin" ? null : fail(403, "this endpoint needs the admin token", "forbidden");
  };

  // Bun's cap is server-wide, so it must fit an import. Every route reads its body through readCapped/readJson with its own cap
  // (MAX_BODY_BYTES, or IMPORT_MAX_BYTES for the import), which stops reading at the cap, chunked or not.
  return new Elysia({ serve: { maxRequestBodySize: IMPORT_MAX_BYTES } })
    .onAfterResponse(({ request, path, response, set }) => log(`${request.method} ${path.replace(PEER_ID_PATH, "/v1/peers/$1/:id")} ${response instanceof Response ? response.status : (set.status ?? 200)}`))
    .onError(({ error, request, path, code }) => {
      if (code === "NOT_FOUND") return fail(404, "not found");
      const status = (error as { status?: number }).status;
      if (typeof status === "number" && status < 500) return fail(status, "bad request");
      log(`ERROR ${request.method} ${path} ${error instanceof Error ? error.message : "unknown"}`);
      return fail(500, "internal error");
    })
    .get("/health", () => ({ ok: true, version: pkg.version }))
    // The console: static files, no data. Its API calls carry the admin token in Authorization; the files hold no secret.
    .get("/", ({ query }) => {
      if (cfg.pageToken && !safeEqual(String(query.t ?? ""), cfg.pageToken)) return new Response("unauthorized", { status: 401 });
      return consoleAsset("html");
    })
    .get("/app.js", () => consoleAsset("js"))
    .get("/app.css", () => consoleAsset("css"))
    .post("/v1/feedback", ({ request, server }) => submit(request, cfg, db, limiter, server), { parse: "none" })
    .get("/v1/me", ({ request }) => me(request, cfg, db))
    .get("/v1/inbox", ({ request, query }) => inbox(request, query as Record<string, string | undefined>, cfg, db))
    .get("/v1/inbox/:id", ({ request, params }) => inboxItem(request, params.id, cfg, db))
    .post("/v1/inbox/:id/:action", ({ request, params }) => (ACTIONS.has(params.action) ? inboxAction(request, params.id, params.action, cfg, db) : fail(404, "not found", "not-found")), { parse: "none" })
    .all("/v1/peers/*", ({ request, path, server }) => peers(request, path.replace(/^\/v1\/peers\/?/, "").split("/").filter(Boolean), server), { parse: "none" })
    .all("/v1/admin/*", ({ request, path }) => admin(request, path.replace(/^\/v1\/admin\/?/, "").split("/").filter(Boolean), cfg, db), { parse: "none" })
    .get("/v1/feedback", ({ request, query }) => {
      const no = needAdmin(request);
      if (no) return no;
      const status = query.status as string | undefined;
      const norm = status ? normalizeStatus(status) : null;
      if (status && !norm) return fail(400, `status must be one of ${[...STATUSES, ...Object.keys(LEGACY_STATUSES)].join(", ")}`);
      const since = intParam(query.since as string | undefined);
      const before = intParam(query.before as string | undefined);
      const limit = intParam(query.limit as string | undefined);
      if (since === null || before === null || limit === null) return fail(400, "since, before and limit must be non-negative integers");
      const take = Math.min(Math.max(limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
      const items = listFeedback(db, { status: norm?.status as Status | undefined, since, before, limit: take });
      return json(200, { items, nextBefore: items.length === take ? items[items.length - 1]!.id : null });
    })
    .get("/v1/feedback/:id", ({ request, params }) => {
      const no = needAdmin(request);
      if (no) return no;
      const item = /^\d+$/.test(params.id) ? getFeedback(db, Number(params.id)) : null;
      return item ? json(200, item) : fail(404, "not found");
    })
    .patch("/v1/feedback/:id", async ({ request, params }) => {
      const no = needAdmin(request);
      if (no) return no;
      const input = await readJson(request);
      if (!input.ok) return input.tooLarge ? fail(413, "body too large", "too-large") : fail(400, "body must be valid JSON");
      const parsed = parsePatch(input.value);
      if (!parsed.ok) return fail(400, parsed.error);
      try {
        if (!/^\d+$/.test(params.id) || !updateFeedback(db, Number(params.id), parsed.value)) return fail(404, "not found");
      } catch (e) {
        if (e instanceof MergedSourceError) return fail(409, e.message, "merged", { ids: e.ids });
        throw e;
      }
      return json(200, getFeedback(db, Number(params.id)));
    }, { parse: "none" });
}
