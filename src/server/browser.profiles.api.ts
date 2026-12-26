import { historyReaches, historySessions, recentPages } from "../browser/browser.history.ts";
import { OWNER_AGENT } from "../browser/browser.owner.ts";
import { PROFILE_NAME_RE } from "../browser/browser.paths.ts";
import { listProfiles, noteProfile, type ProfileInfo } from "../browser/browser.profiles.ts";
import { measureStale } from "../browser/browser.profiles.size.ts";
import { keepReason, LEFTOVER_DAYS, type KeepReason } from "../browser/browser.profiles.keep.ts";
import { NO_SUCH_PROFILE, PANEL_PROFILE, PROFILE_IN_USE, restoreProfiles, trashProfiles } from "../browser/browser.profiles.trash.ts";
import { readSessions } from "../browser/browser.registry.ts";
import { VIDEO_PROFILE } from "../browser/browser.types.ts";
import { CliError } from "../cli.error.ts";
import { intOf } from "./browser.ledger.api.ts";
import { fail, STATUS, trim } from "./policy.api.ts";
import { isPrivacy, maskPaths } from "./privacy.state.ts";

// The saved profiles and the recent pages of the Browser page; every write is the owner's (browser.api.ts checks that):
//   GET    /api/browser/profiles             -> { profiles: ProfileView[] }
//   GET    /api/browser/recent?limit=8       -> { recent: RecentPage[], places: { target, count }[] } (a picture: the history thumbs route)
//   POST   /api/browser/profiles/trash       { names } -> { batch, moved, bytes, skipped: { name, reason }[] }
//   POST   /api/browser/profiles/restore     { batch } -> { restored }
//   POST   /api/browser/profiles/:name/note  { note }  -> { profile }
//   DELETE /api/browser/profiles/:name       -> { removed: name } (to the Trash; 409 while a session uses it)

export interface ProfileView extends ProfileInfo {
  /** Sessions recorded in history. */
  sessions: number;
  /** Who drove the newest of them. */
  lastBy: { by: string | null; agent: string } | null;
  /** The app's own profile (the Workspace video panel): never a leftover, and not moved by the trash route. */
  own: boolean;
  /** The owner drove it, or we cannot know (untracked and older than history holds, or unreadable): it may hold a login. */
  ownerUsed: boolean;
}

type Usage = Pick<ProfileView, "sessions" | "lastBy" | "ownerUsed">;
const UNUSED: Usage = { sessions: 0, lastBy: null, ownerUsed: false };

/** What history knows per profile; null when it cannot be read. */
async function usageByProfile(): Promise<Map<string, Usage> | null> {
  const used = new Map<string, Usage>();
  try {
    for (const { session: s } of await historySessions(liveIds())) {
      // Newest first: the first one seen says who drove it last.
      const u = used.get(s.profile) ?? { ...UNUSED, lastBy: { by: s.by ?? null, agent: s.agent } };
      used.set(s.profile, { ...u, sessions: u.sessions + 1, ownerUsed: u.ownerUsed || s.agent === OWNER_AGENT });
    }
  } catch (err) {
    console.warn(`browser: history unreadable, no profile is offered as a leftover: ${(err as Error).message}`);
    return null;
  }
  return used;
}

export const PROFILES_PATH = "/api/browser/profiles";
export const RECENT_PATH = "/api/browser/recent";
export const PROFILE_RE = /^\/api\/browser\/profiles\/([^/]+)$/;
const TRASH_PATH = `${PROFILES_PATH}/trash`;
const RESTORE_PATH = `${PROFILES_PATH}/restore`;
const NOTE_RE = /^\/api\/browser\/profiles\/([^/]+)\/note$/;
const BAD_PROFILE = "profile: lowercase letters, digits, - and _, up to 32";
export const NOTE_MAX = 200;
const NAMES_MAX = 200;
const RECENT_DEFAULT = 8;
const RECENT_MAX = 24;

export const isProfilesWrite = (method: string, p: string) =>
  (method === "POST" && (p === TRASH_PATH || p === RESTORE_PATH || NOTE_RE.test(p))) || (method === "DELETE" && PROFILE_RE.test(p));

const liveIds = () => new Set(readSessions().map((s) => s.id));
const view = (p: ProfileInfo): ProfileInfo => ({ ...p, note: maskPaths(p.note) });

async function profileViews(): Promise<ProfileView[]> {
  const profiles = listProfiles();
  measureStale(profiles.map((p) => p.name));
  const used = await usageByProfile();
  return profiles.map((p): ProfileView => {
    const u = used?.get(p.name) ?? UNUSED;
    const ownerUsed = u.ownerUsed || !!p.ownerUsedAt || (!p.ownerTracked && (!used || !historyReaches(p.createdAt)));
    return { ...view(p), ...u, ownerUsed, own: p.name === VIDEO_PROFILE };
  });
}

