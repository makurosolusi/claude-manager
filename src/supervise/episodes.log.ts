import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import type { Episode } from "../verify/verify.types.ts";

// The watchdog's episode log, one JSON line per ladder step: `supervise/<YYYY-MM-DD>.jsonl` (UTC day). Ids, kinds and
// counts only: never a command, brief or transcript text.

/** One logged step. `id` ties the steps of an episode (the alert id); `action` is what the host itself did. */
export type EpisodeLine = Episode & { id: string; action?: "drain" | "stop" };

export const superviseDir = () => join(appDir(), "supervise");
export const episodesPath = (now: number) => join(superviseDir(), `${new Date(now).toISOString().slice(0, 10)}.jsonl`);

/** Appends `line` to the log of the day of `now`. Throws with the path on a write failure. */
export function appendEpisode(line: EpisodeLine, now: number): void {
  const path = episodesPath(now);
  assertTestWriteSafe(path);
  try {
    mkdirSync(superviseDir(), { recursive: true, mode: 0o700 });
    appendFileSync(path, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  } catch (err) {
    throw new Error(`append watchdog episode ${path}: ${(err as Error).message}`, { cause: err });
  }
}
