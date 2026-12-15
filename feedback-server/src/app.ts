import { Elysia } from "elysia";
import type { Database } from "bun:sqlite";
import pkg from "../package.json" with { type: "json" };
import { identify, safeEqual, type Identity } from "./auth.ts";
import { MAX_BODY_BYTES, type Config } from "./config.ts";
import { DEVICE_NAME_RE, enrollDevice, enrolledDevice } from "./devices.ts";
import { addFeedback, findByClientId, getFeedback, listFeedback, updateFeedback } from "./db.ts";
import { renderPage } from "./page.ts";
import { createRateLimiter } from "./rate.limit.ts";
import { parseNewFeedback, parsePatch, STATUSES, type Status } from "./validate.ts";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const PAGE_ITEMS = 200;

const json = (status: number, body: unknown, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const fail = (status: number, error: string) => json(status, { error });

const intParam = (v: string | undefined): number | undefined | null => {
  if (v === undefined || v === "") return undefined;
  return /^\d+$/.test(v) ? Number(v) : null;
};

/** Builds the HTTP app. Logs one line per request (method, path, status) and never the query or headers. */
export function createApp(cfg: Config, db: Database, log: (line: string) => void = console.log) {
  const limiter = createRateLimiter();

  const need = <R extends Identity["role"]>(req: Request, role: R): Extract<Identity, { role: R }> | Response => {
    const who = identify(req.headers.get("authorization"), cfg, (token) => enrolledDevice(db, token));
    if (!who) return fail(401, "missing or invalid token");
    return who.role === role ? (who as Extract<Identity, { role: R }>) : fail(403, `this endpoint needs a ${role} token`);
  };

  return new Elysia({ serve: { maxRequestBodySize: MAX_BODY_BYTES } })
    .onAfterResponse(({ request, path, response, set }) => log(`${request.method} ${path} ${response instanceof Response ? response.status : (set.status ?? 200)}`))
    .onError(({ error, request, path, code }) => {
      if (code === "NOT_FOUND") return fail(404, "not found");
      const status = (error as { status?: number }).status;
      if (typeof status === "number" && status < 500) return fail(status, "bad request");
      log(`ERROR ${request.method} ${path} ${error instanceof Error ? error.message : "unknown"}`);
      return fail(500, "internal error");
    })
    .get("/health", () => ({ ok: true, version: pkg.version }))
    .get("/", ({ request, query }) => {
      if (cfg.pageToken && !safeEqual(String(query.t ?? ""), cfg.pageToken)) return new Response("unauthorized", { status: 401 });
      return new Response(renderPage(listFeedback(db, { limit: PAGE_ITEMS })), {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" },
      });
    })
    .post("/v1/feedback", async ({ request }) => {
      const who = need(request, "device");
      if (who instanceof Response) return who;
      let input: unknown;
      try { input = await request.json(); } catch { return fail(400, "body must be valid JSON"); }
      const parsed = parseNewFeedback(input);
      if (!parsed.ok) return fail(400, parsed.error);
      // A retry of an accepted post is free: it neither counts again nor uses the rate limit.
      const again = findByClientId(db, who.name, parsed.value.clientId);
      if (again) return json(200, again);
      if (!limiter.allow(who.name)) return fail(429, "rate limit: 30 per hour per token");
      return json(200, addFeedback(db, parsed.value, who.name));
    }, { parse: "none" })
    .get("/v1/feedback", ({ request, query }) => {
      const who = need(request, "admin");
      if (who instanceof Response) return who;
      const status = query.status as string | undefined;
      if (status && !(STATUSES as readonly string[]).includes(status)) return fail(400, `status must be one of ${STATUSES.join(", ")}`);
      const since = intParam(query.since as string | undefined);
      const before = intParam(query.before as string | undefined);
      const limit = intParam(query.limit as string | undefined);
      if (since === null || before === null || limit === null) return fail(400, "since, before and limit must be non-negative integers");
      const take = Math.min(Math.max(limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
      const items = listFeedback(db, { status: (status || undefined) as Status | undefined, since, before, limit: take });
      return json(200, { items, nextBefore: items.length === take ? items[items.length - 1]!.id : null });
    })
    .get("/v1/feedback/:id", ({ request, params }) => {
      const who = need(request, "admin");
      if (who instanceof Response) return who;
      const item = /^\d+$/.test(params.id) ? getFeedback(db, Number(params.id)) : null;
      return item ? json(200, item) : fail(404, "not found");
    })
    .patch("/v1/feedback/:id", async ({ request, params }) => {
      const who = need(request, "admin");
      if (who instanceof Response) return who;
      let input: unknown;
      try { input = await request.json(); } catch { return fail(400, "body must be valid JSON"); }
      const parsed = parsePatch(input);
      if (!parsed.ok) return fail(400, parsed.error);
      if (!/^\d+$/.test(params.id) || !updateFeedback(db, Number(params.id), parsed.value.status, parsed.value.note)) return fail(404, "not found");
      return json(200, getFeedback(db, Number(params.id)));
    }, { parse: "none" })
    // Enrolls a device (admin only): its token is answered once, never stored or logged; a name enrolled again gets a new token.
    .post("/v1/devices", async ({ request }) => {
      const who = need(request, "admin");
      if (who instanceof Response) return who;
      let input: unknown;
      try { input = await request.json(); } catch { return fail(400, "body must be valid JSON"); }
      const name = (input as { name?: unknown } | null)?.name;
      if (typeof name !== "string" || !DEVICE_NAME_RE.test(name)) return fail(400, "name must be 1-40 characters of A-Z a-z 0-9 . _ -");
      // Enrolling cannot revoke an env token, so the name's old env token would keep working beside the new one.
      if ([...cfg.devices.values()].includes(name)) return fail(409, `${name} is set in the server env; remove it there first, or enroll under another name`);
      return json(200, { name, token: enrollDevice(db, name) }, { "cache-control": "no-store" });
    }, { parse: "none" });
}
