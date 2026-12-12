import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { projectKeyOf } from "../host/pins.ts";
import { modelFamily } from "./verify.risk.ts";
import { readRecord, verifyDir } from "./verify.store.ts";
import { type ReportRecord, RID_RE, SPOT_RATE, type TrackLine } from "./verify.types.ts";

// The track record (plan §6 P2-D): one append-only line per report outcome in `verify/track.jsonl` (0600). A worker's
// accuracy over its last TRACK_WINDOW reports sets how hard its low-risk reports are verified. Sync (hook path).

/** Reports (per role and model family) the accuracy is taken over, and the least it needs to count. */
export const TRACK_WINDOW = 50;
export const TRACK_MIN_SAMPLES = 10;
/** Accuracy at or above which the base spot rate stays; below ACC_MID the worker's reports are all verified. */
export const ACC_HIGH = 0.9;
export const ACC_MID = 0.75;
/** Spot rate (percent) multiplier and floor for the middle band. */
const MID_RATE_FACTOR = 2;
const MID_RATE_FLOOR = 30;
const FULL_RATE = 100;
/** Longest brief head kept per line, and the most track file bytes read (the newest ones). */
export const TRACK_BRIEF_CHARS = 300;
const TRACK_READ_MAX_BYTES = 1024 * 1024;
/** Most edited files kept on a track line. */
const TRACK_FILES_MAX = 20;
const REVERT_SCAN_MS = 14 * 24 * 3600_000;
const GIT_TIMEOUT_MS = 2000;

export const trackPath = (): string => join(verifyDir(), "track.jsonl");

/** The newest lines of the track file, oldest first; a torn or foreign line is skipped. A missing file is no lines. */
export function readTrack(): TrackLine[] {
  const path = trackPath();
  if (!existsSync(path)) return [];
  const size = statSync(path).size;
  let text = readFileSync(path, "utf8");
  if (size > TRACK_READ_MAX_BYTES) text = text.slice(text.indexOf("\n", text.length - TRACK_READ_MAX_BYTES) + 1);
  return text.split("\n").flatMap((l) => {
    try {
      const t = JSON.parse(l) as TrackLine;
      return t && typeof t.rid === "string" && typeof t.role === "string" ? [t] : [];
    } catch {
      return []; // a torn line (concurrent append) is not a record
    }
  });
}

