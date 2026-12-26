import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import type { LessonSignal } from "./lessons.types.ts";

// The critic's record: one line per look it took and per miss or false alarm taught to it. No text, no project. Sync (hook path).

/** The record is rolled once at this size; the previous one is `<path>.1`. */
const ROLL_BYTES = 256 * 1024;

export type Verdict = "PASS" | "PASS WITH POINTS" | "SEND BACK";
export interface LookFacts { verdict: Verdict | null; blocking: number; should: number; small: number }
export type RecordLine = { at: string } & (({ agentId: string } & LookFacts) | { signal: LessonSignal });

export const criticRecordPath = (): string => join(appDir(), "lessons", "critic.record.jsonl");

const VERDICT = "(SEND BACK|PASS WITH POINTS|PASS)\\b";

/** The verdict (a line of its own, else one on the STATUS line) and the findings counted per severity. */
export function parseReport(report: string): LookFacts {
  const own = new RegExp(`^[\\s>#*_\`-]*(?:(?:VERDICT|Verdict)\\s*:\\s*)?[*_\`]*${VERDICT}`, "m").exec(report);
  const found = own ?? new RegExp(`^\\s*STATUS:.*?${VERDICT}`, "m").exec(report);
  const count = (severity: string) => report.match(new RegExp(`^\\s*(?:(?:[-*]|\\d+[.)])\\s+)?[*_\`]*\\[${severity}\\]`, "gm"))?.length ?? 0;
  return { verdict: (found?.[1] as Verdict) ?? null, blocking: count("blocking"), should: count("should"), small: count("small") };
}

function append(line: RecordLine): void {
  const path = criticRecordPath();
  assertTestWriteSafe(path);
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (existsSync(path) && statSync(path).size > ROLL_BYTES) renameSync(path, `${path}.1`);
    appendFileSync(path, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  } catch (err) {
    throw new Error(`append critic record ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** A stopped worker's final report: a look when it is the critic. Fails open with one stderr line. */
export function noteLook(role: string, agentId: string, report: string, now = new Date()): void {
  if (role !== "critic") return;
  try {
    append({ at: now.toISOString(), agentId, ...parseReport(report) });
  } catch (err) {
    process.stderr.write(`claude-manager hook verify-subagent: critic look of ${agentId} not recorded: ${(err as Error).message.slice(0, 300)}\n`);
  }
}

export const noteSignal = (signal: LessonSignal, now = new Date()): void => append({ at: now.toISOString(), signal });

/** The record, oldest first; a torn line is skipped. */
export function readCriticRecord(path = criticRecordPath()): RecordLine[] {
  return [`${path}.1`, path].flatMap((p) => (existsSync(p) ? readFileSync(p, "utf8").split("\n") : [])).flatMap((raw) => {
    try {
      const l = JSON.parse(raw) as RecordLine;
      return typeof l?.at === "string" ? [l] : [];
    } catch {
      return []; // an empty or torn line is not a record
    }
  });
}
