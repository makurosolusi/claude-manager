import { auditBrowser, hostPath } from "../browser/browser.audit.ts";
import { PROFILE_NAME_RE } from "../browser/browser.paths.ts";
import { sitePermissions } from "../browser/browser.permissions.ts";
import { isPermissionName, originOf, PERMISSION_ANSWERS, type PermissionAnswer } from "../browser/browser.permissions.text.ts";
import { isSessionId, readSession } from "../browser/browser.registry.ts";
import type { Caller } from "../control/control.caller.ts";
import { PermissionError, type PermissionWatch } from "./browser.permissions.ts";
import { fail, STATUS } from "./policy.api.ts";
import { LOCAL_HOSTS } from "./write.guard.ts";

// Owner only (routed and guarded by browser.api.ts, which refuses every agent before these run):
//   POST /api/browser/sessions/:id/permission { ask, answer: "allow" | "once" | "block" } -> { origin, wants }
//   GET  /api/browser/profiles/:name/permissions -> { permissions: SitePermission[] }
//   POST /api/browser/profiles/:name/permissions { origin, name, setting: "allow" | "block" | null } -> { permissions }

export const PERMISSION_RE = /^\/api\/browser\/sessions\/([^/]+)\/permission$/;
export const SITE_PERMISSIONS_RE = /^\/api\/browser\/profiles\/([^/]+)\/permissions$/;
const NO_DASHBOARD = "site permissions are not available on this dashboard";

/** The watcher of the running broker, set while it runs: it holds the browsers' connections. */
export const permissionTarget: { watch: PermissionWatch | null } = { watch: null };

/**
 * An agent's browser that shows this dashboard could press Allow like the owner does, and the request would look the
 * same. While one does, or when that cannot be checked, nothing is allowed here: the refusal, else null.
 */
async function sharedWithAgent(watch: PermissionWatch, host: string): Promise<Response | null> {
  const port = /:(\d+)$/.exec(host)?.[1];
  const found = await watch.agentShowing(new Set([host, ...(port ? LOCAL_HOSTS.map((h) => `${h}:${port}`) : [])]));
  if (!found) return null;
  const why = found.sure
    ? `The agent's browser ${found.id} has this dashboard open, so this click cannot be told from the agent's. Take that browser over or close it, then allow again.`
    : `Cannot see right now what the agent's browser ${found.id} shows, so this click cannot be told from the agent's. Try again in a moment, or take that browser over or close it.`;
  return fail(STATUS.conflict, why);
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
    auditBrowser({ verb: "permission", decision: answer === "block" ? "deny" : "allow", session: id, profile: rec.profile, agent: rec.owner.agent, target: hostPath(done.origin), callerId: caller.id, by: caller.id, note: `${answer}: ${done.wants.join(", ")}` });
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
  auditBrowser({ verb: "permission", decision, session: "", profile, agent: "owner", target: hostPath(b.origin), callerId: caller.id, by: caller.id, note: `${b.setting ?? "forget"}: ${b.name}` });
  return Response.json({ permissions: sitePermissions(profile) });
}
