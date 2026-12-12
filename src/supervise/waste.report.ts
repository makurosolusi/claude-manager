import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { superviseDir } from "./episodes.log.ts";
import { budgetFor, kTokens } from "./budget.rules.ts";

// Per-worker waste and token totals, one line per ended worker in `supervise/waste/<UTC day>.jsonl` (ids, roles and
// counts only), and the daily report over them: per project and role, the tokens spent, wasted and workers over budget.

/** One ended worker. `project` is the manager's project key. */
export interface WasteLine { at: string; project: string; managerId: string; agentId: string; role: string; used: number; wasted: number }
export interface ReportRow { project: string; role: string; workers: number; used: number; wasted: number; overBudget: number }

const wasteDir = () => join(superviseDir(), "waste");
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const STAMP = "report.stamp";

export const wastePath = (day: string) => join(wasteDir(), `${day}.jsonl`);

/** Appends one worker's line to the log of the day of `now`. Throws with the path on a write failure. */
export function appendWaste(line: WasteLine, now: number): void {
  const path = wastePath(dayOf(now));
  assertTestWriteSafe(path);
  try {
    mkdirSync(wasteDir(), { recursive: true, mode: 0o700 });
    appendFileSync(path, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  } catch (err) {
    throw new Error(`append waste line ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** The lines of `day` (YYYY-MM-DD); a torn line is skipped. */
export function readWaste(day: string): WasteLine[] {
  if (!DAY_RE.test(day)) throw new Error(`bad day "${day}", expected YYYY-MM-DD`);
  const path = wastePath(day);
  if (!existsSync(path)) return [];
  const out: WasteLine[] = [];
  for (const l of readFileSync(path, "utf8").split("\n")) {
    if (!l) continue;
    try {
      out.push(JSON.parse(l) as WasteLine);
    } catch {
      continue; // a half-written last line: the rest still counts
    }
  }
  return out;
}

/** Totals per project and role, most wasted first. */
export function reportRows(lines: WasteLine[]): ReportRow[] {
  const rows = new Map<string, ReportRow>();
  for (const l of lines) {
    const k = `${l.project}\u0000${l.role}`;
    const r = rows.get(k) ?? { project: l.project, role: l.role, workers: 0, used: 0, wasted: 0, overBudget: 0 };
    rows.set(k, r);
    r.workers++;
    r.used += l.used;
    r.wasted += l.wasted;
    if (l.used >= budgetFor(l.role)) r.overBudget++;
  }
  return [...rows.values()].sort((a, b) => b.wasted - a.wasted || b.used - a.used);
}

/** The report text of `day`: one line per project and role. */
export function reportText(day: string, lines: WasteLine[] = readWaste(day)): string {
  if (!lines.length) return `Waste report ${day}: no workers ended.`;
  const rows = reportRows(lines);
  const wasted = rows.reduce((n, r) => n + r.wasted, 0);
  const used = rows.reduce((n, r) => n + r.used, 0);
  const head = `Waste report ${day}: ${kTokens(wasted)} of ${kTokens(used)} work tokens wasted (repeated commands with no edit between).`;
  return [head, ...rows.map((r) => `  ${r.project} ${r.role}: ${r.workers} worker(s), ${kTokens(r.used)} used, ${kTokens(r.wasted)} wasted${r.overBudget ? `, ${r.overBudget} over budget` : ""}`)].join("\n");
}

/**
 * After UTC midnight, once: reports the previous day through `publish` (skipped when no worker ended that day) and stamps
 * today. Returns the report text when one was published. A failing `publish` leaves the stamp unset, so the next tick retries.
 */
export async function dailyReport(now: number, publish: (title: string, text: string) => Promise<unknown>): Promise<string | null> {
  const today = dayOf(now);
  const stamp = join(wasteDir(), STAMP);
  const last = existsSync(stamp) ? readFileSync(stamp, "utf8").trim() : "";
  if (last >= today) return null;
  const day = dayOf(now - DAY_MS);
  const lines = readWaste(day);
  const text = lines.length ? reportText(day, lines) : null;
  if (text) await publish(`waste report ${day}: ${kTokens(lines.reduce((n, l) => n + l.wasted, 0))} wasted`, text);
  assertTestWriteSafe(stamp);
  mkdirSync(wasteDir(), { recursive: true, mode: 0o700 });
  writeFileSync(stamp, `${today}\n`, { mode: 0o600 });
  return text;
}
