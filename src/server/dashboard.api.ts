import type { Database } from "bun:sqlite";
import pkg from "../../package.json" with { type: "json" };
import { DEFAULT_TIER_MODELS } from "../config/config.store.ts";
import * as repo from "../db/dashboard.repository.ts";
import { spendGroups } from "../db/spend.source.ts";
import { prevFilter, totals, totalsOf, usageDays, usageOf, type StatsFilter } from "../db/stats.repository.ts";
import { contextWindow } from "./context.window.ts";
import { filter, HTTP, HttpError, pageQuery } from "./dashboard.params.ts";
import { LIVE_LIMIT, LIVE_WINDOW_MIN, type ApiError, type DashboardMeta, type LiveSession, type Overview } from "./dashboard.types.ts";
import { sessionGroupsResponse, sessionsResponse } from "./sessions.api.ts";
import { sessionsSummaryResponse } from "./sessions.summary.api.ts";
import { FAVICON_PATHS, faviconResponse } from "./favicon.ts";
import { webappResponse } from "./webapp.ts";
import { MONACO_PREFIX, serveMonaco } from "./monaco.assets.ts";
import { NOTES_EDITOR_PREFIX, serveNotesEditor } from "./notes.editor.assets.ts";
import { serveVad, VAD_PREFIX } from "./vad.assets.ts";
import { XTERM_PATH, xtermResponse } from "./assets.xterm.ts";
import { API_MODULES, isWriteRoute } from "./api.routes.ts";
import { isLocal } from "./claude.auth.api.ts";
import { isTunnelRequest, LOCAL_HOSTS, type WriteSession } from "./write.guard.ts";
import { routeSessionDetail } from "./session.detail.api.ts";
import { PRESET_ROLES } from "../roles/roles.presets.ts";
import { projectInsightsResponse, projectsResponse } from "./projects.api.ts";
import { privateSession } from "./privacy.state.ts";
import { pendingView } from "./dashboard.bind.pending.ts";
import { bumpWrite } from "./topics.ts";
/** Port the dashboard listens on unless config or --port says otherwise. */
export const DEFAULT_DASHBOARD_PORT = 5757;
/** How often the running dashboard re-imports new transcript bytes. */
export const SYNC_INTERVAL_MS = 5000;

const DAY_LIMIT = 90;
const BREAKDOWN_LIMIT = 50;
const MINUTE_MS = 60_000;

/** Supplies /api/meta; without one the endpoint reports "never synced" and the default tier models. */
export type MetaProvider = () => DashboardMeta;

const NO_META: MetaProvider = () => ({ synced_at: null, changed_at: null, error: null, warnings: [], interval_ms: SYNC_INTERVAL_MS, tiers: DEFAULT_TIER_MODELS, roles: PRESET_ROLES.map((r) => ({ name: r.name, tier: r.tier, source: r.source })) });

const json = (body: unknown, status = 200) => Response.json(body, { status });
const fail = (status: number, error: string) => json({ error } satisfies ApiError, status);

/** Overview for the filter window, with the previous window's totals for deltas. */
export function overview(db: Database, f: StatsFilter, now = Date.now()): Overview {
  const prev = prevFilter(f, now);
  const groups = spendGroups(db, f);
  return {
    since: f.since,
    total: totalsOf(groups),
    prev: prev && totals(db, prev),
    ...usageDays(db, f, DAY_LIMIT, groups),
    byModel: usageOf(groups, "model", BREAKDOWN_LIMIT),
    byRole: usageOf(groups, "role", BREAKDOWN_LIMIT),
  };
}

function timeline(db: Database, id: string, url: URL) {
  const p = pageQuery(url);
  if (!repo.sessionById(db, id)) throw new HttpError(HTTP.notFound, "session not found");
  return repo.timelinePage(db, id, p);
}

function live(db: Database, now = Date.now()): LiveSession[] {
  const cutoff = new Date(now - LIVE_WINDOW_MIN * MINUTE_MS).toISOString();
  return repo.liveSessions(db, cutoff, LIVE_LIMIT).map(({ max_context, ...s }) => {
    const window = contextWindow(s.model, max_context);
    return { ...privateSession(s), context_window: window, context_left_pct: Math.max(0, Math.round((1 - s.context_used / window) * 100)) };
  });
}

