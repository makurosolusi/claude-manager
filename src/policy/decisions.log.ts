import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { maskText } from "../claude/secret.mask.ts";

// Manager decision log (v2.0.0): every grant, decline, did-it-myself and escalation a manager makes, with its reason and
// risk check, so the owner can review it. Append-only JSONL: there is no edit or delete path. Read newest first from the
// tail, so the file is never loaded whole.

export const DECISIONS = ["granted", "declined", "did-it-myself", "escalated-to-owner"] as const;
export type Decision = (typeof DECISIONS)[number];
export const RISKS = ["low", "medium", "high"] as const;
export type Risk = (typeof RISKS)[number];
export const REASON_MIN = 10;
export const REASON_MAX = 500;
export const SUMMARY_MAX = 300;
export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;
const WORKER_MAX = 64;
const CHUNK = 64 * 1024;
const NL = 10;

export interface RiskCheck { reversible: boolean; outsideProject: boolean; touchesSecrets: boolean; risk: Risk; note?: string }
export interface DecisionGrant { caps: string[]; ttlMin?: number; overlayId: string }
export interface DecisionRecord {
  id: string; at: string; project: string; managerId?: string; sessionId?: string; worker: string; summary?: string;
  decision: Decision; reason: string; riskCheck: RiskCheck; grant?: DecisionGrant;
}
export type DecisionInput = Omit<DecisionRecord, "id" | "at">;

export const decisionsPath = () => join(appDir(), "decisions.jsonl");

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** Masked (no secrets), trimmed and capped. */
const clean = (s: string, max: number) => maskText(s.trim(), { prose: true }).text.slice(0, max);
const bad = (m: string): never => { throw new CliError(m); };

/** The `riskCheck` problem, or null when it has `risk` and the three booleans. */
export function riskCheckProblem(v: unknown): string | null {
  if (!isRecord(v)) return "riskCheck is required: { reversible, outsideProject, touchesSecrets, risk }";
  for (const k of ["reversible", "outsideProject", "touchesSecrets"]) if (typeof v[k] !== "boolean") return `riskCheck.${k} must be true or false`;
  if (!RISKS.includes(v.risk as Risk)) return `riskCheck.risk must be one of: ${RISKS.join(", ")}`;
  return null;
}

/** The `reason` problem, or null when it is at least REASON_MIN characters. */
export function reasonProblem(v: unknown): string | null {
  return typeof v === "string" && v.trim().length >= REASON_MIN ? null : `reason is required: at least ${REASON_MIN} characters saying why`;
}

/** Validates one decision at the boundary; throws a CliError (400) naming the field. */
export function validateDecision(v: unknown): DecisionInput {
  const a = isRecord(v) ? v : {};
  if (!DECISIONS.includes(a.decision as Decision)) bad(`decision must be one of: ${DECISIONS.join(", ")}`);
  const reasonWhy = reasonProblem(a.reason);
  if (reasonWhy) bad(reasonWhy);
  const riskWhy = riskCheckProblem(a.riskCheck);
  if (riskWhy) bad(riskWhy);
  if (typeof a.worker !== "string" || !a.worker.trim() || a.worker.trim().length > WORKER_MAX) bad(`worker must be 1 to ${WORKER_MAX} characters`);
  if (typeof a.project !== "string" || !a.project.trim()) bad("project must be a non-empty path");
  const rc = a.riskCheck as RiskCheck;
  const note = typeof rc.note === "string" && rc.note.trim() ? clean(rc.note, SUMMARY_MAX) : undefined;
  const g = isRecord(a.grant) ? a.grant : undefined;
  return {
    project: String(a.project).trim(),
    ...(typeof a.managerId === "string" && a.managerId ? { managerId: a.managerId } : {}),
    ...(typeof a.sessionId === "string" && a.sessionId ? { sessionId: a.sessionId } : {}),
    worker: String(a.worker).trim(),
    ...(typeof a.summary === "string" && a.summary.trim() ? { summary: clean(a.summary, SUMMARY_MAX) } : {}),
    decision: a.decision as Decision,
    reason: clean(String(a.reason), REASON_MAX),
    riskCheck: { reversible: rc.reversible, outsideProject: rc.outsideProject, touchesSecrets: rc.touchesSecrets, risk: rc.risk, ...(note ? { note } : {}) },
    ...(g ? { grant: { caps: Array.isArray(g.caps) ? g.caps.map(String) : [], ...(typeof g.ttlMin === "number" ? { ttlMin: g.ttlMin } : {}), overlayId: String(g.overlayId ?? "") } } : {}),
  };
}

