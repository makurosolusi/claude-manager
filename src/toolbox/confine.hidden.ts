import { readdir, readlink, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { LOCKED_NAMES, namesPattern, SECRET_NAMES } from "./toolbox.names";

/** What exists in a folder and has to be covered one by one. */
export interface HiddenEntries {
  secrets: { path: string; dir: boolean }[];
  locked: string[];
  /** Where links with a locked name (or inside a locked folder) lead: what is read through them. */
  targets: string[];
}

const SECRET = new RegExp(`^${namesPattern(SECRET_NAMES)}$`);
const LOCKED = new RegExp(`^${namesPattern(LOCKED_NAMES)}$`);
const SCAN_LIMIT = 200_000;

async function target(link: string): Promise<string> {
  try {
    return await realpath(link);
  } catch (err) {
    // Leads nowhere yet (or in a circle): the place it names must not be created either.
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ELOOP") throw err;
    return resolve(dirname(link), await readlink(link));
  }
}

/** True for a secret that is one only inside its folder: moving that folder would show it. */
export const hiddenByFolder = (path: string): boolean => !SECRET.test(basename(path));

/** Finds what must be covered below `root`; throws when it is too big to look through completely. */
export async function findHidden(root: string, limit = SCAN_LIMIT): Promise<HiddenEntries> {
  const out: HiddenEntries = { secrets: [], locked: [], targets: [] };
  const folders: [string, boolean][] = [[root, false]];
  let seen = 0;
  for (let next = folders.pop(); next !== undefined; next = folders.pop()) {
    const [folder, inLocked] = next;
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (++seen > limit) throw new Error(`folder has more than ${limit} entries, cannot check all of them: ${root}`);
      const path = join(folder, entry.name);
      const locked = LOCKED.test(entry.name);
      if (entry.isSymbolicLink()) {
        if (locked || inLocked) out.targets.push(await target(path));
        continue;
      }
      // As on macOS, both parts of a two-part name must lie below the root.
      if (SECRET.test(entry.name) || (folder !== root && SECRET.test(`${basename(folder)}/${entry.name}`))) {
        out.secrets.push({ path, dir: entry.isDirectory() });
        continue;
      }
      if (locked) out.locked.push(path);
      // Git's own store is left out: it is large, and nothing in it is secret or locked by its own name.
      if (entry.isDirectory() && entry.name.toLowerCase() !== ".git") folders.push([path, inLocked || locked]);
    }
  }
  return out;
}
