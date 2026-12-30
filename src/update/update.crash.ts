import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import type { LiveInfo } from "../install/live.binary.ts";
import type { PreviousInfo } from "../install/previous.binary.ts";
import { type UpdateRunState, writeStateFile } from "./update.progress.ts";
import { compareVersions } from "./version.compare.ts";

// The record of a supervised dashboard's starts and stops, and the rule that reads it: a new version that keeps stopping
// goes back to the earlier one, once (docs/plans/update-dialog-rollback-t2416.md, rule 5).

/** A run this long counts as steady. */
export const STEADY_AFTER_MS = 2 * 60 * 1000;
const WINDOW_MS = 10 * 60 * 1000;
const FRESH_MS = 24 * 60 * 60 * 1000;
const STARTS_TO_GO_BACK = 4;
const KEPT_STARTS = 10;

/** `end` missing = the run stopped without saying so (or still runs). */
export interface StartRecord { at: number; end?: "steady" | "purpose" }
export interface DashboardStarts { version: string; starts: StartRecord[]; tried?: string }

export const startsPath = () => join(appDir(), "run", "dashboard-starts.json");

/** Missing or unreadable = nothing recorded: this file must never stop a start. */
export function readStarts(): DashboardStarts {
  const empty: DashboardStarts = { version: "", starts: [] };
  try {
    const s = JSON.parse(readFileSync(startsPath(), "utf8")) as Partial<DashboardStarts> | null;
    if (typeof s?.version !== "string" || !Array.isArray(s.starts) || !s.starts.every((x) => typeof x?.at === "number")) throw new Error("not a list of starts");
    return { version: s.version, starts: s.starts, ...(typeof s.tried === "string" ? { tried: s.tried } : {}) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.error(`dashboard: beginning anew, ${startsPath()} is unreadable: ${(err as Error).message}`);
    return empty;
  }
}

/** Synchronous, so the mark made while the process exits is on disk. A failure is logged, never thrown. */
export function writeStarts(state: DashboardStarts): void {
  try {
    writeStateFile(startsPath(), JSON.stringify(state));
  } catch (err) {
    console.error(`dashboard: could not write ${startsPath()}: ${(err as Error).message}`);
  }
}

/** Adds this start; the starts of another version are dropped. */
export function recordStart(version: string, now: number): DashboardStarts {
  const old = readStarts();
  const starts = [...(old.version === version ? old.starts : []), { at: now }].slice(-KEPT_STARTS);
  const state: DashboardStarts = { ...old, version, starts };
  writeStarts(state);
  return state;
}

/** Says how the start made at `at` went. "purpose" is never turned back into "steady". */
export function markEnd(at: number, end: "steady" | "purpose"): void {
  const state = readStarts();
  const start = state.starts.findLast((s) => s.at === at);
  if (!start || start.end === "purpose") return;
  start.end = end;
  writeStarts(state);
}

/** A stop or restart asked for from outside may kill the dashboard before it can say so itself (Windows sends no signal). */
export function markLastOnPurpose(): void {
  const last = readStarts().starts.at(-1);
  if (last) markEnd(last.at, "purpose");
}

export const triedKey = (version: string, liveAt: string) => `${version}@${liveAt}`;

export interface CrashFacts {
  version: string;
  live: Pick<LiveInfo, "version" | "at"> | undefined;
  previous: Pick<PreviousInfo, "version"> | undefined;
  lastRun: Pick<UpdateRunState, "kind" | "from" | "phase"> | null;
}

/** Whether to go back now; `state` already holds the current start as its last one. */
export function crashVerdict(state: DashboardStarts, facts: CrashFacts, now: number): boolean {
  const { version, live, previous, lastRun } = facts;
  if (state.version !== version || state.starts.length < STARTS_TO_GO_BACK) return false;
  const before = state.starts.slice(-STARTS_TO_GO_BACK, -1);
  if (!before.every((s) => s.end === undefined && now - s.at <= WINDOW_MS)) return false;
  if (!live || live.version !== version || !(now - Date.parse(live.at) < FRESH_MS)) return false;
  if (!previous || compareVersions(previous.version, version) >= 0) return false;
  if (state.tried === triedKey(version, live.at)) return false;
  // A going back that failed puts this version live anew (a new `at`): without this it would be tried again and again.
  const putBack = lastRun?.kind === "back" && lastRun.from === version && lastRun.phase !== "done" && lastRun.phase !== "done-by-hand";
  return !(putBack && state.tried?.startsWith(`${version}@`));
}
