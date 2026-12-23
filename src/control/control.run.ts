import type { Database } from "bun:sqlite";
import { CliError, type ErrorReason, REASON_STATUS } from "../cli.error.ts";
import { ensureHost } from "../host/host.ensure.ts";
import { MANAGER_EXISTS } from "../managers/manager.live.ts";
import { auditChange, type Caller } from "./control.caller.ts";
import { liveApi, localApi } from "./control.call.ts";
import { type ApiResult, type Field, isRead, type Op, pathParams, type Values } from "./control.types.ts";

/** What a run did or would do; the stable JSON shape of every command and MCP tool here. */
export interface RunResult { ok: true; op: string; dryRun?: true; request?: { method: string; path: string; body?: unknown }; before?: unknown; result?: unknown }
export interface RunDeps { db: Database; caller: Caller; dryRun?: boolean; ensure?: typeof ensureHost }

const isOk = (r: ApiResult) => r.status >= 200 && r.status < 300;
const reasonOf = (status: number): ErrorReason => (Object.entries(REASON_STATUS).find(([, s]) => s === status)?.[0] as ErrorReason | undefined) ?? "server";

/** How the caller puts an error right, when the API's own message doesn't say. */
function hintFor(op: Op, r: ApiResult): string {
  const b = r.body as { action?: string; code?: string } | null;
  if (b?.action === "start-host" || (b as { hostDown?: boolean } | null)?.hostDown) return "Start it with: claude-manager host start";
  if (b?.code === MANAGER_EXISTS) return "Add --new to start another manager anyway.";
  if (r.status === 412) return "Something else changed it meanwhile; run the command again.";
  return `Usage: claude-manager app help ${op.id}`;
}

function assertOk(op: Op, r: ApiResult): void {
  if (isOk(r)) return;
  const b = r.body as { error?: unknown } | null;
  const message = typeof b?.error === "string" ? b.error : `${op.method} ${op.path} answered ${r.status}`;
  // A start refused for a live manager stays one line: the manager it names, then the flag that overrides it.
  const sep = (r.body as { code?: string } | null)?.code === MANAGER_EXISTS ? " " : "\n";
  throw new CliError(`${op.id}: ${message}${sep}${hintFor(op, r)}`, 1, reasonOf(r.status));
}

const fail = (op: Op, problem: string) => new CliError(`${op.id}: ${problem}\nUsage: claude-manager app help ${op.id}`, 2);

/** One value checked against its field: text from the CLI, or already typed JSON from MCP. */
function typed(op: Op, f: Field, raw: unknown): unknown {
  if (f.nullable && (raw === null || raw === "none")) return null;
  const bad = (want: string) => fail(op, `${f.name}: expected ${want}`);
  const allowed = (s: string) => { if (f.values && !f.values.includes(s)) throw bad(`one of ${f.values.join(", ")}`); return s; };
  switch (f.type) {
    case "bool":
      if (raw === true || raw === "true" || raw === "on" || raw === "yes") return true;
      if (raw === false || raw === "false" || raw === "off" || raw === "no") return false;
      throw bad("true or false");
    case "int": case "number": {
      const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
      if (!Number.isFinite(n) || (f.type === "int" && !Number.isInteger(n))) throw bad(f.type === "int" ? "a whole number" : "a number");
      return n;
    }
    case "list": {
      const items = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : null;
      if (!items || items.some((i) => typeof i !== "string")) throw bad("a comma list");
      return (items as string[]).map((i) => allowed(i.trim())).filter(Boolean);
    }
    default:
      if (typeof raw !== "string") throw bad("text");
      return allowed(raw);
  }
}

/** The checked values of `raw`: unknown and missing inputs are refused by name. */
export function checkValues(op: Op, raw: Values): Values {
  const params = pathParams(op);
  const fields = op.fields ?? [];
  const unknown = Object.keys(raw).find((k) => !params.includes(k) && !fields.some((f) => f.name === k));
  if (unknown) throw fail(op, `unknown input "${unknown}"`);
  const out: Values = {};
  for (const p of params) {
    const v = typeof raw[p] === "number" ? String(raw[p]) : raw[p]; // an agent sends {"id": 12} as readily as "12"
    if (typeof v !== "string" || !v) throw fail(op, `<${p}> is required`);
    out[p] = v;
  }
  for (const f of fields) {
    const v = raw[f.name];
    if (v !== undefined) out[f.name] = typed(op, f, v);
    else if (f.required) throw fail(op, `${f.name} is required`);
  }
  return out;
}

/** The request a checked operation sends. */
export function requestOf(op: Op, v: Values, caller: Caller): { method: string; path: string; body?: unknown } {
  const params = pathParams(op);
  const path = op.path.replace(/:([A-Za-z]+)/g, (_, k: string) => encodeURIComponent(String(v[k])));
  const query = new URLSearchParams();
  const rest: Values = {};
  for (const f of op.fields ?? []) {
    const x = v[f.name];
    if (x === undefined) continue;
    if (isRead(op) || f.query) for (const one of Array.isArray(x) ? x : [x]) query.append(f.name, String(one));
    if (!isRead(op)) rest[f.name] = x;
  }
  for (const p of params) delete rest[p];
  const body = isRead(op) ? undefined : op.body ? op.body(rest, caller) : op.method === "DELETE" && !Object.keys(rest).length ? undefined : rest;
  return { method: op.method, path: `${path}${query.size ? `?${query}` : ""}`, ...(body === undefined ? {} : { body }) };
}

/** What a write would change, read before it runs (destructive ones and dry runs show it). */
async function beforeOf(op: Op, v: Values, api: ReturnType<typeof localApi>): Promise<unknown> {
  if (!op.before) return undefined;
  const r = await api("GET", op.before(v));
  return isOk(r) ? r.body : undefined;
}

/** Runs one operation through the dashboard API. A dry run reads, checks and shows; it sends no write. */
export async function runOp(op: Op, raw: Values, deps: RunDeps): Promise<RunResult> {
  const { db, caller, dryRun = false } = deps;
  const v = checkValues(op, raw);
  const api = op.live ? liveApi() : localApi(db, caller.by, caller);
  const request = requestOf(op, v, caller);
  if (isRead(op)) {
    const r = await api("GET", request.path);
    assertOk(op, r);
    return { ok: true, op: op.id, result: r.body };
  }
  if (dryRun) {
    const before = await beforeOf(op, v, api);
    const shown = op.run ? await op.run(v, { db, caller, dryRun, api }) : undefined;
    if (shown) assertOk(op, shown);
    return { ok: true, op: op.id, dryRun: true, request, ...(before === undefined ? {} : { before }), ...(shown ? { result: shown.body } : {}) };
  }
  let done = false;
  try {
    if (op.startsHost) await (deps.ensure ?? ensureHost)({ allowStart: true, explicit: true });
    let etag: string | undefined;
    if (op.etag) {
      const cur = await api("GET", op.etag.path(v));
      assertOk(op, cur);
      etag = op.etag.pick(cur.body as Record<string, unknown>, v);
      if (etag === undefined) throw fail(op, "nothing to write to with these inputs (project and local scope need --project)");
    }
    const r = op.run ? await op.run(v, { db, caller, dryRun, api }) : await api(op.method, request.path, request.body, etag);
    assertOk(op, r);
    done = true;
    return { ok: true, op: op.id, result: r.body };
  } finally {
    const failure = auditChange(caller, op.id, done);
    if (failure) console.error(`claude-manager: ${failure}`);
  }
}
