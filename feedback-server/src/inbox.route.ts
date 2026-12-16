import type { Database } from "bun:sqlite";
import { identify } from "./auth.ts";
import { STOP_RETRY_AFTER_S, type Config } from "./config.ts";
import { fail, intParam, json, readJson } from "./http.ts";
import { claimItem, commentItem, getInbox, INBOX_STATUSES, listInbox, releaseItem, resolveItem, type Outcome, type Viewer } from "./inbox.store.ts";
import { getIntake } from "./intake.ts";
import { ownerMap } from "./tokens.store.ts";
import { PROJECT_RE } from "./validate.ts";
import { parseComment, parseResolve } from "./validate.admin.ts";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
/** The admin reads the inbox as this name, with every project in scope. */
const ADMIN_NAME = "admin";

/** The reader behind the request, or the error response (401, or 503 while the inbox is stopped). */
function viewerOf(req: Request, cfg: Config, db: Database): Viewer | Response {
  const who = identify(req.headers.get("authorization"), cfg, db);
  if (!who || who.role === "device") return fail(401, "missing or invalid token", "unauthorized");
  if (who.role === "admin") return { name: ADMIN_NAME, admin: true, projects: ["*"] };
  const intake = getIntake(db);
  if (intake.state === "stopped") return fail(503, intake.message || "the feedback inbox is stopped", "stopped", undefined, { "retry-after": String(STOP_RETRY_AFTER_S) });
  return { name: who.name, admin: false, projects: who.projects };
}

const answer = <T>(o: Outcome<T>) => (o.ok ? json(200, o.value) : fail(o.status, o.error, o.code, o.extra));
const idOf = (s: string) => (/^\d+$/.test(s) ? Number(s) : null);

/** GET /v1/me: who the token is, its scope and the projects it owns. */
export function me(req: Request, cfg: Config, db: Database): Response {
  const v = viewerOf(req, cfg, db);
  if (v instanceof Response) return v;
  const owns = Object.entries(ownerMap(db)).filter(([, names]) => names.includes(v.name)).map(([p]) => p);
  return json(200, { name: v.name, projects: v.projects, owns, admin: v.admin });
}

/** GET /v1/inbox: the items this token may see, newest first. */
export function inbox(req: Request, query: Record<string, string | undefined>, cfg: Config, db: Database): Response {
  const v = viewerOf(req, cfg, db);
  if (v instanceof Response) return v;
  const status = query.status || undefined;
  if (status && !(INBOX_STATUSES as readonly string[]).includes(status)) return fail(400, `status must be one of ${INBOX_STATUSES.join(", ")}`, "bad-request");
  const projects = (query.project ?? "").split(",").filter(Boolean);
  if (!projects.every((p) => PROJECT_RE.test(p))) return fail(400, "project must be a comma-separated list of project keys", "bad-request");
  const before = intParam(query.before);
  const limit = intParam(query.limit);
  if (before === null || limit === null) return fail(400, "before and limit must be non-negative integers", "bad-request");
  const take = Math.min(Math.max(limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
  const items = listInbox(db, v, { projects, status: status as (typeof INBOX_STATUSES)[number] | undefined, before, limit: take });
  return json(200, { items, nextBefore: items.length === take ? items[items.length - 1]!.id : null });
}

/** GET /v1/inbox/:id: one visible item with occurrences and comments (404 when not visible). */
export function inboxItem(req: Request, id: string, cfg: Config, db: Database): Response {
  const v = viewerOf(req, cfg, db);
  if (v instanceof Response) return v;
  const item = idOf(id) === null ? null : getInbox(db, v, Number(id));
  return item ? json(200, item) : fail(404, "not found", "not-found");
}

/** POST /v1/inbox/:id/claim, release, resolve or comments. */
export async function inboxAction(req: Request, id: string, action: string, cfg: Config, db: Database): Promise<Response> {
  const v = viewerOf(req, cfg, db);
  if (v instanceof Response) return v;
  const n = idOf(id);
  if (n === null) return fail(404, "not found", "not-found");
  if (action === "claim") return answer(claimItem(db, v, n));
  if (action === "release") return answer(releaseItem(db, v, n));
  const body = await readJson(req);
  if (action === "resolve") {
    // An empty body is fine for resolve; a body that is present must be valid.
    const parsed = parseResolve(body.ok ? body.value : undefined);
    return parsed.ok ? answer(resolveItem(db, v, n, parsed.value)) : fail(400, parsed.error, "bad-request");
  }
  if (!body.ok) return fail(400, "body must be valid JSON", "bad-request");
  const parsed = parseComment(body.value);
  return parsed.ok ? answer(commentItem(db, v, n, parsed.value)) : fail(400, parsed.error, "bad-request");
}
