import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir } from "../app.paths.ts";

// Dismissed policy suggestions: `row.cap` → when the owner dismissed it. A dismissal hides the cell for DISMISS_DAYS.

export const DISMISS_DAYS = 7;
const DAY_MS = 86_400_000;
type Dismissed = Record<string, string>;

/** `~/.claude-manager/suggestions.dismissed.json`. */
export const dismissedPath = () => join(appDir(), "suggestions.dismissed.json");
const key = (row: string, cap: string) => `${row}.${cap}`;

/** Dismissals still in effect at `now`; a missing file is none, a malformed one throws with the path. */
export function readDismissed(now: Date): Dismissed {
  const path = dismissedPath();
  if (!existsSync(path)) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`read ${path}: ${(err as Error).message}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`read ${path}: expected an object`);
  const from = now.getTime() - DISMISS_DAYS * DAY_MS;
  return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter(([, at]) => typeof at === "string" && Date.parse(at) >= from)) as Dismissed;
}

/** True when `row.cap` was dismissed in the last DISMISS_DAYS days. */
export const isDismissed = (d: Dismissed, row: string, cap: string): boolean => key(row, cap) in d;

/** Dismisses `row.cap` at `now`, or un-dismisses it (Undo) when `on` is false. Expired entries are dropped on write. */
export function setDismissed(row: string, cap: string, on: boolean, now: Date): void {
  const d = readDismissed(now);
  if (on) d[key(row, cap)] = now.toISOString(); else delete d[key(row, cap)];
  const path = dismissedPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify(d, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}
