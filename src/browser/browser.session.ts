import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../cli.error.ts";
import type { Caller } from "../control/control.caller.ts";
import { adBlockOn, blockedOpenError } from "./browser.adblock.ts";
import { askScriptArgs } from "./browser.ask.script.ts";
import { auditBrowser, driverOf, hostPath } from "./browser.audit.ts";
import { captureThumb } from "./browser.history.ts";
import { closeSession, keepRelease } from "./browser.close.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import { ensureDownloadsDir } from "./browser.downloads.ts";
import { openPage, STILL_LOADING_NOTE } from "./browser.goto.ts";
import { buildLaunchArgs, downloadPathArgs, ensureLaunchConfig } from "./browser.launch.ts";
import { DASHBOARD_REFUSED, showsDashboard } from "./browser.dashboard.ts";
import { openedTitle } from "./browser.observe.ts";
import { noteOwnerUse } from "./browser.profiles.ts";
import { freshSeen } from "./browser.seen.ts";
import { VIDEO_PROFILE } from "./browser.types.ts";
import type { BreakSite } from "../web/lib/break.site.ts";
import { claimSession, readSession, readSessions, removeSession, updateSession, type StoredSession } from "./browser.registry.ts";

const DEFAULT_PROFILE = "default";
const DEFAULT_AGENT = "agent";
const MB = 1024 * 1024;
/** Memory one browser costs (measured ~600 MB, wave 0), with headroom. */
export const SESSION_MEM_BYTES = 700 * MB;
const MEM_SHARE = 0.5;
export const CAP_MIN = 2;
export const CAP_MAX = 8;
/** A session idle this long, and not under owner control, may be closed to make room for its owner's new one. */
export const AUTO_CLOSE_IDLE_MS = 2 * 60_000;

/** Most browsers at once: half the memory over 700 MB each, between 2 and 8. Not a setting. */
export const sessionCap = (totalMem: number): number => Math.min(CAP_MAX, Math.max(CAP_MIN, Math.floor((totalMem * MEM_SHARE) / SESSION_MEM_BYTES)));

export interface OpenOpts {
  url: string;
  profile?: string;
  task?: string;
  agent?: string;
  headed?: boolean;
  /** `--with-ads`: this one session loads ads and trackers. */
  withAds?: boolean;
  /** Set when the owner opens it from the dashboard: control is theirs from the start; `by` is who asked. */
  owner?: { by: string; login: boolean; videoSite?: BreakSite };
}

/** Where an owner-started session opens when no address is given; only the owner's open may use it. */
export const BLANK_URL = "about:blank";
/** The id part of owner-started sessions: b-owner-N. */
export const OWNER_KEY = "owner";

const failText = (r: { out: string; err: string }) => (r.err.trim() || r.out.trim() || "no output").split("\n")[0]!.slice(0, 300);

/** True only when `stream status --json` states the stream is off; anything else (not JSON, no `enabled`) is not proof. */
function saysStreamOff(out: string): boolean {
  try {
    return (JSON.parse(out) as { data?: { enabled?: unknown } } | null)?.data?.enabled === false;
  } catch {
    return false; // the failed disable stays the error
  }
}

/**
 * Turns the session's stream off; null when it is off, else why not. agent-browser exits 1 when the stream is off
 * already (a dashboard viewer turned it off, or it never started), so a failed disable counts only if it is still on.
 */
export async function streamOff(run: BrowserDeps["run"], id: string): Promise<string | null> {
  const off = await run(["--session", id, "stream", "disable"]);
  if (off.code === 0) return null;
  const status = await run(["--session", id, "stream", "status", "--json"]);
  return status.code === 0 && saysStreamOff(status.out) ? null : failText(off);
}

