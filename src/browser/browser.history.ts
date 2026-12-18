import { existsSync } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { loadConfigSync } from "../config/config.store.ts";
import { MANAGERS_DEFAULTS, managersSettings } from "../config/config.managers.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import { historyFolders, LEDGER_FILE, readSessionRows, type LedgerFilter, type LedgerResult, type LedgerRow } from "./browser.ledger.ts";
import { historyDir, historySessionDir, NO_SESSION_DIR } from "./browser.paths.ts";

// Per-session history beside the ledger: a small JPEG for each navigation (the page as the agent saw it), the summary
// of every session the Browser page's History tab lists, and the retention purge run by the reap timer. All async.

/** JPEG quality of a thumbnail (0-100): a glance at the page, not a record of it. */
export const THUMB_QUALITY = 40;
const THUMBS = "thumbs";
const DAY_MS = 24 * 3_600_000;
/** Verbs that load a page whatever the address says afterwards (a reload keeps it). */
const NAV_VERBS: readonly string[] = ["open", "goto", "navigate", "back", "forward", "reload"];
export const THUMB_NAME_RE = /^\d{10,16}\.jpg$/;

/** True when the verb moved the page: a navigation verb, or any verb that ended on another host+path. */
export const isNavigation = (verb: string, before: string, after: string | null): boolean => NAV_VERBS.includes(verb) || (after !== null && after !== before);

export const thumbPath = (session: string, name: string) => join(historySessionDir(session), THUMBS, name);

/**
 * Saves a small JPEG of the page now as `<ts>.jpg` under the session's history folder and returns the file name, or null
 * when the screenshot fails (a thumbnail never fails the action). Shell argv only: no text from the page is passed on.
 */
export async function captureThumb(session: string, ts: number, deps: BrowserDeps): Promise<string | null> {
  const name = `${ts}.jpg`;
  try {
    await mkdir(join(historySessionDir(session), THUMBS), { recursive: true, mode: 0o700 });
    const r = await deps.run(["--session", session, "screenshot", thumbPath(session, name), "--screenshot-format", "jpeg", "--screenshot-quality", String(THUMB_QUALITY)]);
    return r.code === 0 && existsSync(thumbPath(session, name)) ? name : null;
  } catch {
    return null; // the page may be closing; the ledger row is written without a thumbnail
  }
}

/**
 * How a session ended: done (closed by its driver after the last step went well), failed (the last step failed or was
 * refused), stopped (closed by the reaper or the session cap, or gone without a close) or open (still live).
 */
export type HistoryOutcome = "done" | "failed" | "stopped" | "open";
export const HISTORY_OUTCOMES: readonly HistoryOutcome[] = ["done", "failed", "stopped", "open"];

/** The step a failed session ended on: the verb, its kept argument, the error code and the page it was on. */
export interface HistoryFailure {
  verb: string;
  arg?: string;
  /** Short code from the row, e.g. "timeout", "not-found", "exit-2" or a refusal such as "paused". */
  reason?: string;
  /** On a timeout: the limit agent-browser reported, in ms. */
  timeoutMs?: number;
  target: string;
}

export interface HistorySession {
  id: string;
  agent: string;
  profile: string;
  /** The manager (caller session id) that drove the session: the newest row that names one; absent on old rows. */
  by?: string;
  firstTs: number;
  lastTs: number;
  actions: number;
  thumbs: number;
  /** The first page the session was on (host+path). */
  firstTarget: string;
  /** The last page the session was on (host+path). */
  lastTarget: string;
  /** Failed requests and uncaught page errors over the session (counts only). */
  net: number;
  pageErr: number;
  /** Loop refusals: how many times the loop guard stopped a repeated call. */
  loops: number;
  outcome: HistoryOutcome;
  /** The last real step when it failed or was refused, else null. */
  failure: HistoryFailure | null;
  /** Why the reaper or the cap closed the session ("idle", "unreachable", "cap"); absent for a close by its driver, or none. */
  closeReason?: string;
  /**
   * How the last action ended, not counting closing the session.
   * @deprecated The History list still badges it until T4 moves the UI to `outcome`; remove it then.
   */
  result: LedgerResult;
  /** From the first action to the last, in ms. */
  durationMs: number;
}

/** The ledger's filters plus the managers that drove the session (any of them) and the outcome. */
export interface HistoryFilter extends LedgerFilter {
  by?: readonly string[];
  outcome?: HistoryOutcome;
}

const sum = (rows: readonly LedgerRow[], pick: (r: LedgerRow) => number | undefined) => rows.reduce((n, r) => n + (pick(r) ?? 0), 0);
const pageOf = (r: LedgerRow) => r.to || r.target;

