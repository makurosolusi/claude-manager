import type { Database } from "bun:sqlite";
import { ITEM_AREAS, adminItems } from "./admin.items.route.ts";
import { TRIAGE_AREAS, adminTriage } from "./admin.triage.route.ts";
import { identify } from "./auth.ts";
import type { Config } from "./config.ts";
import { fail, json, readJson } from "./http.ts";
import { addBlock, getIntake, hashValue, listBlocks, removeBlock, setIntake } from "./intake.ts";
import { createReaderToken, listReaderTokens, ownerMap, revokeReaderToken, setOwners } from "./tokens.store.ts";
import { PROJECT_RE, type Result } from "./validate.ts";
import { parseBlock, parseIntake, parseOwners, parseTokenCreate } from "./validate.admin.ts";

/** The 401/403 response when the request is not the admin, else null. */
function denied(req: Request, cfg: Config, db: Database): Response | null {
  const who = identify(req.headers.get("authorization"), cfg, db);
  if (!who) return fail(401, "missing or invalid token", "unauthorized");
  return who.role === "admin" ? null : fail(403, "this endpoint needs the admin token", "forbidden");
}

/** Runs `parse` on the JSON body of the request, answering 400 on bad JSON or a bad shape. */
async function body<T>(req: Request, parse: (x: unknown) => Result<T>): Promise<{ value: T } | Response> {
  const raw = await readJson(req);
  if (!raw.ok) return raw.tooLarge ? fail(413, "body too large", "too-large") : fail(400, "body must be valid JSON", "bad-request");
  const p = parse(raw.value);
  return p.ok ? { value: p.value } : fail(400, p.error, "bad-request");
}

/** Admin routes: reader tokens, project owners, intake state, blocks, and (admin.items.route.ts) items, clean, export and import. `sub` is the path after /v1/admin/. */
export async function admin(req: Request, sub: string[], cfg: Config, db: Database): Promise<Response> {
  const no = denied(req, cfg, db);
  if (no) return no;
  const [area, arg] = sub;
  const m = req.method;
  if (area && ITEM_AREAS.has(area)) return adminItems(req, sub, db);
  if (area && TRIAGE_AREAS.has(area)) return adminTriage(req, sub, db);
  if (area === "tokens" && m === "POST" && !arg) {
    const b = await body(req, parseTokenCreate);
    if (b instanceof Response) return b;
    const made = createReaderToken(db, b.value.name, b.value.projects);
    // The token is shown here once; only its hash is stored.
    return made ? json(200, { id: made.id, name: b.value.name, projects: b.value.projects, token: made.token }, { "cache-control": "no-store" }) : fail(409, "a token with this name exists", "exists");
  }
  if (area === "tokens" && m === "GET" && !arg) return json(200, { tokens: listReaderTokens(db) }, { "cache-control": "no-store" });
  if (area === "tokens" && m === "DELETE" && arg) return /^\d+$/.test(arg) && revokeReaderToken(db, Number(arg)) ? json(200, { revoked: true }) : fail(404, "not found", "not-found");
  if (area === "owners" && m === "GET" && !arg) return json(200, { owners: ownerMap(db) });
  if (area === "owners" && m === "PUT" && arg) {
    if (!PROJECT_RE.test(arg)) return fail(400, "project must be a project key", "bad-request");
    const b = await body(req, parseOwners);
    if (b instanceof Response) return b;
    const unknown = setOwners(db, arg, b.value);
    return unknown.length ? fail(404, `unknown tokens: ${unknown.join(", ")}`, "unknown-token", { unknown }) : json(200, { project: arg, tokens: b.value });
  }
  if (area === "intake" && m === "GET" && !arg) return json(200, getIntake(db));
  if (area === "intake" && m === "PUT" && !arg) {
    const b = await body(req, parseIntake);
    return b instanceof Response ? b : json(200, setIntake(db, b.value));
  }
  if (area === "blocks" && m === "GET" && !arg) return json(200, { blocks: listBlocks(db) });
  if (area === "blocks" && (m === "POST" || m === "DELETE") && !arg) {
    const b = await body(req, parseBlock);
    if (b instanceof Response) return b;
    const { kind, raw, note } = b.value;
    const value = raw === null ? b.value.value! : hashValue(db, raw);
    if (m === "POST") { addBlock(db, kind, value, note); return json(200, { kind, value }); }
    return removeBlock(db, kind, value) ? json(200, { removed: true }) : fail(404, "not found", "not-found");
  }
  return fail(404, "not found", "not-found");
}
