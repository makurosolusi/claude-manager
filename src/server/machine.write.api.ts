import { PROFILE_TRASH_ITEM, restoreProfiles } from "../browser/browser.profiles.trash.ts";
import { maskHome } from "../machine/disk.walk.ts";
import { BATCH_ID } from "../machine/trash.manifest.ts";
import { CliError, REASON_STATUS } from "../cli.error.ts";
import type { MachineDeps, ProjectsDep } from "./machine.api.ts";
import { HttpError } from "./filter.params.ts";
import { isCleanupId } from "../machine/cleanup.catalog.ts";
import type { KillResult, KillTarget, RestoreResult } from "./machine.types.ts";
import { fail, trim } from "./policy.api.ts";
import { checkWrite, MAX_BODY_BYTES, readCapped, type WriteSession } from "./write.guard.ts";

// Machine writes (PLAN/18 §4, §8): every POST/DELETE goes through checkWrite. Bodies carry ids only (catalogue ids,
// plan ids, batch ids, pid+startedAt); any other field, a path included, is never read.

const PREFIX = "/api/machine";
const P = { scan: `${PREFIX}/scan`, preview: `${PREFIX}/cleanup/preview`, run: `${PREFIX}/cleanup/run`, restore: `${PREFIX}/trash/restore`, trash: `${PREFIX}/trash`, kill: `${PREFIX}/kill` };
const POSTS = [P.scan, P.preview, P.run, P.restore, P.kill];
/** At most this many processes per POST /kill. */
export const MAX_KILL_TARGETS = 50;
const MAX_ID_CHARS = 128;
const HTTP_TOO_LARGE = 413;

/** True for POST /scan, /cleanup/preview, /cleanup/run, /trash/restore, /kill and DELETE /trash. */
export const isMachineWriteRoute = (method: string, pathname: string) =>
  (method === "POST" && POSTS.includes(trim(pathname))) || (method === "DELETE" && trim(pathname) === P.trash);

const bad = (message: string) => new CliError(message, 1, "invalid");
const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** Error text with the home dir shown as `~`, so no absolute home path reaches the browser. */
const masked = maskHome;

/** CliError reasons map to §4; EXDEV is the cross-device 409; anything else is a 500 naming the route. */
export function machineError(err: unknown, what: string): Response {
  if (err instanceof CliError) return fail(REASON_STATUS[err.reason] ?? 500, masked(err.message));
  if ((err as NodeJS.ErrnoException)?.code === "EXDEV") return fail(REASON_STATUS.conflict, "trash is on another disk; nothing was moved");
  const text = masked(`${what}: ${err instanceof Error ? err.message : String(err)}`);
  console.error(`machine: ${text}`);
  return fail(REASON_STATUS.server, text);
}

function id(v: unknown, field: string): string {
  if (typeof v !== "string" || !v || v.length > MAX_ID_CHARS) throw bad(`${field}: expected an id`);
  return v;
}

function needConfirm(body: Record<string, unknown>, route: string): void {
  if (body.confirm !== true) throw bad(`${route} needs { "confirm": true }`);
}

function targets(v: unknown): KillTarget[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_KILL_TARGETS) throw bad(`targets: expected 1-${MAX_KILL_TARGETS} processes`);
  return v.map((t, i) => {
    const { pid, startedAt } = obj(t);
    if (!Number.isInteger(pid) || (pid as number) <= 1) throw bad(`targets[${i}].pid: expected a process id`);
    if (typeof startedAt !== "string" || Number.isNaN(Date.parse(startedAt))) throw bad(`targets[${i}].startedAt: expected an ISO time`);
    return { pid: pid as number, startedAt };
  });
}

/** The write guard doesn't read a DELETE body, so it is read here with the guard's byte cap. */
async function deleteBody(req: Request): Promise<Record<string, unknown>> {
  const bytes = await readCapped(req);
  if (!bytes) throw new HttpError(HTTP_TOO_LARGE, `body exceeds ${MAX_BODY_BYTES} bytes`);
  try {
    return obj(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    throw bad("invalid JSON body"); // the parse error says nothing more useful
  }
}

/** After a run, restore or empty the disk numbers changed: start a rescan, then answer with `result`. */
function refreshed<T>(deps: MachineDeps, ctx: ProjectsDep, result: T): T {
  deps.usage.start(ctx.projects);
  return result;
}

/** A batch of browser profiles goes back through the profile restore (profiles lock, free name when taken); it takes both locks itself. */
async function restore(batch: string, deps: MachineDeps): Promise<RestoreResult> {
  if (BATCH_ID.exec(batch)?.[1] !== PROFILE_TRASH_ITEM) return deps.trash.restore(batch);
  const out = await restoreProfiles(batch);
  return { ...(await deps.trash.view()), restored: out.restored.length, kept: out.kept.length, skipped: out.skipped ?? [], renamed: out.renamed };
}

async function dispatch(path: string, body: Record<string, unknown>, deps: MachineDeps, ctx: ProjectsDep): Promise<unknown> {
  if (path === P.scan) return deps.usage.start(ctx.projects);
  if (path === P.preview) {
    if (!isCleanupId(body.item)) throw bad("item: unknown cleanup item");
    const days = body.olderThanDays;
    if (days !== undefined && typeof days !== "number") throw bad("olderThanDays: expected a whole number of days"); // the service checks the range
    return deps.preview(body.item, days, ctx);
  }
  if (path === P.run) {
    needConfirm(body, `POST ${P.run}`);
    return refreshed(deps, ctx, await deps.run(id(body.planId, "planId"), ctx));
  }
  if (path === P.restore) return refreshed(deps, ctx, await restore(id(body.batch, "batch"), deps));
  if (path === P.kill) {
    needConfirm(body, `POST ${P.kill}`);
    const list = targets(body.targets);
    let results: KillResult[];
    try {
      results = await deps.kill(list);
    } finally {
      deps.processes.clear(); // the next GET /processes shows what is left
    }
    // Per-pid outcomes; when nothing was signalled, the request as a whole failed: all refused 409, all not running 404.
    const all = (o: KillResult["outcome"]) => results.length > 0 && results.every((r) => r.outcome === o);
    if (all("refused")) throw new CliError(results[0]!.message, 1, "conflict");
    if (all("gone")) throw new CliError(results[0]!.message, 1, "not_found");
    return results;
  }
  // DELETE /trash: the only irreversible action
  needConfirm(body, `DELETE ${P.trash}`);
  const keep = body.keepProfiles === true ? PROFILE_TRASH_ITEM : undefined;
  return refreshed(deps, ctx, await deps.trash.empty(body.batch === "all" ? "all" : id(body.batch, "batch"), keep));
}

/** POST/DELETE under /api/machine; the Host guard ran in dashboard.api.ts, checkWrite runs here. */
export async function routeMachineWrite(req: Request, path: string, session: WriteSession, port: number, deps: MachineDeps, ctx: ProjectsDep): Promise<Response> {
  const checked = await checkWrite(req, { ...session, port, isWriteRoute: isMachineWriteRoute(req.method, path) });
  if (!checked.ok) return checked.res;
  try {
    const body = req.method === "DELETE" ? await deleteBody(req) : obj(checked.body);
    return Response.json(await dispatch(path, body, deps, ctx), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof HttpError) return fail(err.status, err.message);
    return machineError(err, `${req.method} ${path}`);
  }
}
