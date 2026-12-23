import type { BrowserDeps } from "../browser/browser.deps.ts";
import { realDeps } from "../browser/browser.deps.ts";
import { PROFILE_NAME_RE } from "../browser/browser.paths.ts";
import { listProfiles, removeProfile } from "../browser/browser.profiles.ts";
import { finishSession } from "../browser/browser.owner.ts";
import { sessionCap } from "../browser/browser.session.ts";
import type { Anomaly, SessionSignals } from "../browser/browser.signals.ts";
import { isSessionId, readSessions, type StoredSession } from "../browser/browser.registry.ts";
import { freshSeen, readSeen, stopSeen } from "../browser/browser.seen.ts";
import { processCommandOf, processStartOf } from "../system/proc.info.ts";
import { seenView } from "./browser.seen.hub.ts";
import type { AttachedAgent, SessionRec, StartedBy } from "../browser/browser.types.ts";
import type { Caller } from "../control/control.caller.ts";
import { callerOfRequest, hostOf } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { openRoute } from "./browser.open.api.ts";
import { isVideoWrite, STATS_BODY_MAX, VIDEO_PATH, videoRead, videoWrite } from "./browser.video.api.ts";
import { STATS_PATH } from "../web/lib/video.stats.ts";
import { NAVIGATE_RE, navigateRoute } from "./browser.navigate.api.ts";
import { RECORD_RE, recordRoute } from "./browser.record.api.ts";
import { GATE_RE, gateRoute, handsView } from "./browser.gate.ts";
import { PERMISSION_RE, permissionRoute, SITE_PERMISSIONS_RE, sitePermissionsRead, sitePermissionsRoute } from "./browser.permissions.api.ts";
import { POINT_RE, pointRoute } from "./browser.point.ts";
import { hostErrorResponse } from "./managers.service.ts";
import { fail, STATUS, trim } from "./policy.api.ts";
import { isPrivacy, maskPaths } from "./privacy.state.ts";
import { checkRead, checkWrite, type WriteSession } from "./write.guard.ts";
import { isHistoryRead, historyResponse } from "./browser.history.api.ts";
import { LEDGER_PATH, ledgerResponse } from "./browser.ledger.api.ts";
import { isDownloadsRead, readDownloads, UPLOAD_BODY_MAX, UPLOAD_RE, uploadRoute } from "./browser.downloads.api.ts";

// The Browser page's REST side (the live view is on the hub socket, browser.broker.ts):
//   GET    /api/browser/sessions       -> { sessions: BrowserSessionView[], seen: SeenView[], cap: number } (seen: browsers we did not start; cap: most browsers at once on this machine)
//   GET    /api/browser/profiles       -> { profiles: ProfileInfo[] }
//   GET    /api/browser/history[/:id[/thumbs/:name]] -> closed and live sessions with their timeline and thumbnails (browser.history.api.ts)
//   GET    /api/browser/ledger        -> { rows, total, limit, offset } (one row per agent action; filters agent, profile, session, from, to; browser.ledger.api.ts)
//   POST   /api/browser/sessions       -> { session } (owner only; { profile, url?, login? }: a headless browser the owner holds, browser.open.api.ts)
//   POST   /api/browser/sessions/:id/navigate -> { session } (owner only; { url }: the page the owner holds goes to another http(s) page, browser.navigate.api.ts)
//   POST   /api/browser/sessions/:id/record -> { path, bytes, seconds, summary } (owner only; { seconds? }: a screen recording saved in the shots folder, browser.record.api.ts)
//   POST   /api/browser/sessions/:id/point -> { pointed } (owner only; { x, y }: the element under that page point, told to the agent next, browser.point.ts)
//   POST   /api/browser/sessions/:id/gate -> { gate } (owner only; { allow }: Yes or No to an action the agent's command held, browser.gate.ts)
//   POST   /api/browser/sessions/:id/permission, GET and POST /api/browser/profiles/:name/permissions (owner only: what sites may use; browser.permissions.api.ts)
//   POST and GET /api/browser/video, POST /api/browser/video/act, /stream, /stream/answer, /stats (owner only: the short-video session, browser.video.api.ts)
//   DELETE /api/browser/sessions/:id   ->{ closed: id } (owner only; closes that exact session; Done on a login session records lastLoginAt;
//                                       a b-seen-N id stops a detected browser only under stopSeen's pid checks, else 409)
//   DELETE /api/browser/profiles/:name -> { removed: name } (owner only; 409 while a session uses it)
//   GET    /api/browser/sessions/:id/downloads[/:name], POST /api/browser/sessions/:id/upload (owner only; browser.downloads.api.ts)