export const profilesResponse = async (): Promise<Response> => Response.json({ profiles: await profileViews() });

/** Targets are host+path as History lists them; privacy mode changes neither, and pictures stay behind the thumbs route. */
export async function recentResponse(url: URL): Promise<Response> {
  const limit = intOf(url.searchParams.get("limit"), RECENT_DEFAULT);
  if (limit === null) return fail(STATUS.badRequest, "limit: a whole number");
  return Response.json(await recentPages(Math.min(Math.max(1, limit), RECENT_MAX), liveIds()));
}

async function remove(name: string): Promise<Response> {
  if (!PROFILE_NAME_RE.test(name)) return fail(STATUS.badRequest, BAD_PROFILE);
  const [skip] = (await trashProfiles([name], { own: true })).skipped;
  if (!skip || skip.reason === NO_SUCH_PROFILE) return Response.json({ removed: name });
  if (skip.reason === PROFILE_IN_USE) return fail(STATUS.conflict, `profile ${name} is ${skip.reason}`);
  throw new Error(`remove browser profile ${name}: ${skip.reason}`);
}

const KEPT: Record<KeepReason, string> = {
  default: "the default profile", panel: PANEL_PROFILE, "in-use": PROFILE_IN_USE, login: "a login is recorded", note: "it has a note",
  untracked: "it may hold a login of yours", owner: "you have used it", recent: `used in the last ${LEFTOVER_DAYS} days`,
};

/** The page's suggestion may be old: what no longer qualifies now stays, with the reason. */
async function judged(names: readonly string[]): Promise<{ name: string; reason: string }[]> {
  const views = new Map((await profileViews()).map((v) => [v.name, v]));
  return [...new Set(names)].flatMap((name) => {
    const v = views.get(name);
    const why = v ? keepReason(v, Date.now()) : null;
    return why ? [{ name, reason: KEPT[why] }] : [];
  });
}

async function trash(body: unknown): Promise<Response> {
  const { names, picked } = (body ?? {}) as { names?: unknown; picked?: unknown };
  if (!Array.isArray(names) || !names.length || names.length > NAMES_MAX) return fail(STATUS.badRequest, `names: 1 to ${NAMES_MAX} profile names`);
  if (!names.every((n): n is string => typeof n === "string" && PROFILE_NAME_RE.test(n))) return fail(STATUS.badRequest, BAD_PROFILE);
  // One profile the owner chose in its own menu is his call; everything else is judged again.
  const kept = picked === true && names.length === 1 ? [] : await judged(names);
  const out = await trashProfiles(names.filter((n) => !kept.some((k) => k.name === n)));
  return Response.json({ ...out, skipped: [...kept, ...out.skipped] });
}

async function restore(body: unknown): Promise<Response> {
  const batch = (body as { batch?: unknown } | null)?.batch;
  if (typeof batch !== "string") return fail(STATUS.badRequest, "batch: the id a move to the Trash answered");
  try {
    return Response.json(await restoreProfiles(batch));
  } catch (err) {
    if (err instanceof CliError && err.reason === "invalid") return fail(STATUS.badRequest, err.message);
    if (err instanceof CliError && err.reason === "not_found") return fail(STATUS.notFound, err.message);
    throw err;
  }
}

async function note(name: string, body: unknown): Promise<Response> {
  if (!PROFILE_NAME_RE.test(name)) return fail(STATUS.badRequest, BAD_PROFILE);
  // The page was sent the masked note; saving it back would replace the real text with the mask.
  if (isPrivacy()) return fail(STATUS.conflict, "notes cannot be edited in privacy mode");
  const text =(body as { note?: unknown } | null)?.note;
  if (typeof text !== "string" || text.trim().length > NOTE_MAX) return fail(STATUS.badRequest, `note: text of at most ${NOTE_MAX} characters`);
  if (!listProfiles().some((p) => p.name === name)) return fail(STATUS.notFound, `no profile ${name}`);
  return Response.json({ profile: view(await noteProfile(name, { note: text.trim() })) });
}

/** One write that isProfilesWrite matched, its caller and body already checked. */
export function profilesWrite(path: string, body: unknown): Promise<Response> {
  const p = trim(path);
  if (p === TRASH_PATH) return trash(body);
  if (p === RESTORE_PATH) return restore(body);
  const noted = NOTE_RE.exec(p)?.[1];
  if (noted !== undefined) return note(decodeURIComponent(noted), body);
  return remove(decodeURIComponent(PROFILE_RE.exec(p)![1]!));
}
