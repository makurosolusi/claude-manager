import type { Database } from "bun:sqlite";
import { fail, json, readJson } from "./http.ts";
import { listAudit } from "./triage.audit.ts";
import { createRule, deleteRule, listRules, toggleRule } from "./triage.rules.ts";
import { statsOf, suggestionsOf } from "./triage.stats.ts";
import { parseAuditQuery, parsePage, parseRule, parseToggle } from "./validate.triage.ts";
import type { Result } from "./validate.ts";

/** The path areas this router answers (the first segment after /v1/admin/). */
export const TRIAGE_AREAS = new Set(["rules", "stats", "audit", "suggestions"]);

async function body<T>(req: Request, parse: (x: unknown) => Result<T>): Promise<{ value: T } | Response> {
  const raw = await readJson(req);
  if (!raw.ok) return raw.tooLarge ? fail(413, "body too large", "too-large") : fail(400, "body must be valid JSON", "bad-request");
  const p = parse(raw.value);
  return p.ok ? { value: p.value } : fail(400, p.error, "bad-request");
}

const idOf = (arg: string | undefined): number => (arg && /^[1-9]\d*$/.test(arg) ? Number(arg) : 0);
const noStore = { "cache-control": "no-store" };

/** Admin triage routes (the caller has checked the admin token): rules, stats, audit and clean-up suggestions. `sub` is the path after /v1/admin/. */
export async function adminTriage(req: Request, sub: string[], db: Database): Promise<Response> {
  const [area, arg] = sub;
  const m = req.method;
  const params = Object.fromEntries(new URL(req.url).searchParams) as Record<string, string>;
  if (area === "stats" && m === "GET" && !arg) return json(200, statsOf(db), noStore);
  if (area === "suggestions" && m === "GET" && !arg) return json(200, { suggestions: suggestionsOf(db) }, noStore);
  if (area === "audit" && m === "GET" && !arg) {
    const q = parseAuditQuery(params);
    return q.ok ? json(200, listAudit(db, q.value), noStore) : fail(400, q.error, "bad-request");
  }
  if (area === "rules" && m === "GET" && !arg) {
    const q = parsePage(params, "after");
    return q.ok ? json(200, listRules(db, q.value), noStore) : fail(400, q.error, "bad-request");
  }
  if (area === "rules" && m === "POST" && !arg) {
    const b = await body(req, parseRule);
    if (b instanceof Response) return b;
    const rule = createRule(db, b.value);
    return rule ? json(200, rule) : fail(409, "too many rules", "too-many");
  }
  if (area === "rules" && m === "PATCH" && arg) {
    const b = await body(req, parseToggle);
    if (b instanceof Response) return b;
    const rule = idOf(arg) ? toggleRule(db, idOf(arg), b.value) : null;
    return rule ? json(200, rule) : fail(404, "not found", "not-found");
  }
  if (area === "rules" && m === "DELETE" && arg) return idOf(arg) && deleteRule(db, idOf(arg)) ? json(200, { deleted: true }) : fail(404, "not found", "not-found");
  return fail(404, "not found", "not-found");
}
