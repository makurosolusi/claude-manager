import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ensureHostDir, hostDir } from "./host.paths.ts";

// Managers the owner forgot (archived): session id -> ISO time. Their transcripts stay and still look recent, so without this the
// page would list them as managers running in a terminal. What they spent until that time still counts for the budget
// (budget.sessions.ts), so nobody leaves the list while the week that is counted can hold a cent of theirs.

/** Older ones kept beyond the days below: only recent sessions are ever listed. */
export const FORGOTTEN_MAX = 200;
/** Kept this long however many there are: past the rolling week of the budget. */
export const FORGOTTEN_KEEP_DAYS = 9;
const DAY_MS = 86_400_000;
let warned = "";
const forgottenPath = () => join(hostDir(), "forgotten.json");

/** The forgotten managers; none when the file is missing or unreadable (the same problem is logged once, the list is polled). */
export function readForgotten(): Record<string, string> {
  try {
    const v: unknown = JSON.parse(readFileSync(forgottenPath(), "utf8"));
    return Object.fromEntries(Object.entries(v && typeof v === "object" ? v : {}).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch (err) {
    const text = `forgotten managers ${forgottenPath()}: ${(err as Error).message}`;
    if ((err as NodeJS.ErrnoException).code !== "ENOENT" && text !== warned) console.warn((warned = text));
    return {};
  }
}

/** Records that session `ids` was let go at `at`, or several, each at its own time (`{ id: iso }`). */
export function markForgotten(ids: string | Readonly<Record<string, string>>, at = new Date()): void {
  const add = typeof ids === "string" ? { [ids]: at.toISOString() } : ids;
  const cut = at.getTime() - FORGOTTEN_KEEP_DAYS * DAY_MS;
  const all = [...Object.entries(readForgotten()).filter(([id]) => !(id in add)), ...Object.entries(add)];
  const kept = all.filter(([, iso], i) => i >= all.length - FORGOTTEN_MAX || Date.parse(iso) >= cut);
  ensureHostDir();
  const tmp = `${forgottenPath()}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(Object.fromEntries(kept))}\n`, { mode: 0o600 });
  renameSync(tmp, forgottenPath());
}