function route(db: Database, url: URL, meta: MetaProvider): unknown {
  const path = url.pathname.replace(/\/+$/, "");
  if (path === "/api/overview") return overview(db, filter(url));
  if (path === "/api/projects") return projectsResponse(db, url);
  if (path === "/api/projects/insights") return projectInsightsResponse(db, url);
  if (path === "/api/sessions") return sessionsResponse(db, url);
  if (path === "/api/sessions/groups") return sessionGroupsResponse(db, url); // before /api/sessions/:id, which would read "groups" as an id
  if (path === "/api/sessions/summary") return sessionsSummaryResponse(db, url); // likewise
  if (path === "/api/roles") return repo.rolesPage(db, filter(url), pageQuery(url));
  if (path === "/api/live") return live(db);
  if (path === "/api/meta") return meta();
  const detail = routeSessionDetail(db, path, url);
  if (detail) return detail;
  const m = /^\/api\/sessions\/([^/]+)\/timeline$/.exec(path); // /:id itself is served by routeSessionDetail
  if (m) return timeline(db, m[1]!, url);
  throw new HttpError(HTTP.notFound, `unknown endpoint ${path}`);
}

/** Host allowlist first, then GET-only (plus the API_MODULES write routes); undefined when the request may proceed. */
function guard(req: Request, url: URL, port: number, hosts?: readonly string[]): Response | undefined {
  // DNS rebinding guard: a foreign page resolving its own name to 127.0.0.1 still sends its own Host.
  // Bun.serve builds req.url from Host, so url.host is the fallback when the header is absent.
  // `hosts` (access.guard allowlists) replaces the loopback list on a non-loopback bind.
  const host = req.headers.get("host") ?? url.host;
  // A tunnelled browser (loopback peer, no proxy header, loopback host NAME) may use any port: see isTunnelRequest.
  if (!(hosts ?? LOCAL_HOSTS.map((h) => `${h}:${port}`)).includes(host) && !isTunnelRequest(req)) return fail(HTTP.forbidden, "forbidden host");
  if (req.method !== "GET" && !isWriteRoute(req.method, url.pathname)) return fail(HTTP.notAllowed, "method not allowed");
  return undefined;
}

/** Serves the read-only dashboard JSON API; undefined for non-/api paths. */
export function handleApi(req: Request, db: Database, port = DEFAULT_DASHBOARD_PORT, meta: MetaProvider = NO_META, hosts?: readonly string[]): Response | undefined {
  const url = new URL(req.url);
  if (FAVICON_PATHS.includes(url.pathname)) return faviconResponse();
  const webapp = webappResponse(url.pathname);
  if (webapp) return webapp;
  if (url.pathname === XTERM_PATH) return guard(req, url, port, hosts) ?? xtermResponse(); // a library file: no device gate, Host check only
  if (url.pathname !== "/api" &&!url.pathname.startsWith("/api/")) return undefined;
  const denied = guard(req, url, port, hosts);
  if (denied) return denied;
  try {
    const body = route(db, url, meta);
    return body instanceof Response ? body : json(body);
  } catch (err) {
    if (err instanceof HttpError) return fail(err.status, err.message);
    throw err;
  }
}

const NO_SESSION: WriteSession = { readOnly: true, token: null };

/** handleApi plus /api/session and the async API_MODULES routes (same Host guard); undefined for non-/api paths. */
export function handleRequest(req: Request, db: Database, port = DEFAULT_DASHBOARD_PORT, meta: MetaProvider = NO_META, session: WriteSession = NO_SESSION): Response | Promise<Response> | undefined {
  const url = new URL(req.url);
  const hosts = session.access?.hosts;
  if (url.pathname.replace(/\/+$/, "") === "/api/session") {
    // local / tunnel tell the page where it is open, so it hides what only works on the owner's computer instead of showing a 403.
    const denied = guard(req, url, port, hosts);
    if (denied) return denied;
    const local = isLocal(req, url, port);
    // links: a laptop may send its voice keys here (voice.outside.links.ts).
    const links = !session.readOnly && session.token !== null ? { links: true } : {};
    // version: the Update button waits for the restarted dashboard to report the new one.
    return Response.json({ write: !session.readOnly, token: session.token, ...links, local, tunnel: !local && isTunnelRequest(req), version: pkg.version, ...pendingView() }, { headers: { "Cache-Control": "no-store" } });
  }
  if (url.pathname.startsWith(MONACO_PREFIX)) return guard(req, url, port, hosts) ?? serveMonaco(req); // library files: Host check only, like xterm
  if (url.pathname.startsWith(NOTES_EDITOR_PREFIX)) return guard(req, url, port, hosts) ?? serveNotesEditor(req); // the notes editor's library files, like Monaco
  if (url.pathname.startsWith(VAD_PREFIX)) return guard(req, url, port, hosts) ?? serveVad(req); // the voice detector's model and runtime, like Monaco
  const mod = API_MODULES.find((m) => m.matches(url.pathname));
  if (!mod) return handleApi(req, db, port, meta, hosts);
  const denied = guard(req, url, port, hosts);
  if (denied) return denied;
  if (req.method === "GET") return mod.read(db, url, req, session, port);
  return mod.write(req, db, url.pathname, session, port).then((res) => {
    if (res.ok) bumpWrite(url.pathname);
    return res;
  });
}
