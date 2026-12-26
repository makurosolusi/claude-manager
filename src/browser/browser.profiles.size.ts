import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { walkSize } from "../machine/disk.walk.ts";
import { browserDir, PROFILE_NAME_RE, profileDir } from "./browser.paths.ts";

// What each profile takes on disk. A Chrome profile is thousands of files, so it is measured in the background, at most
// every 6 h, and kept in a file: a request reads the last figure and never waits for a new one.

export const SIZE_MAX_AGE_MS = 6 * 3_600_000;
interface Size { bytes: number; at: number }

const sizesFile = () => join(browserDir(), "profiles.sizes.json");

function readSizes(file = sizesFile()): Record<string, Size> {
  try {
    return (JSON.parse(readFileSync(file, "utf8")) ?? {}) as Record<string, Size>;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT" || e instanceof SyntaxError) return {}; // a cache: measured again
    throw new Error(`read ${file}: ${(e as Error).message}`, { cause: e });
  }
}

function writeSizes(file: string, sizes: Record<string, Size>): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(sizes)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

/** The last measured size of each known profile; a name that was never measured is absent. */
export const profileSizes = (): Map<string, number> => new Map(Object.entries(readSizes()).map(([name, s]) => [name, s.bytes]));

let job: Promise<void> | null = null;
/** Resolves when no measurement is running. */
export const sizesSettled = (): Promise<void> => job ?? Promise.resolve();

/** Starts measuring the profiles whose figure is missing or older than 6 h; returns at once, one pass at a time. */
export function measureStale(names: readonly string[], now = Date.now()): void {
  if (job) return;
  const file = sizesFile();
  const known = readSizes(file);
  // Paths are resolved now, so a pass still running after the app dir changes never writes into the new one.
  const due = names.filter((n) => PROFILE_NAME_RE.test(n) && !(now - (known[n]?.at ?? -Infinity) < SIZE_MAX_AGE_MS)).map((name) => ({ name, dir: profileDir(name) }));
  if (!due.length) return;
  job = (async () => {
    for (const { name, dir } of due) {
      const { bytes } = await walkSize(dir);
      writeSizes(file, { ...readSizes(file), [name]: { bytes, at: now } });
    }
  })().catch((e: unknown) => console.warn(`browser: measuring profile sizes into ${file} stopped: ${(e as Error).message}`))
    .finally(() => { job = null; });
}

/** Drops a profile's figure: a later profile of the same name is measured afresh. */
export function forgetSize(name: string): void {
  const file = sizesFile();
  const sizes = readSizes(file);
  if (!(name in sizes)) return;
  delete sizes[name];
  writeSizes(file, sizes);
}
