import { describeRow, foldWorktrees, shortName } from "../brain/brain.names.ts";
import { BRAIN_KEY_RE } from "../brain/brain.paths.ts";
import { archivedIn } from "../brain/brain.ops.ts";
import { searchAllBrains } from "../brain/brain.search.ts";
import { BRAIN_HISTORY_DEFAULT_LIMIT, listBrains, readBrain, readHistory } from "../brain/brain.store.ts";
import type { BrainListRow } from "../brain/brain.types.ts";
import { hostCall } from "../host/host.client.ts";
import type { HostCall, ManagerRecord } from "../host/host.types.ts";
import { crossProjectResponse, listVia } from "../host/central.guard.ts";
import type { CrossTarget } from "../host/central.rules.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { actorOf, callerOfRequest } from "./access.guard.ts";
import { keyOfPage, pageKey } from "./brain.keys.ts";
import type { ApiModule } from "./api.routes.ts";
import { hostErrorResponse, isObject } from "./managers.service.ts";
import { privatePath } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";
// Project brains (v0.6.1): reads go straight to the files (work read-only and while the host is down); writes go
// through the write guard to the host, the only brain writer. POST /api/managers/:id/checkpoint lives here because
// managers.api.ts is at its line limit; this module sits before the managers module in API_MODULES.

const BRAIN = "/api/brain";
const KEY = "([A-Za-z0-9-]{1,240})"; // same alphabet and cap as BRAIN_KEY_RE
const KEY_ROUTE = new RegExp(`^${BRAIN}/${KEY}$`);
const HISTORY_ROUTE = new RegExp(`^${BRAIN}/${KEY}/history$`);
const ITEM_ROUTE = new RegExp(`^${BRAIN}/${KEY}/items/([A-Za-z0-9_-]{1,32})$`);
const UNDO_ROUTE = new RegExp(`^${BRAIN}/${KEY}/undo$`);
const MERGE_ROUTE = new RegExp(`^${BRAIN}/${KEY}/merge$`);
const ARCHIVE_ROUTE = new RegExp(`^${BRAIN}/${KEY}/archive$`);
/** `_` is outside the key alphabet, so no brain key can shadow it. */
const SEARCH = `${BRAIN}/_search`;
const ITEM_ACTIONS = ["pin", "unpin", "done"];
const CHECKPOINT_ROUTE = /^\/api\/managers\/([^/]+)\/checkpoint$/;
const HISTORY_MAX = 200;
/** Project rows `GET /api/brain` returns at most (also its default), and archived notes the archive route sends by default (`total` and `truncated` tell the rest). */
const LIST_MAX = 1000;
const ARCHIVE_DEFAULT_LIMIT = 100;
/** Most archived notes one request may ask for; Show more raises `limit` step by step up to it. */
const ARCHIVE_MAX = 10_000;
const HTTP = { badRequest: 400, notFound: 404 } as const;

/** Sends one verb to the host; injectable so tests need no socket. */
export type BrainHostCaller = (req: { verb: string; args: unknown }) => Promise<unknown>;
export const defaultBrainCall: BrainHostCaller = (req) => hostCall(req as HostCall);

const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const fail = (status: number, error: string) => Response.json({ error }, { status });
const notFound = (what: string) => fail(HTTP.notFound, `no such ${what}`);
const isCheckpoint = (p: string) => {
  const m = CHECKPOINT_ROUTE.exec(clean(p));
  return !!m && isSafeSessionId(m[1]);
};
/** A view or row as the page may see it: paths masked and, in privacy mode, the key swapped for its id. */
const hideCwd = <T extends { key?: unknown; cwd?: string; meta?: { cwd?: string } }>(b: T): T =>
  ({ ...b, ...(typeof b.key === "string" ? { key: pageKey(b.key) } : {}), ...(b.cwd ? { cwd: privatePath(b.cwd) } : {}),
    ...(b.meta?.cwd ? { meta: { ...b.meta, cwd: privatePath(b.meta.cwd) } } : {}) });
/** A list row as the page may see it: in privacy mode the path is masked, and a name taken from the path is retaken from the masked one. */
const hideRow = (r: BrainListRow): BrainListRow => {
  const path = r.path === undefined ? undefined : privatePath(r.path);
  const name = path !== undefined && r.name === shortName(r.path!) ? shortName(path) : r.name;
  return { ...hideCwd(r), ...(path !== undefined ? { path, name } : {}), ...(r.worktrees ? { worktrees: r.worktrees.map(hideRow) } : {}) };
};
const isWritePath = (p: string) => [KEY_ROUTE, ITEM_ROUTE, UNDO_ROUTE, MERGE_ROUTE].some((re) => re.test(clean(p))) || isCheckpoint(p);

/** `?limit=` as an integer 1..max (`fallback` when absent), or the 400 Response. */
function limitOf(url: URL, fallback: number, max: number): number | Response {
  const raw = url.searchParams.get("limit");
  const n = raw === null ? fallback : Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= max ? n : fail(HTTP.badRequest, `invalid limit "${raw}": use 1-${max}`);
}

/**
 * GET /api/brain (named rows, worker worktrees folded under their project), /_search?q=, /:key, /:key/history?limit=,
 * /:key/archive; POST /:key/merge { from }. In privacy mode `:key` may be the page id `pageKey` gave out. A key that is not a valid brain key is a 404, never a file path; a
 * valid key with no brain yet is an empty view (`updatedAt` null) whose etag lets the first PUT create it.
 */
