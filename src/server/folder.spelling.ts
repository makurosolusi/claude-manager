import { statSync } from "node:fs";
import { dirname } from "node:path";
import { neverLookUp } from "../storage/path.real.ts";

// One folder can be written in more than one way (`/Users/x/Projects/app` and `/Users/x/projects/app` on a disk that ignores
// letter case, a symlink). The projects list knows a folder by one spelling, so a chat started under another is told by that one.

/** A folder keeps its identity this long before it is looked up again: the managers list is polled. */
export const FOLDER_ID_MS = 60_000;
const ids = new Map<string, { at: number; id: string | null }>();

/** Device and inode of a folder; null when it is gone, not readable, or a path that must not be looked up. */
function folderId(path: string, now: number): string | null {
  const kept = ids.get(path);
  if (kept && now - kept.at < FOLDER_ID_MS) return kept.id;
  let id: string | null = null;
  if (!neverLookUp(path)) {
    const st = statSync(path, { throwIfNoEntry: false, bigint: true });
    id = st ? `${st.dev}:${st.ino}` : null;
  }
  ids.set(path, { at: now, id });
  return id;
}

/** `folderId` for a folder that may refuse to be read: then only its name counts. */
function idOrNull(path: string, now: number): string | null {
  try {
    return folderId(path, now);
  } catch {
    ids.set(path, { at: now, id: null }); // no access, or a file in the middle of the path: compared by name, as before
    return null;
  }
}

/** Tests change folders under the same name. */
export const forgetFolderIds = (): void => ids.clear();

/**
 * How the projects list writes a folder: `cwd` with its deepest listed parent (or itself) in the list's own spelling. A folder in
 * no listed one comes back as given.
 */
export function listedSpelling(listed: readonly string[], now = Date.now()): (cwd: string) => string {
  const names = new Set(listed);
  for (const [path, kept] of ids) if (now - kept.at >= FOLDER_ID_MS) ids.delete(path);
  let byId: Map<string, string> | undefined;
  return (cwd) => {
    if (names.has(cwd)) return cwd;
    byId ??= new Map(listed.flatMap((path) => { const id = idOrNull(path, now); return id ? [[id, path] as const] : []; }));
    for (let at = cwd; ; at = dirname(at)) {
      if (names.has(at)) return cwd;
      const id = idOrNull(at, now);
      const as = id ? byId.get(id) : undefined;
      if (as) return `${as}${cwd.slice(at.length)}`;
      if (at === dirname(at)) return cwd;
    }
  };
}
