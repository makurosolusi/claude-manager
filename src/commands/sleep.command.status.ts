import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { countDecisions } from "../policy/decisions.log.ts";
import { clockOf, localDay } from "../policy/policy.sleep.ts";
import { HOUR_MS, SLEEP_NO_END, SLEEP_SESSION_RE, SLEEP_SUMMARY_HOURS } from "../policy/policy.sleep.constants.ts";
import { listReports, readReport, readState, REPORT_READ_MAX } from "../policy/sleep.store.ts";
import { isUnattended } from "../nodes/nodes.role.ts";

const MINUTE_MS = 60_000;

export interface SleepStatus {
  state: "asleep" | "expired" | "ended" | "awake";
  since?: string;
  until?: string;
  endedAt?: string;
  projectDir?: string;
  maxContinues?: number;
  /** Minutes left; only while asleep with an end. */
  remainingMinutes?: number;
  /** The sleep has no end: it lasts until `sleep off`. */
  noEnd?: boolean;
  /** Extra turns the busiest manager session still has today (`maxContinues` counts per session and local day); only while asleep. */
  continuesLeftToday?: number;
  /** This machine is an unattended node: prompts are decided by managers whether or not sleep is on. */
  unattended?: boolean;
  sessions?: number;
}

/** "3 manager decisions while you slept" (singular for 1). */
export const decisionsLine = (n: number) => `${n} manager decision${n === 1 ? "" : "s"} while you slept`;

/** "7h 5m" for a duration in minutes. */
const span = (min: number) => `${Math.floor(min / 60)}h ${min % 60}m`;

/** The node line: sleep off does not wake an unattended node's managers; "" on any other machine. */
export const nodeNote = (): string => (isUnattended() ? "node is unattended; prompts are decided by managers" : "");

/** Extra turns left today for the busiest session of the sleep that began at `since`. */
function continuesLeft(since: string, max: number, now: Date): number {
  const day = localDay(now);
  const used = listReports(since).map((r) => {
    try {
      return readState(since, r.sessionId);
    } catch (err) {
      console.error(`sleep: ignoring the unreadable counter of session ${r.sessionId}: ${(err as Error).message}`); // status must still answer
      return { count: 0, day: undefined };
    }
  }).filter((st) => st.day === day).map((st) => st.count);
  return Math.max(0, max - Math.max(0, ...used));
}

/** Current sleep state from config: asleep, expired (not finalized), ended within 24 h, else awake. */
export async function sleepStatus(now: Date): Promise<SleepStatus> {
  const policy = (await loadConfig()).policy;
  const cur = policy?.sleep;
  if (cur) {
    const left = Date.parse(cur.until) - now.getTime();
    const base = { since: cur.since, until: cur.until, projectDir: cur.projectDir, maxContinues: cur.maxContinues, sessions: listReports(cur.since).length };
    if (left <= 0) return { state: "expired", ...base };
    const asleep = { state: "asleep" as const, ...base, continuesLeftToday: continuesLeft(cur.since, cur.maxContinues, now) };
    return cur.until === SLEEP_NO_END ? { ...asleep, noEnd: true } : { ...asleep, remainingMinutes: Math.ceil(left / MINUTE_MS) };
  }
  const last = policy?.lastSleep;
  if (last && now.getTime() - Date.parse(last.endedAt) < SLEEP_SUMMARY_HOURS * HOUR_MS) {
    return {
      state: "ended", since: last.since, until: last.until, endedAt: last.endedAt, projectDir: last.projectDir,
      maxContinues: last.maxContinues, sessions: listReports(last.since).length,
    };
  }
  return { state: "awake" };
}

/** `sleep status [--json]`: always exit 0. */
export async function showStatus(json: boolean, now = new Date()): Promise<number> {
  const s = { ...(await sleepStatus(now)), ...(isUnattended() ? { unattended: true } : {}) };
  if (json) return console.log(JSON.stringify(s, null, 2)), 0;
  if (s.state === "asleep") {
    console.log(s.noEnd ? `asleep until you wake it (since ${clockOf(s.since!)}; run claude-manager sleep off to wake)` : `asleep until ${clockOf(s.until!)} (${span(s.remainingMinutes!)} left)`);
    console.log(`extra turns left today: ${s.continuesLeftToday} of ${s.maxContinues} per manager session (restarts at midnight)`);
  } else if (s.state === "expired") {
    console.log(`sleep ended at ${clockOf(s.until!)}; run claude-manager sleep off to restore prompts`);
  } else console.log("awake");
  if (s.unattended) console.log(nodeNote());
  if (s.projectDir) console.log(`project: ${s.projectDir}  sessions with a report: ${s.sessions}`);
  if (s.state === "ended") {
    console.log(`last sleep: ${clockOf(s.since!)}-${clockOf(s.endedAt!)}; read it with: claude-manager sleep report --last`);
  }
  return 0;
}

/** `sleep report [--last] [--session <id>]`: stored session reports of the current (or last) sleep, capped in total. */
export async function showReport(opts: { last: boolean; session?: string }): Promise<number> {
  if (opts.session !== undefined && !SLEEP_SESSION_RE.test(opts.session)) throw new CliError("invalid --session: expected letters, digits, '-' or '_'");
  const policy = (await loadConfig()).policy;
  const sleep = opts.last ? policy?.lastSleep : policy?.sleep;
  if (!sleep) {
    console.log(opts.last ? "no previous sleep recorded" : 'no sleep in progress; use "claude-manager sleep report --last" for the previous one');
    return 0;
  }
  const lastEnd = opts.last ? policy?.lastSleep?.endedAt : undefined;
  console.log(decisionsLine(countDecisions(sleep.since, lastEnd ?? new Date().toISOString())));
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
