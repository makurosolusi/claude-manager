import { statfsSync, type StatsFs } from "node:fs";

/** Bytes a normal user can still write on the disk holding `dir` (bavail * bsize); null when the disk cannot be read. */
export function freeDiskBytes(dir: string, statfs: (path: string) => Pick<StatsFs, "bavail" | "bsize"> = statfsSync): number | null {
  try {
    const s = statfs(dir);
    const free = Number(s.bavail) * Number(s.bsize);
    return Number.isFinite(free) ? free : null;
  } catch {
    return null; // a missing dir or an unsupported filesystem just means "unknown"; the page shows no disk figure
  }
}
