import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { clockOf } from "../policy/policy.sleep.ts";
import { listReports, readReport, REPORT_READ_MAX } from "../policy/sleep.store.ts";

/** A finished sleep is still summarised by `status` for this long (spec PLAN/09 SLEEP_SUMMARY_HOURS). */
const SUMMARY_HOURS = 24;
const MINUTE_MS = 60_000, HOUR_MS = 60 * MINUTE_MS;
const SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;

export interface SleepStatus {
  state: "asleep" | "expired" | "ended" | "awake";
  since?: string;
  until?: string;
  endedAt?: string;
  projectDir?: string;
  maxContinues?: number;
  /** Minutes left; only while asleep. */
  remainingMinutes?: number;
  sessions?: number;
}

/** "7h 5m" for a duration in minutes. */
const span = (min: number) => `${Math.floor(min / 60)}h ${min % 60}m`;

/** Current sleep state from config: asleep, expired (not finalized), ended within 24 h, else awake. */
export async function sleepStatus(now: Date): Promise<SleepStatus> {
  const policy = (await loadConfig()).policy;
  const cur = policy?.sleep;
  if (cur) {
    const left = Date.parse(cur.until) - now.getTime();
    const base = { since: cur.since, until: cur.until, projectDir: cur.projectDir, maxContinues: cur.maxContinues, sessions: listReports(cur.since).length };
    return left > 0 ? { state: "asleep", ...base, remainingMinutes: Math.ceil(left / MINUTE_MS) } : { state: "expired", ...base };
  }
  const last = policy?.lastSleep;
  if (last && now.getTime() - Date.parse(last.endedAt) < SUMMARY_HOURS * HOUR_MS) {
    return {
      state: "ended", since: last.since, until: last.until, endedAt: last.endedAt, projectDir: last.projectDir,
      maxContinues: last.maxContinues, sessions: listReports(last.since).length,
    };
  }
  return { state: "awake" };
}

/** `sleep status [--json]`: always exit 0. */
export async function showStatus(json: boolean, now = new Date()): Promise<number> {
  const s = await sleepStatus(now);
  if (json) return console.log(JSON.stringify(s, null, 2)), 0;
  if (s.state === "asleep") {
    console.log(`asleep until ${clockOf(s.until!)} (${span(s.remainingMinutes!)} left)`);
  } else if (s.state === "expired") {
    console.log(`sleep ended at ${clockOf(s.until!)}; run claude-manager sleep off to restore prompts`);
  } else console.log("awake");
  if (s.projectDir) console.log(`project: ${s.projectDir}  sessions with a report: ${s.sessions}`);
  if (s.state === "ended") {
    console.log(`last sleep: ${clockOf(s.since!)}-${clockOf(s.endedAt!)}; read it with: claude-manager sleep report --last`);
  }
  return 0;
}

/** `sleep report [--last] [--session <id>]`: stored session reports of the current (or last) sleep, capped in total. */
export async function showReport(opts: { last: boolean; session?: string }): Promise<number> {
  if (opts.session !== undefined && !SESSION_RE.test(opts.session)) throw new CliError("invalid --session: expected letters, digits, '-' or '_'");
  const policy = (await loadConfig()).policy;
  const sleep = opts.last ? policy?.lastSleep : policy?.sleep;
  if (!sleep) {
    console.log(opts.last ? "no previous sleep recorded" : 'no sleep in progress; use "claude-manager sleep report --last" for the previous one');
    return 0;
  }
  const sessions = listReports(sleep.since).filter((r) => !opts.session || r.sessionId === opts.session);
  if (!sessions.length) return console.log(`no stored report for the sleep that started ${sleep.since}`), 0;
  let budget = REPORT_READ_MAX;
  for (const r of sessions) {
    if (budget <= 0) return console.log("\n[output capped; remaining reports not shown]"), 0;
    const text = readReport(sleep.since, r.sessionId, budget);
    budget -= Buffer.byteLength(text);
    console.log(`=== session ${r.sessionId} (${r.bytes} bytes) ===${text}`);
  }
  return 0;
}
