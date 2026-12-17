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

export interface HistorySession {
  id: string;
  agent: string;
  profile: string;
  firstTs: number;
  lastTs: number;
  actions: number;
  thumbs: number;
  /** The last page the session was on (host+path). */
  lastTarget: string;
  /** Failed requests and uncaught page errors over the session (counts only). */
  net: number;
  pageErr: number;
  /** Loop refusals: how many times the loop guard stopped a repeated call. */
  loops: number;
  /** How the last action ended, not counting closing the session. */
  result: LedgerResult;
  /** From the first action to the last, in ms. */
  durationMs: number;
}

const sum = (rows: readonly LedgerRow[], pick: (r: LedgerRow) => number | undefined) => rows.reduce((n, r) => n + (pick(r) ?? 0), 0);

const summarize = (id: string, rows: LedgerRow[]): HistorySession => {
  const last = rows.reduce((a, b) => (b.ts >= a.ts ? b : a));
  const firstTs = Math.min(...rows.map((r) => r.ts));
  // Closing the session is the last row of every ended one and always ok: the result is how the last real action went.
  const work = rows.filter((r) => r.verb !== "close");
  const lastWork = work.length > 0 ? work.reduce((a, b) => (b.ts >= a.ts ? b : a)) : last;
  return {
    id, agent: last.agent, profile: last.profile, firstTs, lastTs: last.ts,
    actions: rows.length, thumbs: rows.filter((r) => r.thumb).length, lastTarget: [...rows].reverse().find((r) => r.target)?.target ?? "",
    net: sum(rows, (r) => r.net), pageErr: sum(rows, (r) => r.pageErr), loops: rows.filter((r) => r.loop).length,
    result: lastWork.result, durationMs: last.ts - firstTs,
  };
};

const overlaps = (s: HistorySession, f: LedgerFilter) =>
  (!f.agent || s.agent === f.agent) && (!f.profile || s.profile === f.profile) && (f.from === undefined || s.lastTs >= f.from) && (f.to === undefined || s.firstTs <= f.to);

/** Sessions with history, newest activity first, filtered by agent, profile and date; `total` counts them all. The no-session folder is not a session. */
export async function listHistory(f: LedgerFilter, limit: number, offset: number): Promise<{ sessions: HistorySession[]; total: number }> {
  const folders = (await historyFolders()).filter((n) => n !== NO_SESSION_DIR);
  const all = (await Promise.all(folders.map(async (id) => [id, await readSessionRows(id)] as const)))
    .filter(([, rows]) => rows.length > 0)
    .map(([id, rows]) => summarize(id, rows))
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
