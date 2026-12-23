// T-1169: the lag numbers the dashboard posts (web/lib/video.stats.ts), one JSON line per post in the app's own folder.
// Numbers and fixed words only: no site, title, address or browser name gets here.
import { appendFileSync, chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir } from "../app.paths.ts";
import type { StatsBody } from "../web/lib/video.stats.ts";

export const STATS_FILE_MAX_BYTES = 256 * 1024;
export const videoStatsPath = () => join(appDir(), "video.stats.jsonl");
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

/** The newest lines that fit in half the cap. */
function newestHalf(text: string): string {
  const lines = text.split("\n").filter(Boolean);
  let size = 0, from = lines.length;
  while (from > 0 && size + Buffer.byteLength(lines[from - 1]!) + 1 <= STATS_FILE_MAX_BYTES / 2) size += Buffer.byteLength(lines[--from]!) + 1;
  return lines.slice(from).map((line) => `${line}\n`).join("");
}

export function appendVideoStats(body: StatsBody, at: number, path = videoStatsPath()): void {
  const line = `${JSON.stringify({ at: new Date(at).toISOString(), ...body })}\n`;
  mkdirSync(dirname(path), { recursive: true, mode: DIR_MODE });
  const size = statSync(path, { throwIfNoEntry: false })?.size;
  if (size !== undefined && size + Buffer.byteLength(line) > STATS_FILE_MAX_BYTES) {
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, newestHalf(readFileSync(path, "utf8")), { mode: FILE_MODE });
    renameSync(tmp, path);
  }
  appendFileSync(path, line, { mode: FILE_MODE });
  chmodSync(path, FILE_MODE);
}