/** Accepts only http and https URLs (not file:, chrome:, javascript:); no host blocklist, localhost test pages are a real use. */
export function checkUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new CliError(`not a URL: ${JSON.stringify(raw.slice(0, 100))}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new CliError(`only http and https URLs can be opened, not ${u.protocol}`);
  return u;
}

const sameOwner = (a: StoredSession, callerId: string | null) => (a.owner.callerId ?? null) === callerId;

/** Every open browser's id: our sessions, then the detected ones (browser.seen.ts) the scan saw lately. */
const openIds = (now: number) => [...readSessions().map((s) => s.id), ...freshSeen(now).map((s) => s.id)];

/** Makes room under the cap: closes the caller's longest-idle eligible session, or refuses and lists the ids. */
async function makeRoom(callerId: string | null, cap: number, deps: BrowserDeps): Promise<void> {
  const live = readSessions();
  const now = deps.now();
  const idle = live
    .filter((s) => sameOwner(s, callerId) && s.control !== "owner" && now - s.lastBeat > AUTO_CLOSE_IDLE_MS)
    .sort((a, b) => a.lastBeat - b.lastBeat)[0];
  // Closing one of ours only helps while detected browsers leave a slot for it; they themselves are never closed here.
  if (!idle || live.length - 1 >= cap) throw new CliError(`At most ${sessionCap(deps.totalMem())} browsers at once and none of yours is idle: ${openIds(now).join(", ")}. Close one with \`claude-manager browser close <id>\`.`, 1, "conflict");
  await closeSession(idle, deps);
  auditBrowser({ verb: "close", decision: "allow", session: idle.id, profile: idle.profile, agent: idle.owner.agent, target: idle.url, callerId, by: driverOf(idle), note: "cap" });
}

/** The daemon pid agent-browser wrote for this session, null when there is no pid file. */
function readDaemonPid(id: string, deps: BrowserDeps): number | null {
  try {
    const n = Number.parseInt(readFileSync(join(deps.abHome(), `${id}.pid`), "utf8").trim(), 10);
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`cannot read the daemon pid of ${id}: ${(e as Error).message}`);
  }
}

