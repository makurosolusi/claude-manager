import { auditBrowser, hostPath } from "../browser/browser.audit.ts";
import { PROFILE_NAME_RE } from "../browser/browser.paths.ts";
import { sitePermissions } from "../browser/browser.permissions.ts";
import { isPermissionName, originOf, PERMISSION_ANSWERS, type PermissionAnswer } from "../browser/browser.permissions.text.ts";
import { isDashboardAddress } from "../browser/browser.dashboard.ts";
import { isSessionId, readSession, readSessions, type StoredSession } from "../browser/browser.registry.ts";
import type { Caller } from "../control/control.caller.ts";
import { hostOf } from "./access.guard.ts";
import { PermissionError, type PermissionWatch } from "./browser.permissions.ts";
import { inFirstOpen } from "./browser.upstream.ts";
import { fail, STATUS } from "./policy.api.ts";
import { LOCAL_HOSTS } from "./write.guard.ts";

// Owner only (routed and guarded by browser.api.ts, which refuses every agent before these run):
//   POST /api/browser/sessions/:id/permission { ask, answer: "allow" | "once" | "block" } -> { origin, wants }
//   GET  /api/browser/profiles/:name/permissions -> { permissions: SitePermission[] }
//   POST /api/browser/profiles/:name/permissions { origin, name, setting: "allow" | "block" | null } -> { permissions }

export const PERMISSION_RE = /^\/api\/browser\/sessions\/([^/]+)\/permission$/;
export const SITE_PERMISSIONS_RE = /^\/api\/browser\/profiles\/([^/]+)\/permissions$/;
const NO_DASHBOARD = "site permissions are not available on this dashboard";

/** An agent's browser that is opening or reconnecting cannot be looked into for a moment: look again this often, this long. */
export const unsureWait = { stepMs: 150, maxMs: 3000 };

/** The watcher of the running broker, set while it runs: it holds the browsers' connections. */
export const permissionTarget: { watch: PermissionWatch | null } = { watch: null };

/** An agent's browser that shows this dashboard, at the address `host` of this request or any other the dashboard has; `sure` false: cannot tell. */
async function agentOnDashboard(watch: PermissionWatch | null, host: string, harmless?: (s: StoredSession) => boolean): Promise<{ id: string; sure: boolean } | null> {
  const port = /:(\d+)$/.exec(host)?.[1];
  const hosts = new Set([host, ...(port ? LOCAL_HOSTS.map((h) => `${h}:${port}`) : [])]);
  const has = (h: string) => hosts.has(h) || isDashboardAddress(h);
  if (watch) return watch.agentShowing({ has }, harmless);
  const open = readSessions().filter((s) => s.control === "agent"); // no connection to any browser: only what their files say
  const on = open.find((s) => has(s.url.split("/")[0]!));
  return on ? { id: on.id, sure: true } : open[0] ? { id: open[0].id, sure: false } : null;
}

/**
 * For routes with what no agent may see (the private chat between people): the refusal while an agent's browser shows this
 * dashboard, or while that cannot be told, since its requests look like the owner's. Null when the request may go on.
 */
export async function refuseWhileAgentWatches(req: Request): Promise<Response | null> {
  const found = await agentOnDashboard(permissionTarget.watch, hostOf(req));
  if (!found) return null;
  const why = found.sure
    ? `The agent's browser ${found.id} has this dashboard open, so your chats stay hidden. Close that browser or take it over, then try again.`
    : `Cannot see right now what the agent's browser ${found.id} shows, so your chats stay hidden. Try again in a moment, or close that browser or take it over.`;
  return fail(STATUS.conflict, why);
}

/**
 * A browser still in its own first open, with no command counted yet, has run nothing of the agent's that could press
 * a button. The count matters: a read-only `wait --fn` runs script and leaves the record looking like a first open.
 */
const untouched = (s: StoredSession): boolean => inFirstOpen(s, Date.now()) && !s.loop;

/**
 * An agent's browser that shows this dashboard could press Allow like the owner does, and the request would look the
 * same. While one does, or when that cannot be checked, nothing is allowed here: the refusal, else null.
 * Without a watcher only a sure find refuses: nothing can be checked then, and a browser held for this very answer is open.
 */
