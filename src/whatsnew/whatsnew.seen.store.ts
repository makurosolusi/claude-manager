import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { atomicWrite } from "../server/workspace.atomic.ts";
import { compareVersions } from "../update/version.compare.ts";
import type { ReleaseNotes, WhatsnewSeen } from "./whatsnew.types.ts";

// What the owner has seen of the notes, in one small file of the app dir (per machine: a remote keeps its own).
// Opening the page (or Mark all as seen) clears the unread count; the toast records the build it was shown for.

export const SEEN_FILE = "whatsnew-seen.json";
/** Unreleased item ids kept; the oldest go first. */
export const MAX_SEEN_IDS = 500;

export const seenPath = (): string => join(appDir(), SEEN_FILE);
const isVersion = (v: unknown): v is string => typeof v === "string" && /^\d+\.\d+\.\d+$/.test(v);

/** Without a file: the release before the running version counts as seen, so this update's notes show as new. */
export function defaultSeen(notes: ReleaseNotes): WhatsnewSeen {
  const older = notes.releases.find((r) => isVersion(r.version) && isVersion(notes.version) && compareVersions(r.version, notes.version) < 0);
  return { version: older?.version ?? null, unreleasedIds: [], toastFor: null };
}

function parseSeen(raw: unknown): WhatsnewSeen {
  if (typeof raw !== "object" || raw === null) throw new Error("not a JSON object");
  const r = raw as Record<string, unknown>;
  if (r.version !== null && !isVersion(r.version)) throw new Error("version must be x.y.z or null");
  if (!Array.isArray(r.unreleasedIds) || r.unreleasedIds.some((i) => typeof i !== "string")) throw new Error("unreleasedIds must be a list of strings");
  if (r.toastFor !== null && typeof r.toastFor !== "string") throw new Error("toastFor must be a string or null");
  return { version: r.version, unreleasedIds: (r.unreleasedIds as string[]).slice(-MAX_SEEN_IDS), toastFor: r.toastFor, ...(r.marked !== false && { marked: true }) };
}

/** The stored state; a missing file gives defaultSeen, a broken one too (logged): it must never stop the dashboard. */
export function loadSeen(notes: ReleaseNotes): WhatsnewSeen {
  let text: string;
  try {
    text = readFileSync(seenPath(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return defaultSeen(notes);
    throw new Error(`whatsnew: read ${SEEN_FILE}: ${(err as Error).message}`);
  }
  try {
    return parseSeen(JSON.parse(text));
  } catch (err) {
    console.warn(`whatsnew: ${SEEN_FILE} is unreadable, starting from the default: ${(err as Error).message}`);
    return defaultSeen(notes);
  }
}

/** Writes the state (owner-only file, atomic). */
export function saveSeen(seen: WhatsnewSeen): void {
  mkdirSync(appDir(), { recursive: true });
  // `marked: false` is written out: a file without the key is from a version before it, so of a returning user.
  const clean = { ...seen, unreleasedIds: seen.unreleasedIds.slice(-MAX_SEEN_IDS), marked: seen.marked === true };
  atomicWrite(seenPath(), new TextEncoder().encode(`${JSON.stringify(clean, null, 2)}\n`), { mode: 0o600 });
}

/** Mark all as seen: up to the newest version in the notes, plus every Unreleased item. Returns the saved state. */
export function markAllSeen(notes: ReleaseNotes): WhatsnewSeen {
  const before = loadSeen(notes);
  const versions = [notes.version, ...notes.releases.map((r) => r.version)].filter(isVersion);
  const newest = versions.reduce<string | null>((a, v) => (a === null || compareVersions(v, a) > 0 ? v : a), null);
  const ids = notes.releases.filter((r) => r.version === null).flatMap((r) => r.items.map((i) => i.id));
  const unreleasedIds = [...new Set([...before.unreleasedIds.filter((i) => !ids.includes(i)), ...ids])];
  const seen: WhatsnewSeen = { version: newest, unreleasedIds: unreleasedIds.slice(-MAX_SEEN_IDS), toastFor: before.toastFor, marked: true };
  saveSeen(seen);
  return seen;
}

/** Records that the update toast was shown (or closed) for build `key`. Returns the saved state. */
export function markToast(notes: ReleaseNotes, key: string): WhatsnewSeen {
  const seen = { ...loadSeen(notes), toastFor: key };
  saveSeen(seen);
  return seen;
}
