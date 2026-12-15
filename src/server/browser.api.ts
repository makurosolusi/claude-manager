import type { BrowserDeps } from "../browser/browser.deps.ts";
import { realDeps } from "../browser/browser.deps.ts";
import { PROFILE_NAME_RE } from "../browser/browser.paths.ts";
import { listProfiles, removeProfile } from "../browser/browser.profiles.ts";
import { isSessionId, readSessions, type StoredSession } from "../browser/browser.registry.ts";
import { closeById } from "../browser/browser.session.ts";
import type { SessionRec } from "../browser/browser.types.ts";
import type { BrowserIo } from "../commands/browser.command.io.ts";
import { runLogin, type LoginOpts } from "../commands/browser.command.login.ts";
import type { Caller } from "../control/control.caller.ts";
import { callerOfRequest } from "./access.guard.ts";
import type { ApiModule } from "./api.routes.ts";
import { hostErrorResponse } from "./managers.service.ts";
import { fail, STATUS, trim } from "./policy.api.ts";
import { maskPaths } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";

// The Browser page's REST side (the live view is on the hub socket, browser.broker.ts):
//   GET    /api/browser/sessions             -> { sessions: BrowserSessionView[] }
//   GET    /api/browser/profiles             -> { profiles: ProfileInfo[] }
//   POST   /api/browser/profiles/:name/login -> { session } (owner only; { url? }: opens a headed window; lastLoginAt is recorded when the owner closes it)
//   DELETE /api/browser/sessions/:id         -> { closed: id } (owner only; closes that exact session)
//   DELETE /api/browser/profiles/:name       -> { removed: name } (owner only; 409 while a session uses it)

const SESSIONS_PATH = "/api/browser/sessions";
const PROFILES_PATH = "/api/browser/profiles";
const LOGIN_RE = /^\/api\/browser\/profiles\/([^/]+)\/login$/;
const SESSION_RE = /^\/api\/browser\/sessions\/([^/]+)$/;
const PROFILE_RE = /^\/api\/browser\/profiles\/([^/]+)$/;
const BAD_PROFILE = "profile: lowercase letters, digits, - and _, up to 32";
const FORBIDDEN = 403;
export const BROWSER_AGENT_REFUSED = "Only the owner logs in to a browser profile or closes a browser from the dashboard; agents use `claude-manager browser`.";
const OWNER_PAGE: Caller = { agent: false, id: null, by: "dashboard" };
/** The agent name `browser login` gives its session. */
const LOGIN_AGENT = "owner";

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
};

/** The page's view of one stored session. */
export function sessionView(s: StoredSession, handBackAt: number | null = null): BrowserSessionView {
  return {
    id: s.id, owner: { callerId: null, agent: s.owner.agent, task: maskPaths(s.owner.task) }, profile: s.profile, clone: s.clone,
    streamPort: null, daemonPid: null, createdAt: s.createdAt, lastBeat: s.lastBeat, lastAction: s.lastAction, url: s.url,
    control: s.control, attention: s.attention === null ? null : maskPaths(s.attention), headed: s.headed,
    ownerSince: s.ownerSince ?? null, warning: s.warning ? maskPaths(s.warning) : null, handBackAt,
    needsYou: s.attention && s.needsYouAt ? { reason: maskPaths(s.attention), at: s.needsYouAt } : null,
  };
}

let shared: BrowserDeps | undefined;
/** The browser wiring the API and the broker use; tests replace `deps`. */
export const browserApiDeps: { deps: () => BrowserDeps; login: LoginOpts } = { deps: () => (shared ??= realDeps()), login: {} };

const isWrite = (method: string, p: string) => (method === "POST" && LOGIN_RE.test(p)) || (method === "DELETE" && (SESSION_RE.test(p) || PROFILE_RE.test(p)));

function read(url: URL): Response {
  const path = trim(url.pathname);
  if (path === SESSIONS_PATH) return Response.json({ sessions: readSessions().map((s) => sessionView(s)) });
  if (path === PROFILES_PATH) return Response.json({ profiles: listProfiles().map((p) => ({ ...p, note: maskPaths(p.note) })) });
  return fail(STATUS.notFound, `unknown endpoint ${path}`);
}

async function login(name: string, body: unknown, caller: Caller): Promise<Response> {
  if (!PROFILE_NAME_RE.test(name)) return fail(STATUS.badRequest, BAD_PROFILE);
  const url = (body as { url?: unknown } | null)?.url;
  if (url !== undefined && typeof url !== "string") return fail(STATUS.badRequest, "url: expected a string");
  if (listProfiles().find((p) => p.name === name)?.heldBy) return fail(STATUS.conflict, `profile ${name} is in use by another browser right now, so a login would be lost; close that browser first`);
  // The CLI's own login flow, in the background: it opens the headed window (refusing a busy profile's copy), keeps the
  // session from looking idle while the window is open, and records lastLoginAt once the owner closes it. Its first
  // `out` line means the window is open; a failure before that is this request's answer.
  let opened!: () => void;
  const ready = new Promise<"open">((r) => (opened = () => r("open")));
  const io: BrowserIo = { deps: browserApiDeps.deps(), caller, out: () => opened(), err: (t) => console.warn(`dashboard: browser login ${name}: ${t}`) };
  const run = runLogin(url ? [name, url] : [name], io, browserApiDeps.login);
  await Promise.race([ready, run]);
  run.catch((err: Error) => console.warn(`dashboard: browser login ${name}: ${err.message}`));
  const rec = readSessions().filter((s) => s.profile === name && s.headed && s.owner.agent === LOGIN_AGENT).at(-1);
  return Response.json({ session: rec ? sessionView(rec) : null });
}

async function close(id: string, caller: Caller): Promise<Response> {
  if (!isSessionId(id)) return fail(STATUS.badRequest, "id: expected a browser session id (b-...)");
  if (!(await closeById(id, caller, browserApiDeps.deps()))) return fail(STATUS.notFound, `no browser session ${id}`);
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
  read: (_db, url) => read(url),
  async write(req, _db, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWrite(req.method, trim(pathname)) });
    if (!checked.ok) return checked.res;
    const caller = callerOfRequest(req);
    if (caller?.agent) return fail(FORBIDDEN, BROWSER_AGENT_REFUSED);
    const path = trim(pathname);
    try {
      const name = LOGIN_RE.exec(path)?.[1];
      if (name !== undefined) return await login(decodeURIComponent(name), checked.body, caller ?? OWNER_PAGE);
      const profile = PROFILE_RE.exec(path)?.[1];
      if (profile !== undefined) return await removeNamed(decodeURIComponent(profile));
      return await close(decodeURIComponent(SESSION_RE.exec(path)![1]!), caller ?? OWNER_PAGE);
    } catch (err) {
      return hostErrorResponse(err, `${req.method} ${path}`);
    }
  },
};