function readRoute(url: URL): Response {
  const path = clean(url.pathname);
  if (path === BRAIN) {
    const limit = limitOf(url, LIST_MAX, LIST_MAX);
    if (limit instanceof Response) return limit;
    const all = foldWorktrees(listBrains().map(describeRow)).map(hideRow);
    return Response.json({ items: all.slice(0, limit), total: all.length, truncated: all.length > limit });
  }
  if (path === SEARCH) {
    const q = url.searchParams.get("q")?.trim() ?? "";
    if (!/[\p{L}\p{N}]/u.test(q)) return fail(HTTP.badRequest, "q: expected at least one word to search for");
    return Response.json({ items: searchAllBrains(q).map((h) => (h.section ? { ...h, key: pageKey(h.key) } : h)) });
  }
  const archive = ARCHIVE_ROUTE.exec(path);
  if (archive) {
    const key = keyOfPage(archive[1]!);
    const limit = limitOf(url, ARCHIVE_DEFAULT_LIMIT, ARCHIVE_MAX);
    if (limit instanceof Response) return limit;
    const all = archivedIn(readHistory(key, Infinity), readBrain(key));
    return Response.json({ items: all.slice(0, limit), total: all.length, truncated: all.length > limit });
  }
  const view = KEY_ROUTE.exec(path);
  if (view) return Response.json(hideCwd(readBrain(keyOfPage(view[1]!))));
  const hist = HISTORY_ROUTE.exec(path);
  if (!hist) return notFound("route");
  const raw = url.searchParams.get("limit");
  const limit = raw === null ? BRAIN_HISTORY_DEFAULT_LIMIT : Number(raw);
  if (!(Number.isInteger(limit) && limit >= 1 && limit <= HISTORY_MAX)) return fail(HTTP.badRequest, `invalid limit "${raw}": use 1-${HISTORY_MAX}`);
  return Response.json({ items: readHistory(keyOfPage(hist[1]!), limit) });
}

/** The host verb for a validated write, or a 400/404 Response. */
function plan(pathname: string, body: unknown): { verb: string; args: Record<string, unknown> } | Response {
  const path = clean(pathname);
  const checkpoint = CHECKPOINT_ROUTE.exec(path);
  if (checkpoint) return { verb: "checkpoint", args: { managerId: checkpoint[1]! } };
  const b = isObject(body) ? body : {};
  const put = KEY_ROUTE.exec(path);
  if (put) {
    if (!isObject(b.sections)) return fail(HTTP.badRequest, "sections: expected an object");
    if (typeof b.etag !== "string" || !b.etag) return fail(HTTP.badRequest, "etag: expected a non-empty string");
    return { verb: "brain.put", args: { key: keyOfPage(put[1]!), sections: b.sections, etag: b.etag } };
  }
  const item = ITEM_ROUTE.exec(path);
  if (item) {
    if (!ITEM_ACTIONS.includes(b.action as string)) return fail(HTTP.badRequest, `action: expected one of ${ITEM_ACTIONS.join(", ")}`);
    return { verb: "brain.item", args: { key: keyOfPage(item[1]!), id: item[2]!, action: b.action } };
  }
  const merge = MERGE_ROUTE.exec(path);
  if (merge) {
    if (typeof b.from !== "string" || !BRAIN_KEY_RE.test(b.from)) return fail(HTTP.badRequest, "from: expected the worktree brain's key");
    return { verb: "brain.merge", args: { key: keyOfPage(merge[1]!), from: keyOfPage(b.from) } };
  }
  const undo = UNDO_ROUTE.exec(path)!;
  if (typeof b.ts !== "string" || !b.ts) return fail(HTTP.badRequest, "ts: expected the history entry timestamp");
  return { verb: "brain.item", args: { key: keyOfPage(undo[1]!), action: "undo", ts: b.ts } };
}

/** Whose project a write touches: the checkpoint's manager, else the manager whose brain (or project) the key is, else that project key. */
function brainTarget(args: Record<string, unknown>, list: readonly ManagerRecord[]): CrossTarget {
  if (typeof args.managerId === "string") return { managerId: args.managerId };
  const key = String(args.key);
  const owner = list.find((m) => m.brainKey === key) ?? list.find((m) => m.projectKey === key);
  return owner ? { managerId: owner.id } : { projectKey: key };
}

/** The module, with the host caller injectable for tests. */
export function makeBrainModule(call: BrainHostCaller): ApiModule {
  return {
    matches: (p) => clean(p) === BRAIN || clean(p).startsWith(`${BRAIN}/`) || isCheckpoint(p),
    isWrite: (method, p) => (method === "PUT" ? KEY_ROUTE.test(clean(p)) : method === "POST" && isWritePath(p) && !KEY_ROUTE.test(clean(p))),
    read: (_db, url) => (isCheckpoint(url.pathname) ? notFound("route") : readRoute(url)),
    async write(req, _db, pathname, session, port) {
      const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWritePath(pathname) });
      if (!checked.ok) return checked.res;
      const planned = plan(pathname, checked.body);
      if (planned instanceof Response) return planned;
      try {
        const refused = await crossProjectResponse(callerOfRequest(req), (list) => brainTarget(planned.args, list), listVia(call)); // T-854
        if (refused) return refused;
        const by = actorOf(req); // a command or an MCP tool; a page has none
        const out = await call(by && planned.verb !== "checkpoint" ? { ...planned, args: { ...planned.args, by } } : planned);
        return Response.json(isObject(out) ? hideCwd(out) : out);
      } catch (err) {
        return hostErrorResponse(err, `brain ${planned.verb}`);
      }
    },
  };
}

export const brainModule: ApiModule = makeBrainModule(defaultBrainCall);
