import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import type { SleepScope } from "./policy.types.ts";

// The audit of sleep changes: one JSON line per on, off, extend or expiry, in the protected `sleep` state folder (a worker cannot
// edit it). It also drives the manager rate limit and the one `sleep` host event (host.sleep.ts re-reads the last line).

/** Lines kept; older ones are dropped when the file grows past it. */
export const SLEEP_EVENTS_KEEP = 500;
const [FILE_MODE, DIR_MODE] = [0o600, 0o700];

export interface SleepEvent {
  id: string;
  at: string;
  /** `expire`: the sleep ended by its timer (the dashboard's sync tick), nobody changed it. */
  action: "on" | "off" | "extend" | "expire";
  /** "manager:<id>", "cli", "dashboard" or "auto" (the timer). */
  by: string;
  reason: string;
  /** The end after the change (for `expire`, the end that passed); absent for `off`. */
  until?: string;
  scope?: SleepScope;
}

export const sleepEventsPath = (): string => join(appDir(), "sleep", "events.jsonl");

/** True for a change a manager made: the rate limit counts these only. */
export const byManager = (e: Pick<SleepEvent, "by">): boolean => e.by.startsWith("manager:");

/** Every kept event, oldest first; a line that does not parse is skipped. A missing file is no events. */
export function readSleepEvents(): SleepEvent[] {
  let text: string;
  try {
    text = readFileSync(sleepEventsPath(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`sleep events: cannot read ${sleepEventsPath()}: ${(err as Error).message}`, { cause: err });
  }
  return text.split("\n").flatMap((line) => {
    try {
      const e = line ? (JSON.parse(line) as SleepEvent) : null;
      return e && typeof e.id === "string" && typeof e.by === "string" && typeof e.at === "string" ? [e] : [];
    } catch {
      return []; // a torn last line from a crash: the rest is still good
    }
  });
}

/** Appends one event (id and time are set here) and trims the file to the last SLEEP_EVENTS_KEEP lines; returns the stored event. */
export function appendSleepEvent(e: Omit<SleepEvent, "id" | "at">, now = new Date()): SleepEvent {
  const event: SleepEvent = { id: crypto.randomUUID(), at: now.toISOString(), ...e };
  const path = sleepEventsPath();
  mkdirSync(join(appDir(), "sleep"), { recursive: true, mode: DIR_MODE });
  appendFileSync(path, `${JSON.stringify(event)}\n`, { mode: FILE_MODE });
  const all = readSleepEvents();
  if (all.length > SLEEP_EVENTS_KEEP) writeFileSync(path, all.slice(-SLEEP_EVENTS_KEEP).map((x) => `${JSON.stringify(x)}\n`).join(""), { mode: FILE_MODE });
  return event;
}

/** The newest event, or null. */
export const lastSleepEvent = (): SleepEvent | null => readSleepEvents().at(-1) ?? null;

/** How many events a manager made at or after `sinceMs`. */
export const managerChangesSince = (sinceMs: number): number =>
  readSleepEvents().filter((e) => byManager(e) && Date.parse(e.at) >= sinceMs).length;