const SESSIONS_PATH = "/api/browser/sessions";
const PROFILES_PATH = "/api/browser/profiles";
const SESSION_RE = /^\/api\/browser\/sessions\/([^/]+)$/;
const PROFILE_RE = /^\/api\/browser\/profiles\/([^/]+)$/;
const BAD_PROFILE = "profile: lowercase letters, digits, - and _, up to 32";
const FORBIDDEN = 403;
export const BROWSER_AGENT_REFUSED = "Only the owner opens or closes a browser from the dashboard; agents use `claude-manager browser`.";
const OWNER_PAGE: Caller = { agent: false, id: null, by: "dashboard" };

/**
 * One session as the page sees it: the SessionRec shape, but the daemon pid, stream port and caller id are always null
 * (internal; only the broker talks to the stream); free text masked in privacy mode.
 */
export type BrowserSessionView = SessionRec & {
  ownerSince: number | null;
  warning: string | null;
  /** While the owner holds control with no dashboard tab open: when it goes back to the agent (epoch ms), else null. */
  handBackAt: number | null;
  /** The agent asked for the owner (`attention`, masked like it) and since when; null when it does not. */
  needsYou: { reason: string; at: number } | null;
  /** Always set here: "agent" for files written before v2. */
  startedBy: StartedBy;
  /** The attached agent of an owner-started session (callerId always null), else null. */
  attached: AttachedAgent | null;
  login: boolean;
  /** The owner's short-video session (browser.video.api.ts); the page shows it as a widget, not in the browser list. */
  video?: true;
  /** The chat (caller session) that opened or uses it. Set only in the list pushed to the dashboard: agents read the plain GET too, so it is null there. */
  chat: string | null;
  /** What the ledger says about the session and the badges it earns (browser.signals.ts); null and empty in the plain GET. */
  signals: SessionSignals | null;
  anomalies: Anomaly[];
};

/** What only the dashboard push adds to a session's view. */
export type PushedView = Pick<BrowserSessionView, "signals" | "anomalies">;

/** The page's view of one stored session; `pushed` is the dashboard push's extras (chat id, signals). */
export function sessionView(s: StoredSession, handBackAt: number | null = null, pushed?: PushedView): BrowserSessionView {
  return {
    id: s.id, owner: { callerId: null, agent: s.owner.agent, task: maskPaths(s.owner.task) }, profile: s.profile, clone: s.clone,
    streamPort: null, daemonPid: null, createdAt: s.createdAt, lastBeat: s.lastBeat, lastAction: s.lastAction, url: s.url,
    ...(s.title && !isPrivacy() ? { title: s.title } : {}),
    control: s.control, attention: s.attention === null ? null : maskPaths(s.attention), headed: s.headed,
    ownerSince: s.ownerSince ?? null, warning: s.warning ? maskPaths(s.warning) : null, handBackAt,
    needsYou: s.attention && s.needsYouAt ? { reason: maskPaths(s.attention), at: s.needsYouAt } : null,
    startedBy: s.startedBy ?? "agent", attached: s.attached ? { callerId: null, agent: s.attached.agent } : null, login: !!s.login,
    ...(s.videoSite && { video: true as const }),
    chat: pushed ? (s.owner.callerId ?? s.attached?.callerId ?? null) : null,
    signals: pushed?.signals ?? null, anomalies: pushed?.anomalies ?? [],
    ...handsView(s),
  };
}

let shared: BrowserDeps | undefined;
/** The browser wiring the API and the broker use; tests replace `deps`. */
export const browserApiDeps: { deps: () => BrowserDeps } = { deps: () => (shared ??= realDeps()) };

const isWrite = (method: string, p: string) => (method === "POST" && (p === SESSIONS_PATH || isVideoWrite(p) || UPLOAD_RE.test(p) || NAVIGATE_RE.test(p) || RECORD_RE.test(p) || POINT_RE.test(p) || GATE_RE.test(p) || PERMISSION_RE.test(p) || SITE_PERMISSIONS_RE.test(p))) || (method === "DELETE" && (SESSION_RE.test(p) || PROFILE_RE.test(p)));

function read(url: URL, req?: Request, session?: WriteSession): Response | Promise<Response> {
  const path = trim(url.pathname);
  if (path === LEDGER_PATH) return ledgerResponse(url);
  if (isHistoryRead(path)) return historyResponse(path, url, req, session);
  if (isDownloadsRead(path)) {
    if (req && callerOfRequest(req)?.agent) return fail(FORBIDDEN, BROWSER_AGENT_REFUSED);
    return checkRead(req, session) ?? readDownloads(path, url);
  }
  const permissionsOf = SITE_PERMISSIONS_RE.exec(path)?.[1];
  if (permissionsOf !== undefined) {
    if (req && callerOfRequest(req)?.agent) return fail(FORBIDDEN, BROWSER_AGENT_REFUSED);
    return sitePermissionsRead(decodeURIComponent(permissionsOf));
  }
  if (path === VIDEO_PATH) {
    if (req && callerOfRequest(req)?.agent) return fail(FORBIDDEN, BROWSER_AGENT_REFUSED);
    return checkRead(req, session) ?? videoRead();
  }
  if (path === SESSIONS_PATH) return Response.json({ sessions: readSessions().map((s) => sessionView(s)), seen: freshSeen().map(seenView), cap: sessionCap(browserApiDeps.deps().totalMem()) });
  if (path === PROFILES_PATH) return Response.json({ profiles: listProfiles().map((p) => ({ ...p, note: maskPaths(p.note) })) });
  return fail(STATUS.notFound, `unknown endpoint ${path}`);
}