/** Launches the session (stealth flags, the profile, stream off, pid recorded) and returns its record; undoes it all if any step fails. */
export async function openSession(o: OpenOpts, caller: Caller, deps: BrowserDeps): Promise<StoredSession & { title?: string }> {
  const href = o.owner && o.url === BLANK_URL ? BLANK_URL : checkUrl(o.url).href;
  const profile = o.profile ?? DEFAULT_PROFILE;
  const isPrivate = profile === VIDEO_PROFILE;
  if (isPrivate && caller.agent) throw new CliError(`Profile ${VIDEO_PROFILE} is the owner's own; agents never use it. Leave out --profile.`, 1, "conflict", "forbidden");
  const agent = o.agent ?? caller.managerAgent ?? DEFAULT_AGENT;
  const cap = sessionCap(deps.totalMem());
  const now = deps.now();
  // Only for a browser without a window that an agent starts; the owner's own are never changed.
  const blockAds = caller.agent && !o.owner && !o.headed && !o.withAds && adBlockOn();
  const make = (id: string): StoredSession => ({
    id, owner: { callerId: o.owner ? null : caller.id, agent, task: o.task ?? "" }, profile, clone: null, streamPort: null, daemonPid: null,
    // `acting` stays set until the launch and its `stream disable` are done: a dashboard viewer waits for it before it
    // touches the stream (browser.upstream.ts); a takeover waits for it like for any verb.
    createdAt: now, lastBeat: now, lastAction: "open", acting: now, url: href === BLANK_URL || isPrivate ? BLANK_URL : hostPath(href), control: "agent", attention: null, headed: !!o.headed,
    ...(blockAds && { adsBlocked: true }),
    ...(o.owner?.videoSite && { videoSite: o.owner.videoSite }),
    ...(o.owner && { control: "owner" as const, controlBy: `dashboard:${o.owner.by}`, ownerSince: now, startedBy: "owner" as const, attached: null, login: o.owner.login }),
  });
  // The cap check and the claim are one locked step; if full, make room (a slow close, outside the lock) and claim again.
  // The owner's open never closes an agent's browser to make room: it is refused with the open ids instead.
  // Detected browsers we did not start take slots too (they are never closed to make room).
  const key = o.owner ? OWNER_KEY : caller.id;
  const room = Math.max(0, cap - freshSeen(now).length);
  let rec = claimSession(key, make, room);
  if (!rec && !o.owner) {
    await makeRoom(caller.id, room, deps);
    rec = claimSession(key, make, room);
  }
  if (!rec) throw new CliError(`At most ${cap} browsers at once: ${openIds(now).join(", ")}. Close one with \`claude-manager browser close <id>\`.`, 1, "conflict");
  const sid = rec.id;
  let held: Awaited<ReturnType<BrowserDeps["profiles"]["acquireProfile"]>>;
  try {
    held = await deps.profiles.acquireProfile(profile, sid);
  } catch (e) {
    removeSession(sid);
    throw e instanceof CliError ? e : new CliError(`cannot use profile ${profile}: ${(e as Error).message}`);
  }
  let title: string | undefined;
  let loading = false;
  try {
    ensureLaunchConfig();
    const launch = [...buildLaunchArgs({ session: sid, profileDir: held.dir, chrome: await deps.chrome(), headed: !!o.headed, startedBy: rec.startedBy, video: !!rec.videoSite, blockAds }),...downloadPathArgs(ensureDownloadsDir(sid)), ...(o.headed ? [] : askScriptArgs())];
    const opened = await openPage(deps, [...launch, "open", href]);
    if (opened.code !== 0) throw new CliError(`could not open ${rec.url}: ${(blockAds && blockedOpenError(href)) || failText(opened)}`);
    if (!isPrivate) title = openedTitle(opened.out);
    loading = opened.out.includes(STILL_LOADING_NOTE);
    // A redirect can lead an agent's page to the owner's dashboard: close it before a thumbnail of it is kept.
    if (caller.agent && (await showsDashboard(sid, href, deps))) throw new CliError(DASHBOARD_REFUSED, 1, "conflict", "forbidden");
    // The stream is on from launch on a random loopback port (wave 0, S3); only a viewer turns it on.
    const on = await streamOff(deps.run, sid);
    if (on !== null) throw new CliError(`could not turn off the live stream of ${sid}: ${on}`);
  } catch (e) {
    await undoOpen(sid, held, deps, e);
    throw e;
  }
  keepRelease(sid, () => held.release());
  const done = updateSession(sid, (r) => {
    r.clone = held.clone;
    r.warning = held.warning ?? null;
    r.daemonPid = readDaemonPid(sid, deps);
    r.acting = null;
    if (title) r.title = title;
  });
  // A visible window lets the owner log in without ever taking over.
  if (o.headed) noteOwnerUse({ id: sid, profile, clone: held.clone });
  const thumb = await captureThumb(sid, deps.now(), deps);
  auditBrowser({ verb: "open", decision: "allow", session: sid, profile, agent, target: rec.url, callerId: caller.id, by: driverOf(rec), thumb });
  // Told to the agent that asked, through the note `browser open` prints; not stored, so it does not stay on the session.
  const warning = loading && caller.agent ? [held.warning, STILL_LOADING_NOTE].filter(Boolean).join("\nnote: ") : undefined;
  return { ...(done ?? rec), ...(title && { title }), ...(warning && { warning }) };
}

/** Undoes a failed open: close the session, free the profile, and always drop the session file, even if the close or release throws. */
async function undoOpen(id: string, held: { release(): Promise<void> | void }, deps: BrowserDeps, cause: unknown): Promise<void> {
  try {
    await deps.run(["--session", id, "close"]);
    await held.release();
  } catch (cleanup) {
    throw new Error(`open of ${id} failed (${(cause as Error).message}) and so did the cleanup: ${(cleanup as Error).message}`);
  } finally {
    removeSession(id);
  }
}

export { execVerb, type ExecResult } from "./browser.exec.ts";

/** Closes one session on the caller's say; false when there is no such session. */
export async function closeById(id: string, caller: Caller, deps: BrowserDeps): Promise<boolean> {
  const rec = readSession(id);
  if (!rec) return false;
  await closeSession(rec, deps);
  auditBrowser({ verb: "close", decision: "allow", session: id, profile: rec.profile, agent: rec.owner.agent, target: rec.url, callerId: caller.id, by: driverOf(rec) });
  return true;
}

/** Closes every session this caller opened; returns their ids. */
export async function closeMine(caller: Caller, deps: BrowserDeps): Promise<string[]> {
  const mine = readSessions().filter((s) => sameOwner(s, caller.id));
  for (const s of mine) await closeById(s.id, caller, deps);
  return mine.map((s) => s.id);
}
