import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { auditBrowser, driverOf } from "./browser.audit.ts";
import { closeSession, DAEMON_MARK, sweepLeftovers } from "./browser.close.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import { sweepDownloads } from "./browser.downloads.ts";
import { purgeHistory } from "./browser.history.ts";
import { OWNER_AGENT } from "./browser.owner.ts";
import { binDir, browserDir, shotsDir } from "./browser.paths.ts";
import { adoptSession, readSession, readSessions, type StoredSession } from "./browser.registry.ts";
import { BLANK_URL, OWNER_KEY } from "./browser.session.ts";

/** A session with no action for this long, and the owner not in control (or owner-started with no agent attached), is closed. */
export const IDLE_CLOSE_MS = 15 * 60_000;
/** The owner's short-video session waits longer: he pauses it and comes back. */
export const VIDEO_IDLE_CLOSE_MS = 30 * 60_000;
/** A session younger than this may still be launching: its pid file and stream are not there yet. */
export const LAUNCH_GRACE_MS = 60_000;
/** Screenshots older than this are deleted. */
export const SHOT_MAX_AGE_MS = 7 * 24 * 3_600_000;
/** Our own session ids: agent sessions, and the doctor's b-probe-* and b-check-* runs. */
const SESSION_ID_FILE_RE = /^(b-(?:[a-z0-9]{1,8}-\d+|probe-[a-z0-9]+|check-[a-z0-9]+))\.(lock|target)$/;

export type ReapReason = "unreachable" | "idle";

/** Why a session should go, or null. */
export async function reapReason(rec: StoredSession, deps: BrowserDeps): Promise<ReapReason | null> {
  const now = deps.now();
  if (now - rec.createdAt >= LAUNCH_GRACE_MS) {
    if (rec.daemonPid === null || !deps.pidAlive(rec.daemonPid)) return "unreachable";
    if (rec.streamPort !== null && !(await deps.portOpen(rec.streamPort))) return "unreachable";
  }
  // An owner-started session nobody is attached to is reaped when idle even while the owner holds it: the dashboard
  // refreshes lastBeat while anyone watches, so only a forgotten one goes.
  const unattendedOwn = rec.startedBy === "owner" && !rec.attached;
  // A full-size (stage) viewer refreshes lastBeat every tick (browser.control.hub.ts), so a watched video never goes.
  const idleAfter = rec.videoSite ? VIDEO_IDLE_CLOSE_MS : IDLE_CLOSE_MS;
  if ((rec.control !== "owner" || unattendedOwn) && now - rec.lastBeat >= idleAfter) return "idle";
  return null;
}

/** Deletes screenshots older than 7 days; returns how many. */
function sweepShots(deps: BrowserDeps): number {
  if (!existsSync(shotsDir())) return 0;
  let n = 0;
  for (const f of readdirSync(shotsDir())) {
    const file = join(shotsDir(), f);
    const st = statSync(file, { throwIfNoEntry: false });
    if (st?.isFile() && deps.now() - st.mtimeMs > SHOT_MAX_AGE_MS) {
      rmSync(file, { force: true });
      n++;
    }
  }
  return n;
}

/** True when the session's pid file names a live process: a doctor run in flight has no session file but must keep its files. */
function daemonRunning(id: string, deps: BrowserDeps): boolean {
  const file = join(deps.abHome(), `${id}.pid`);
  if (!existsSync(file)) return false;
  const pid = Number.parseInt(readFileSync(file, "utf8").trim(), 10);
  return Number.isInteger(pid) && pid > 0 && deps.pidAlive(pid);
}

const PID_FILE_RE = /^(b-[a-z0-9]{1,8}-\d+)\.pid$/;
/** What a daemon that died without a close leaves besides .lock and .target. */
const DEAD_FILES = ["pid", "sock", "config", "version"];

/** The record of a recovered daemon: what is not known is left at the careful default, and idle closes it as usual. */
function recovered(id: string, daemonPid: number, startedAt: number, now: number): StoredSession {
  const own = id.startsWith(`b-${OWNER_KEY}-`);
  return {
    id, owner: { callerId: null, agent: own ? OWNER_AGENT : "agent", task: "" }, profile: "default", clone: null, streamPort: null, daemonPid,
    createdAt: startedAt, lastBeat: now, lastAction: "open", acting: null, url: BLANK_URL, control: own ? "owner" : "agent", attention: null, headed: false, adopted: true,
    ...(own && { startedBy: "owner" as const, attached: null, controlBy: "dashboard:recovered", ownerSince: now }),
  };
}

/**
 * Daemons in our runtime folder with no session record. A live one that runs our own binary gets its record back under
 * its own id; a dead one has its files removed. One just started is left for a later pass.
 */