/** How a detected browser's Stop answers: stopped, already gone, or refused (not ours to signal). */
const SEEN_STATUS = { stopped: 200, gone: STATUS.notFound, refused: STATUS.conflict } as const;

/** The owner's Stop on a detected browser: the exact seen id, the recorded pid, and only under stopSeen's checks. */
function stopDetected(id: string): Response {
  const r = stopSeen(id, { commandOf: (pid) => processCommandOf(pid), startOf: (pid) => processStartOf(pid), kill: (pid) => browserApiDeps.deps().kill(pid) });
  return r.result === "stopped" ? Response.json({ closed: id }) : fail(SEEN_STATUS[r.result], r.reason);
}

async function close(id: string, caller: Caller): Promise<Response> {
  if (!isSessionId(id)) return fail(STATUS.badRequest, "id: expected a browser session id (b-...)");
  if (readSeen().some((s) => s.id === id)) return stopDetected(id);
  if (!(await finishSession(id, caller, browserApiDeps.deps()))) return fail(STATUS.notFound, `no browser session ${id}`);
  return Response.json({ closed: id });
}

async function removeNamed(name: string): Promise<Response> {
  if (!PROFILE_NAME_RE.test(name)) return fail(STATUS.badRequest, BAD_PROFILE);
  try {
    await removeProfile(name);
  } catch (err) {
    // removeProfile refuses a profile a live session or clone holds; anything else is a real failure for the caller.
    if (/in use/.test((err as Error).message)) return fail(STATUS.conflict, (err as Error).message);
    throw new Error(`remove browser profile ${name}: ${(err as Error).message}`);
  }
  return Response.json({ removed: name });
}

export const browserModule: ApiModule = {
  matches: (p) => trim(p).startsWith("/api/browser/") || trim(p) === "/api/browser",
  isWrite: (m, p) => isWrite(m, trim(p)),
  read: (_db, url, req, session) => read(url, req, session),
  async write(req, _db, pathname, session, port) {
    const path = trim(pathname);
    const upload = UPLOAD_RE.test(path);
    const caller = callerOfRequest(req);
    if (caller?.agent) return fail(FORBIDDEN, BROWSER_AGENT_REFUSED); // before the body is read: an upload may be 50 MB
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, path), ...(upload ? { raw: true, maxBytes: UPLOAD_BODY_MAX } : {}), ...(path === STATS_PATH ? { maxBytes: STATS_BODY_MAX } : {}) });
    if (!checked.ok) return checked.res;
    try {
      if (upload) return await uploadRoute(path, req.headers.get("content-type") ?? "", checked.body as Uint8Array);
      const pointAt = POINT_RE.exec(path)?.[1];
      if (pointAt !== undefined) return await pointRoute(decodeURIComponent(pointAt), checked.body, browserApiDeps.deps());
      const gated = GATE_RE.exec(path)?.[1];
      if (gated !== undefined) return gateRoute(decodeURIComponent(gated), checked.body, browserApiDeps.deps().now());
      const asked = PERMISSION_RE.exec(path)?.[1];
      if (asked !== undefined) return await permissionRoute(decodeURIComponent(asked), checked.body, hostOf(req), caller ?? OWNER_PAGE);
      const sites = SITE_PERMISSIONS_RE.exec(path)?.[1];
      if (sites !== undefined) return await sitePermissionsRoute(decodeURIComponent(sites), checked.body, hostOf(req),caller ?? OWNER_PAGE);
      const recording = RECORD_RE.exec(path)?.[1];
      if (recording !== undefined) return await recordRoute(decodeURIComponent(recording), checked.body, caller ?? OWNER_PAGE, browserApiDeps.deps());
      const nav = NAVIGATE_RE.exec(path)?.[1];
      if (nav !== undefined) return await navigateRoute(decodeURIComponent(nav), checked.body, caller ?? OWNER_PAGE, browserApiDeps.deps(), (s) => sessionView(s));
      if (isVideoWrite(path)) return await videoWrite(path, checked.body, caller ?? OWNER_PAGE, browserApiDeps.deps());
      if (path === SESSIONS_PATH) return await openRoute(checked.body, caller ?? OWNER_PAGE, browserApiDeps.deps(), (s) => sessionView(s));
      const profile = PROFILE_RE.exec(path)?.[1];
      if (profile !== undefined) return await removeNamed(decodeURIComponent(profile));
      return await close(decodeURIComponent(SESSION_RE.exec(path)![1]!), caller ?? OWNER_PAGE);
    } catch (err) {
      return hostErrorResponse(err, `${req.method} ${path}`);
    }
  },
};