/** Appends a line unless the same report already has one from the same source. Throws with the path. */
export function appendTrack(line: TrackLine): boolean {
  if (readTrack().some((t) => t.rid === line.rid && t.source === line.source)) return false;
  const path = trackPath();
  assertTestWriteSafe(path);
  try {
    mkdirSync(verifyDir(), { recursive: true, mode: 0o700 });
    appendFileSync(path, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  } catch (err) {
    throw new Error(`append track ${path}: ${(err as Error).message}`, { cause: err });
  }
  return true;
}

export type TrackLevel = "new" | "high" | "mid" | "low";

/** Accuracy of a role and model family over its last TRACK_WINDOW reports, and what it means for verification. */
export function trackLevel(role: string, model: string, lines: TrackLine[] = readTrack()): { level: TrackLevel; acc: number | null; n: number } {
  const family = modelFamily(model);
  const wrongBy = new Map<string, boolean>();
  for (const t of lines) {
    // A FAILED or BLOCKED report (source status) is escalation input, not an inaccurate claim.
    if (t.role !== role || modelFamily(t.model) !== family || t.source === "status" || t.outcome === "format") continue;
    const was = wrongBy.get(t.rid);
    wrongBy.delete(t.rid); // re-insert so the map stays ordered by latest line
    wrongBy.set(t.rid, (was ?? false) || t.outcome === "wrong");
  }
  const recent = [...wrongBy.values()].slice(-TRACK_WINDOW);
  const n = recent.length;
  if (n < TRACK_MIN_SAMPLES) return { level: "new", acc: null, n };
  const acc = recent.filter((w) => !w).length / n;
  return { level: acc >= ACC_HIGH ? "high" : acc >= ACC_MID ? "mid" : "low", acc, n };
}

/** Spot rate (percent) for a level: the model's base, twice it (at least 30) for `mid`, everything for `low`. */
export function spotRate(level: TrackLevel, model: string): number {
  const base = (SPOT_RATE as Record<string, number>)[modelFamily(model)] ?? SPOT_RATE.sonnet;
  if (level === "low") return FULL_RATE;
  return level === "mid" ? Math.max(base * MID_RATE_FACTOR, MID_RATE_FLOOR) : base;
}

/** The level as shown in the label (none for a record from before P2-D): `track 82%/14`, or `track new` while there are too few samples. */
export const levelText = (t: { acc: number | null; n: number } | undefined): string[] => (!t ? [] : [t.acc !== null ? `track ${Math.round(t.acc * 100)}%/${t.n}` : "track new"]);

/** Claim kinds a `wrong` claims/check line is about: the contradicted ones (claims) or every claimed one (a failing manager check). */
const wrongClaims = (r: ReportRecord, outcome: TrackLine["outcome"], source: TrackLine["source"]): string[] | undefined => {
  if (outcome !== "wrong" || (source !== "claims" && source !== "check")) return undefined;
  const kinds = [...new Set(r.checks.filter((c) => source === "check" || c.verdict === "contradicted").map((c) => c.claim.kind))];
  return kinds.length ? kinds : undefined;
};

const lineOf = (r: ReportRecord, outcome: TrackLine["outcome"], source: TrackLine["source"], at: string): TrackLine => ({
  at, role: r.role, model: r.model, rid: r.rid, briefHash: r.briefHash, outcome, source, key: r.key, brief: r.brief, files: r.files.slice(0, TRACK_FILES_MAX),
  project: r.cwd ? projectKeyOf(r.cwd).toLowerCase() : undefined, claim: wrongClaims(r, outcome, source),
});

/** Notes one outcome of a report; true when it was new. */
export const noteOutcome = (r: ReportRecord, outcome: TrackLine["outcome"], source: TrackLine["source"], at = new Date().toISOString()): boolean =>
  appendTrack(lineOf(r, outcome, source, at));

/** The outcomes known when a worker's report arrives: its claims, a FAILED or BLOCKED status, and a failing review of the reports its brief cites. */
export function noteReport(r: ReportRecord, brief: string, reviewRoles: readonly string[]): void {
  const contradicted = r.checks.some((c) => c.verdict === "contradicted");
  noteOutcome(r, !r.status ? "format" : contradicted ? "wrong" : "ok", "claims", r.at);
  if (r.status === "FAILED" || r.status === "BLOCKED") noteOutcome(r, "wrong", "status", r.at);
  if (!reviewRoles.includes(r.role) || r.status !== "FAILED") return;
  for (const rid of new Set(brief.toLowerCase().match(RID_RE) ?? [])) {
    const cited = rid === r.rid ? null : readRecord(r.key, rid);
    if (cited) noteOutcome(cited, "wrong", "review", r.at);
  }
}

/** True when `body` (a commit message) says it reverts `hash` (either may be abbreviated, 7 characters at least). */
const revertsHash = (body: string, hash: string): boolean =>
  [...body.matchAll(/This reverts commit ([0-9a-f]{7,40})/gi)].some((m) => hash.startsWith(m[1]!.toLowerCase()) || m[1]!.toLowerCase().startsWith(hash));

/** Reverted commits of recent reports of `key` become `wrong` lines (`git log --grep`, plan §10 item 20). Returns the number added. */
export function noteReverts(records: ReportRecord[], now = Date.now()): number {
  const seen = new Set(readTrack().filter((t) => t.source === "revert").map((t) => t.rid));
  const todo = records.filter((r) => r.commits.length && r.cwd && !seen.has(r.rid) && now - Date.parse(r.at) < REVERT_SCAN_MS);
  let added = 0;
  for (const cwd of new Set(todo.map((r) => r.cwd))) {
    const out = Bun.spawnSync(["git", "-C", cwd, "log", "--grep", "This reverts commit", "-n", "200", "--format=%B"], { stdout: "pipe", stderr: "ignore", timeout: GIT_TIMEOUT_MS });
    if (out.exitCode !== 0) continue; // not a repository (any more) or git is slow: nothing to learn
    const body = out.stdout.toString().toLowerCase();
    for (const r of todo.filter((x) => x.cwd === cwd)) {
      if (r.commits.some((c) => revertsHash(body, c.toLowerCase())) && noteOutcome(r, "wrong", "revert", new Date(now).toISOString())) added++;
    }
  }
  return added;
}