const failureOf = (r: LedgerRow): HistoryFailure => ({
  verb: r.verb, target: pageOf(r),
  ...(r.arg ? { arg: r.arg } : {}), ...(r.reason ? { reason: r.reason } : {}), ...(r.timeoutMs ? { timeoutMs: r.timeoutMs } : {}),
});

/** One session's summary from its rows (any order); `live` = the session is still open. */
export function summarize(id: string, rows: readonly LedgerRow[], live = false): HistorySession {
  const byTime = [...rows].sort((a, b) => a.ts - b.ts);
  const newest = [...byTime].reverse();
  const last = byTime.at(-1)!;
  const firstTs = byTime[0]!.ts;
  // Closing the session is the last row of every ended one and always ok: the outcome is how the last real action went.
  const lastWork = newest.find((r) => r.verb !== "close");
  const close = newest.find((r) => r.verb === "close");
  const failed = lastWork !== undefined && lastWork.result !== "ok";
  const outcome: HistoryOutcome = live ? "open" : failed ? "failed" : close && !close.reason ? "done" : "stopped";
  const by = newest.find((r) => r.by)?.by;
  return {
    id, agent: last.agent, profile: last.profile, ...(by ? { by } : {}), firstTs, lastTs: last.ts,
    actions: rows.length, thumbs: rows.filter((r) => r.thumb).length,
    firstTarget: byTime.find((r) => r.target)?.target ?? "", lastTarget: newest.map(pageOf).find(Boolean) ?? "",
    net: sum(rows, (r) => r.net), pageErr: sum(rows, (r) => r.pageErr), loops: rows.filter((r) => r.loop).length,
    outcome, failure: failed ? failureOf(lastWork) : null, ...(!live && close?.reason ? { closeReason: close.reason } : {}),
    result: (lastWork ?? last).result, durationMs: last.ts - firstTs,
  };
}

const overlaps = (s: HistorySession, f: HistoryFilter) =>
  (!f.agent || s.agent === f.agent) && (!f.profile || s.profile === f.profile) && (f.from === undefined || s.lastTs >= f.from) && (f.to === undefined || s.firstTs <= f.to) &&
  (!f.by?.length || (s.by !== undefined && f.by.includes(s.by))) && (!f.outcome || s.outcome === f.outcome);

/**
 * Sessions with history, newest activity first, filtered by agent, profile, date, manager and outcome; `total` counts
 * them all. `live` names the open sessions (their outcome is "open"). The no-session folder is not a session.
 */
export async function listHistory(f: HistoryFilter, limit: number, offset: number, live: ReadonlySet<string> = new Set()): Promise<{ sessions: HistorySession[]; total: number }> {
  const folders = (await historyFolders()).filter((n) => n !== NO_SESSION_DIR);
  const all = (await Promise.all(folders.map(async (id) => [id, await readSessionRows(id)] as const)))
    .filter(([, rows]) => rows.length > 0)
    .map(([id, rows]) => summarize(id, rows, live.has(id)))
    .filter((s) => overlaps(s, f))
    .sort((a, b) => b.lastTs - a.lastTs);
  return { sessions: all.slice(offset, offset + limit), total: all.length };
}

/** One session's rows, oldest first: the timeline the History tab draws. `n` is the row's position in the ledger file, as in the bstep frame. */
export async function sessionTimeline(id: string): Promise<(LedgerRow & { n: number })[]> {
  return (await readSessionRows(id)).map((r, n) => ({ ...r, n })).sort((a, b) => a.ts - b.ts);
}

/** Days to keep history: `browserHistoryDays` from config.json, 30 when it cannot be read (the reap pass must not stop on a bad config). */
export function retentionDays(): number {
  try {
    return managersSettings(loadConfigSync()).settings.browserHistoryDays;
  } catch {
    return MANAGERS_DEFAULTS.browserHistoryDays; // loadConfigSync throws on a torn config.json; doctor reports it
  }
}

/** Removes the history of sessions whose last write is older than `days` and that are not live; returns how many. */
export async function purgeHistory(live: ReadonlySet<string>, now: number, days = retentionDays()): Promise<number> {
  let removed = 0;
  for (const name of await historyFolders()) {
    if (live.has(name)) continue;
    const dir = join(historyDir(), name);
    const st = await stat(join(dir, LEDGER_FILE)).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return stat(dir); // a folder with thumbnails only is aged by itself
      throw err;
    });
    if (now - st.mtimeMs <= days * DAY_MS) continue;
    await rm(dir, { recursive: true, force: true });
    removed++;
  }
  return removed;
}
