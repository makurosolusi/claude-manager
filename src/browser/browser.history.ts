import { existsSync } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { loadConfigSync } from "../config/config.store.ts";
import { isAnswer, isFailure } from "../web/lib/browser.labels.ts";
import { MANAGERS_DEFAULTS, managersSettings } from "../config/config.managers.ts";
import type { BrowserDeps } from "./browser.deps.ts";
import type { HistoryOutcome } from "./browser.history.types.ts";
import { historyFolders, LEDGER_FILE, readSessionRows, type LedgerFilter, type LedgerRow } from "./browser.ledger.ts";
import { historyDir, historySessionDir, NO_SESSION_DIR } from "./browser.paths.ts";
import { readSession } from "./browser.registry.ts";
import { VIDEO_PROFILE } from "./browser.types.ts";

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
  if (readSession(session)?.profile === VIDEO_PROFILE) return null; // no picture of what the owner watches
  try {
    await mkdir(join(historySessionDir(session), THUMBS), { recursive: true, mode: 0o700 });
    const r = await deps.run(["--session", session, "screenshot", thumbPath(session, name), "--screenshot-format", "jpeg", "--screenshot-quality", String(THUMB_QUALITY)]);
    return r.code === 0 && existsSync(thumbPath(session, name)) ? name : null;
  } catch {
    return null; // the page may be closing; the ledger row is written without a thumbnail
  }
}

export { HISTORY_OUTCOMES, type HistoryOutcome } from "./browser.history.types.ts";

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
  const lastWork = newest.find((r) => r.verb !== "close" && !isAnswer(r.verb));
  const close = newest.find((r) => r.verb === "close");
  const failed = lastWork !== undefined && isFailure(lastWork);
  const outcome: HistoryOutcome = live ? "open" : failed ? "failed" : close && !close.reason ? "done" : "stopped";
  const by = newest.find((r) => r.by)?.by;
  return {
    id, agent: last.agent, profile: last.profile, ...(by ? { by } : {}), firstTs, lastTs: last.ts,
    actions: rows.length, thumbs: rows.filter((r) => r.thumb).length,
    firstTarget: byTime.find((r) => r.target)?.target ?? "", lastTarget: newest.map(pageOf).find(Boolean) ?? "",
    net: sum(rows, (r) => r.net), pageErr: sum(rows, (r) => r.pageErr), loops: rows.filter((r) => r.loop).length,
    outcome, failure: failed ? failureOf(lastWork) : null, ...(!live && close?.reason ? { closeReason: close.reason } : {}),
    durationMs: last.ts - firstTs,
  };
}

const overlaps = (s: HistorySession, f: HistoryFilter) =>
  (!f.agent || s.agent === f.agent) && (!f.profile || s.profile === f.profile) && (f.from === undefined || s.lastTs >= f.from) && (f.to === undefined || s.firstTs <= f.to) &&
  (!f.by?.length || (s.by !== undefined && f.by.includes(s.by))) && (!f.outcome || s.outcome === f.outcome);

/** A session's summary and its newest picture, as cached: shared between calls, so never mutated. */
export interface StoredSummary { session: HistorySession; thumb: string | null }
/** Keyed by session folder; an entry holds while the ledger's mtime and size (and whether it is open) are the same. */
const cache = new Map<string, { key: string; value: StoredSummary | null }>();

async function summaryOf(id: string, live: boolean): Promise<StoredSummary | null> {
  const dir = historySessionDir(id);
  const st = await stat(join(dir, LEDGER_FILE)).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return null;
    throw new Error(`stat browser ledger ${id}: ${err.message}`, { cause: err });
  });
  if (!st) return null;
  const key = `${st.mtimeMs}:${st.size}:${live}`;
  const hit = cache.get(dir);
  if (hit?.key === key) return hit.value;
  const rows = await readSessionRows(id);
  const thumb = rows.reduce<LedgerRow | null>((best, r) => (r.thumb && (!best || r.ts >= best.ts) ? r : best), null)?.thumb ?? null;
  const value = rows.length ? { session: summarize(id, rows, live), thumb } : null;
  cache.set(dir, { key, value });
  return value;
}

/** Every session with history, newest activity first. The no-session folder is not a session. */
export async function historySessions(live: ReadonlySet<string> = new Set()): Promise<StoredSummary[]> {
  const folders = (await historyFolders()).filter((n) => n !== NO_SESSION_DIR);
  const all = await Promise.all(folders.map((id) => summaryOf(id, live.has(id))));
  return all.filter((s): s is StoredSummary => s !== null).sort((a, b) => b.session.lastTs - a.session.lastTs);
}

/**
 * Sessions with history, newest activity first, filtered by agent, profile, date, manager and outcome; `total` counts
 * them all. `live` names the open sessions (their outcome is "open").
 */
export async function listHistory(f: HistoryFilter, limit: number, offset: number, live: ReadonlySet<string> = new Set()): Promise<{ sessions: HistorySession[]; total: number }> {
  const all = (await historySessions(live)).map((s) => s.session).filter((s) => overlaps(s, f));
  return { sessions: all.slice(offset, offset + limit), total: all.length };
}

export interface RecentPage { session: string; profile: string; target: string; at: number; by?: string; agent: string; outcome: HistoryOutcome; thumb: string }
export interface UsedPlace { target: string; count: number }
/** What a ledger holds for a blank tab, a new tab or a load error: nothing to open again. */
const NOT_A_PAGE: ReadonlySet<string> = new Set(["", "about:blank", "chrome://newtab/", "chrome-error://chromewebdata/", "blank", "newtab", "chromewebdata"]); // the last three: rows written before

/** The newest session of each place + profile that has a picture, and the places most sessions ended on. */
export async function recentPages(limit: number, live: ReadonlySet<string> = new Set()): Promise<{ recent: RecentPage[]; places: UsedPlace[] }> {
  const recent: RecentPage[] = [];
  const shown = new Set<string>();
  const counts = new Map<string, number>();
  for (const { session: s, thumb } of await historySessions(live)) {
    if (s.profile === VIDEO_PROFILE || NOT_A_PAGE.has(s.lastTarget)) continue;
    counts.set(s.lastTarget, (counts.get(s.lastTarget) ?? 0) + 1);
    const key = `${s.profile}\n${s.lastTarget}`;
    if (!thumb || shown.has(key) || recent.length >= limit) continue;
    shown.add(key);
    recent.push({ session: s.id, profile: s.profile, target: s.lastTarget, at: s.lastTs, ...(s.by ? { by: s.by } : {}), agent: s.agent, outcome: s.outcome, thumb });
  }
  const places = [...counts].map(([target, count]) => ({ target, count })).sort((a, b) => b.count - a.count).slice(0, limit);
  return { recent, places };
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

/** False when history of that time may already be purged (or the time is unreadable). */
export const historyReaches = (iso: string, now = Date.now()): boolean => Date.parse(iso) >= now - retentionDays() * DAY_MS;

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
    cache.delete(dir);
    removed++;
  }
  return removed;
}