/** Validates and appends one record (a single O_APPEND write of one line); returns it. */
export function appendDecision(input: unknown, now: Date = new Date(), path = decisionsPath()): DecisionRecord {
  const rec: DecisionRecord = { id: crypto.randomUUID(), at: now.toISOString(), ...validateDecision(input) };
  mkdirSync(dirname(path), { recursive: true });
  try {
    appendFileSync(path, `${JSON.stringify(rec)}\n`, { mode: 0o600 });
  } catch (err) {
    throw new Error(`could not append decision ${rec.id} to ${path}: ${(err as Error).message}`);
  }
  return rec;
}

export interface DecisionFilter { project?: string; manager?: string; decision?: Decision; limit?: number; before?: number }
/** `next` is the byte offset to pass as `before` for the older page; absent at the start of the file. */
export interface DecisionPage { items: DecisionRecord[]; next?: number }

const matches = (r: DecisionRecord, f: DecisionFilter) =>
  (!f.project || r.project === f.project) && (!f.manager || r.managerId === f.manager || r.sessionId === f.manager) && (!f.decision || r.decision === f.decision);

/**
 * Newest first, scanning backward from byte offset `before` (default: end of file) in CHUNK reads, so memory stays
 * bounded. A line that is not valid JSON is skipped.
 * ponytail: a rare filter scans the whole file backward; add an index if the log grows past a few MB.
 */
export function readDecisions(f: DecisionFilter = {}, path = decisionsPath()): DecisionPage {
  const limit = Math.min(Math.max(1, f.limit ?? DEFAULT_LIMIT), MAX_LIMIT);
  if (!existsSync(path)) return { items: [] };
  const fd = openSync(path, "r");
  try {
    let end = Math.min(f.before ?? Infinity, fstatSync(fd).size);
    let carry = Buffer.alloc(0);
    const items: DecisionRecord[] = [];
    for (;;) {
      const start = Math.max(0, end - CHUNK);
      const buf = Buffer.alloc(end - start);
      readSync(fd, buf, 0, buf.length, start);
      let data = Buffer.concat([buf, carry]); // bytes [start, start + data.length)
      for (;;) {
        let len = data.length;
        while (len && data[len - 1] === NL) len--;
        data = data.subarray(0, len);
        if (!len) break;
        const nl = data.lastIndexOf(NL);
        if (nl < 0 && start > 0) break; // the line starts in an earlier chunk
        const lineStart = nl + 1;
        const rec = parseLine(data.subarray(lineStart).toString("utf8"));
        data = data.subarray(0, Math.max(nl, 0));
        if (rec && matches(rec, f)) {
          items.push(rec);
          if (items.length === limit) return { items, ...(start + lineStart > 0 ? { next: start + lineStart } : {}) };
        }
        if (nl < 0) break;
      }
      if (start === 0) break;
      carry = data;
      end = start;
    }
    return { items };
  } finally {
    closeSync(fd);
  }
}

function parseLine(line: string): DecisionRecord | null {
  try {
    const v = JSON.parse(line) as unknown;
    return isRecord(v) && typeof v.id === "string" && typeof v.at === "string" && DECISIONS.includes(v.decision as Decision) ? (v as unknown as DecisionRecord) : null;
  } catch {
    return null; // a torn or hand-edited line: skipped, the rest of the log still reads
  }
}

/** Calls `visit` on records newest first, page by page, until it returns false; memory stays one page. */
function scanBack(visit: (r: DecisionRecord) => boolean, path: string): void {
  for (let before: number | undefined; ; ) {
    const page = readDecisions({ limit: MAX_LIMIT, before }, path);
    for (const r of page.items) if (!visit(r)) return;
    if (page.next === undefined) return;
    before = page.next;
  }
}

/** How many decisions were logged in [since, until] (ISO times, both inclusive); stops at the first record older than `since`. */
export function countDecisions(since: string, until: string, path = decisionsPath()): number {
  let n = 0;
  scanBack((r) => {
    if (r.at < since) return false; // ISO strings of one format sort like time, and the log is in time order
    if (r.at <= until) n++;
    return true;
  }, path);
  return n;
}

/**
 * The distinct projects in the whole log, sorted, for the filter list.
 * ponytail: a chunked full scan on each call; fine up to a few MB of log, keep a project index past that.
 */
export function decisionProjects(path = decisionsPath()): string[] {
  const seen = new Set<string>();
  scanBack((r) => (seen.add(r.project), true), path);
  return [...seen].sort();
}
