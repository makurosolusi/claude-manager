import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir } from "../app.paths.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { readTail } from "../storage/jsonl.tail.ts";
import type { WorkItem } from "./work.types.ts";

// The small log for what transcripts don't hold: background model calls and quiet errors (docs/plans/work-log.md). One JSON
// line per event, mode 0600. Lines with the same id are one item: a later line adds to or replaces the earlier fields (a
// call's start and end, a problem seen again), and the first `at` stays. Kept 30 days.

export type LoggedItem = Exclude<WorkItem, { kind: "work" }>;
/** A line as written. `until` (ISO) is a model call's timeout: a start with no end reads "unknown" after it. */
export type WorkEvent = Partial<LoggedItem> & { id: string; kind: LoggedItem["kind"]; at: string; until?: string };

export const WORK_LOG_DAYS = 30;
/** A model start line without its own `until` counts as running this long. */
const RUNNING_DEFAULT_MS = 10 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

export const workLogPath = () => join(appDir(), "work.jsonl");

function parseLine(line: string): WorkEvent | null {
  try {
    const v = JSON.parse(line) as Partial<WorkEvent> | null;
    return v && typeof v.id === "string" && typeof v.at === "string" && (v.kind === "model" || v.kind === "problem") ? (v as WorkEvent) : null;
  } catch {
    return null; // a torn line: skipped, the rest of the log still reads
  }
}

const cutoff = (now: number) => new Date(now - WORK_LOG_DAYS * DAY_MS).toISOString();

const prunedOn = new Map<string, string>();

/** Drops lines older than the kept days, at most once a day per process. */
function prune(path: string, now: number): void {
  const day = new Date(now).toISOString().slice(0, 10);
  if (prunedOn.get(path) === day) return;
  prunedOn.set(path, day);
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
  const oldest = cutoff(now);
  const kept = lines.filter((l) => (parseLine(l)?.at ?? "") >= oldest);
  if (kept.length === lines.length) return;
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, kept.map((l) => `${l}\n`).join(""), { mode: 0o600 });
  renameSync(tmp, path);
}

/** Appends one event (a single O_APPEND write). Throws with the event id; a caller doing real work must not fail because of it. */
export function appendWork(event: WorkEvent, path = workLogPath(), now = Date.now()): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(event)}\n`, { mode: 0o600 });
    prune(path, now);
  } catch (err) {
    throw new Error(`work log: could not write ${event.kind} ${event.id} to ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** Every item of the kept days, lines of one id merged, secrets redacted; unordered. */
export function readWork(path = workLogPath(), now = Date.now()): LoggedItem[] {
  const oldest = cutoff(now);
  const byId = new Map<string, WorkEvent>();
  // Newest first, so reversed to let a later line win.
  const events = readTail<WorkEvent>(path, { parse: parseLine, match: (e) => e.at >= oldest, limit: Number.MAX_SAFE_INTEGER }).items.reverse();
  for (const e of events) {
    const prev = byId.get(e.id);
    byId.set(e.id, prev ? ({ ...prev, ...e, at: prev.at, until: e.until ?? prev.until } as WorkEvent) : e);
  }
  return [...byId.values()].map(({ until, ...e }): LoggedItem => {
    if (e.kind === "problem") {
      const p = e as Extract<LoggedItem, { kind: "problem" }>;
      return { ...p, where: p.where ?? "host", times: p.times ?? 1, text: redactSecrets(p.text ?? "") };
    }
    const m = { purpose: "", model: "", costUsd: null, state: "unknown" as const, ...(e as Partial<Extract<LoggedItem, { kind: "model" }>>) } as Extract<LoggedItem, { kind: "model" }>;
    const late = now > (until ? Date.parse(until) : Date.parse(m.at) + RUNNING_DEFAULT_MS);
    return { ...m, state: m.state === "running" && late ? "unknown" : m.state, ...(m.why ? { why: redactSecrets(m.why) } : {}) };
  });
}