export async function sharedWithAgent(watch: PermissionWatch | null, host: string): Promise<Response | null> {
  let found = await agentOnDashboard(watch, host, untouched);
  for (const until = Date.now() + unsureWait.maxMs; watch && found && !found.sure && Date.now() < until; ) {
    await Bun.sleep(unsureWait.stepMs);
    found = await agentOnDashboard(watch, host, untouched);
  }
  if (!found || (!watch && !found.sure)) return null;
  const why = found.sure
    ? `The agent's browser ${found.id} has this dashboard open, so this click cannot be told from the agent's. Take that browser over or close it, then allow again.`
    : `Cannot see right now what the agent's browser ${found.id} shows, so this click cannot be told from the agent's. Try again in a moment, or take that browser over or close it.`;
  return fail(STATUS.conflict, why, found.sure ? "agent-on-dashboard" : "agent-unseen");
}

function asResponse(e: unknown): Response {
  if (e instanceof PermissionError) return fail(e.status, e.message);
  throw e;
}

/** The owner's answer to a site's question. */
export async function permissionRoute(id: string, body: unknown, host: string, caller: Caller): Promise<Response> {
  if (!isSessionId(id)) return fail(STATUS.badRequest, "id: expected a browser session id (b-...)");
  const b = (body ?? {}) as { ask?: unknown; answer?: unknown };
  if (typeof b.ask !== "string") return fail(STATUS.badRequest, "ask: expected the question's id");
  if (!(PERMISSION_ANSWERS as readonly unknown[]).includes(b.answer)) return fail(STATUS.badRequest, `answer: one of ${PERMISSION_ANSWERS.join(", ")}`);
  const answer = b.answer as PermissionAnswer;
  const rec = readSession(id);
  if (!rec) return fail(STATUS.notFound, `no browser session ${id}`);
  const { watch } = permissionTarget;
  if (!watch) return fail(STATUS.conflict, NO_DASHBOARD);
  const shared = answer === "block" ? null : await sharedWithAgent(watch, host);
  if (shared) return shared;
  try {
    const done = await watch.answer(id, b.ask, answer);
    auditBrowser({ verb: "permission", decision: answer === "block" ? "deny" : "allow", session: id, profile: rec.profile, agent: rec.owner.agent, target: hostPath(done.origin), callerId: caller.id, by: caller.id, note: `${answer}:${done.wants.join(".")}` }); // no spaces or commas: the audit drops such a note
    return Response.json(done);
  } catch (e) {
    return asResponse(e);
  }
}

/** What a profile remembers. */
export function sitePermissionsRead(profile: string): Response {
  if (!PROFILE_NAME_RE.test(profile)) return fail(STATUS.badRequest, "profile: lowercase letters, digits, - and _, up to 32");
  return Response.json({ permissions: sitePermissions(profile) });
}

/** The owner changes or forgets one remembered answer. */
export async function sitePermissionsRoute(profile: string, body: unknown, host: string, caller: Caller): Promise<Response> {
  const b = (body ?? {}) as { origin?: unknown; name?: unknown; setting?: unknown };
  if (!PROFILE_NAME_RE.test(profile)) return fail(STATUS.badRequest, "profile: lowercase letters, digits, - and _, up to 32");
  if (typeof b.origin !== "string" || originOf(b.origin) !== b.origin) return fail(STATUS.badRequest, "origin: expected a site such as https://example.com");
  if (!isPermissionName(b.name)) return fail(STATUS.badRequest, "name: not a permission");
  if (b.setting !== "allow" && b.setting !== "block" && b.setting !== null) return fail(STATUS.badRequest, 'setting: "allow", "block" or null');
  const { watch } = permissionTarget;
  if (!watch) return fail(STATUS.conflict, NO_DASHBOARD);
  const shared = b.setting === "allow" ? await sharedWithAgent(watch, host) : null;
  if (shared) return shared;
  await watch.change(profile, b.origin, b.name, b.setting);
  // Forgetting gives and refuses nothing: the site asks again.
  const decision = b.setting === null ? "ask" : b.setting === "block" ? "deny" : "allow";
  auditBrowser({ verb: "permission", decision, session: "", profile, agent: "owner", target: hostPath(b.origin), callerId: caller.id, by: caller.id, note: `${b.setting ?? "forget"}:${b.name}` });
  return Response.json({ permissions: sitePermissions(profile) });
}
