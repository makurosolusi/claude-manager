import { CliError } from "../cli.error.ts";
import type { Caller } from "../control/control.caller.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import { PROFILE_NAME_RE } from "./browser.paths.ts";
import { listProfiles, markOwnerUsed, noteProfile } from "./browser.profiles.ts";
import { readSession, updateSession, type StoredSession } from "./browser.registry.ts";
import { BLANK_URL, closeById, openSession } from "./browser.session.ts";
import { VIDEO_PROFILE, type AttachedAgent } from "./browser.types.ts";
import type { BreakSite } from "../web/lib/break.site.ts";

// Owner-started sessions (browser v2): the owner opens a browser from the dashboard (New browser, Log in to a profile),
// holds it from the start, and one agent may attach to it. See docs/browser.md "Sessions the owner starts".

/** The agent name an owner-started session shows. */
export const OWNER_AGENT = "owner";
/** The task a Log in session shows on its tile. */
export const LOGIN_TASK = "log in by hand";

export interface OwnerOpen {
  profile: string;
  /** http(s) only; about:blank when absent. */
  url?: string;
  /** Log in to a profile: refused on a busy profile (the login would land in a copy and be lost); Done records lastLoginAt. */
  login?: boolean;
  /** The short-video session: the site it starts on. */
  videoSite?: BreakSite;
}

const inUse = (profile: string) =>
  new CliError(`profile ${profile} is in use by another browser right now, so a login would be lost; close that browser first`, 1, "conflict");

/** Opens a headless browser for the owner, held by them from the start; a new profile name creates the profile. */
export async function openAsOwner(o: OwnerOpen, caller: Caller, deps: BrowserDeps): Promise<StoredSession> {
  if (!PROFILE_NAME_RE.test(o.profile)) throw new CliError("profile: lowercase letters, digits, - and _, up to 32");
  const login = !!o.login;
  if (login && listProfiles().find((p) => p.name === o.profile)?.heldBy) throw inUse(o.profile);
  const rec = await openSession(
    { url: o.url ?? BLANK_URL, profile: o.profile, task: login ? LOGIN_TASK : "", agent: OWNER_AGENT, owner: { by: caller.by, login, videoSite: o.videoSite } },
    caller,
    deps,
  );
  // A profile taken between the check and the open still lands in a copy: close it rather than lose the login.
  if (login && rec.clone) {
    await closeById(rec.id, caller, deps);
    throw inUse(o.profile);
  }
  noteOwnerUse(rec);
  return rec;
}

/**
 * The owner drives this session: remember it on the profile. A copy is thrown away at close, so it does not count.
 * Not awaited, and a failure is only logged: it must never delay or undo what the owner asked for.
 */
export function noteOwnerUse(rec: Pick<StoredSession, "id" | "profile" | "clone">): void {
  if (rec.clone) return;
  // One retry: a tracked profile with a lost mark would read as never used by him.
  markOwnerUsed(rec.profile).catch(() => markOwnerUsed(rec.profile)).catch((err: Error) => console.warn(`browser: owner use of profile ${rec.profile} (session ${rec.id}) not recorded: ${err.message}`));
}

/** True when the session was started by the owner (files from before v2 have no startedBy: an agent's). */
export const isOwnerStarted = (rec: { startedBy?: string }) => rec.startedBy === "owner";

/**
 * Lets an agent use an owner-started session: the first agent to touch it is recorded as attached, under the session
 * lock, so two agents racing cannot both claim it. Returns the attached agent, or null when another agent holds it,
 * it is a Log in session, or the session is gone.
 */
export function claimAttach(id: string, caller: Caller): AttachedAgent | null {
  if (caller.id === null) return null;
  let got: AttachedAgent | null = null;
  updateSession(id, (s) => {
    // A Log in session holds what the owner types (a password `get value` would read back): no agent ever attaches.
    // The video profile is private too: what the owner watches is his alone.
    if (!isOwnerStarted(s) || s.login || s.profile === VIDEO_PROFILE) return;
    if (!s.attached) s.attached = { callerId: caller.id, agent: caller.managerAgent ?? "agent" };
    if (s.attached.callerId === caller.id) got = s.attached;
  });
  return got;
}

/**
 * Closes a session from the dashboard (Close, or Done on a Log in session). A Log in session also records the
 * profile's lastLoginAt. False when there is no such session.
 */
export async function finishSession(id: string, caller: Caller, deps: BrowserDeps): Promise<boolean> {
  const rec = readSession(id);
  if (!rec) return false;
  if (!(await closeById(id, caller, deps))) return false;
  if (rec.login) await noteProfile(rec.profile, { lastLoginAt: new Date(deps.now()).toISOString() });
  return true;
}