async function recoverOrphans(deps: BrowserDeps): Promise<void> {
  if (!existsSync(deps.abHome())) return;
  for (const f of readdirSync(deps.abHome())) {
    const id = PID_FILE_RE.exec(f)?.[1];
    if (!id || /^b-(?:probe|check)-/.test(id) || readSession(id)) continue;
    const file = join(deps.abHome(), f);
    const startedAt = statSync(file, { throwIfNoEntry: false })?.mtimeMs;
    if (startedAt === undefined) continue;
    const pid = Number.parseInt(readFileSync(file, "utf8").trim(), 10);
    if (!daemonRunning(id, deps)) {
      for (const ext of DEAD_FILES) rmSync(join(deps.abHome(), `${id}.${ext}`), { force: true });
      sweepLeftovers(id, deps);
    } else if (deps.now() - startedAt >= LAUNCH_GRACE_MS && (await deps.psCommand(pid)).includes(join(binDir(), DAEMON_MARK))) {
      const rec = recovered(id, pid, startedAt, deps.now());
      if (adoptSession(rec)) auditBrowser({ verb: "open", decision: "allow", session: id, profile: rec.profile, agent: rec.owner.agent, target: rec.url, callerId: null, by: driverOf(rec), note: "recovered" });
    }
  }
}

/** agent-browser's .lock and .target files for sessions of ours that are no longer registered (a close leaves them). */
function sweepOrphanFiles(live: Set<string>, deps: BrowserDeps): void {
  if (!existsSync(deps.abHome())) return;
  for (const f of readdirSync(deps.abHome())) {
    const id = SESSION_ID_FILE_RE.exec(f)?.[1];
    if (id && !live.has(id) && !daemonRunning(id, deps)) sweepLeftovers(id, deps);
  }
}

export interface ReapResult {
  closed: { id: string; reason: ReapReason }[];
  /** Sessions that could not be closed this pass (error text, no secrets). */
  failed: { id: string; error: string }[];
  shots: number;
  /** Downloads folders of sessions gone for 7 days, removed this pass. */
  downloads: number;
  /** History folders (ledger and thumbnails) past `browserHistoryDays`, removed this pass. */
  history: number;
}

/** With `throttleSweeps`, the file sweeps run at most this often (the session check still runs every call). */
export const SWEEP_EVERY_MS = 60_000;
const sweepStamp = () => join(browserDir(), ".sweep");

/** True when the file sweeps ran less than SWEEP_EVERY_MS ago (by the stamp file); otherwise stamps now and returns false. */
function sweptRecently(now: number): boolean {
  const last = existsSync(sweepStamp()) ? Number(readFileSync(sweepStamp(), "utf8")) : 0;
  if (last > 0 && now >= last && now - last < SWEEP_EVERY_MS) return true;
  mkdirSync(browserDir(), { recursive: true });
  writeFileSync(sweepStamp(), String(now));
  return false;
}

/**
 * Housekeeping, on every browser CLI call and on the dashboard's 60 s tick: closes unreachable and idle sessions (by
 * exact session id only), sweeps agent-browser's leftover files, profile clones with no live session, old shots, and downloads folders of sessions gone for 7 days.
 * The CLI passes `throttleSweeps`, so those file sweeps stay off the hot path of a verb (once a minute at most).
 */
export async function reap(deps: BrowserDeps, o: { throttleSweeps?: boolean } = {}): Promise<ReapResult> {
  const closed: ReapResult["closed"] = [];
  const failed: ReapResult["failed"] = [];
  for (const rec of readSessions()) {
    try {
      const reason = await reapReason(rec, deps);
      if (!reason) continue;
      await closeSession(rec, deps);
      auditBrowser({ verb: "close", decision: "allow", session: rec.id, profile: rec.profile, agent: rec.owner.agent, target: rec.url, callerId: null, by: driverOf(rec), note: reason });
      closed.push({ id: rec.id, reason });
    } catch (e) {
      failed.push({ id: rec.id, error: (e as Error).message }); // one stuck session must not stop the rest; the next pass retries it
    }
  }
  if (o.throttleSweeps && sweptRecently(deps.now())) return { closed, failed, shots: 0, downloads: 0, history: 0 };
  await recoverOrphans(deps);
  const live = readSessions().map((s) => s.id);
  sweepOrphanFiles(new Set(live), deps);
  await deps.profiles.sweepClones(live);
  return { closed, failed, shots: sweepShots(deps), downloads: sweepDownloads(new Set(live), deps.now()), history: await purgeHistory(new Set(live), deps.now()) };
}
