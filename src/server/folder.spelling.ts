import { dirname } from "node:path";
import { safeIdentity } from "../host/fs.safe.ts";

// One folder can be written in more than one way (`/Users/x/Projects/app` and `/Users/x/projects/app` on a disk that ignores
// letter case, a symlink). The projects list knows a folder by one spelling, so a chat started under another is told by that one.

/** A folder keeps its identity this long before it is looked up again: the managers list is polled. */
export const FOLDER_ID_MS = 60_000;
const ids = new Map<string, { at: number; id: Promise<string | null> }>();

/** Device and inode of a folder; null when it is gone, not readable or not answering: then only its name counts. */
function folderId(path: string, now: number): Promise<string | null> {
  const kept = ids.get(path);
  if (kept && now - kept.at < FOLDER_ID_MS) return kept.id;
  const id = safeIdentity(path).then((r) => (r.ok ? r.value : null));
  ids.set(path, { at: now, id });
  return id;
}

/** Tests change folders under the same name. */
export const forgetFolderIds = (): void => ids.clear();

/**
 * How the projects list writes a folder: `cwd` with its deepest listed parent (or itself) in the list's own spelling. A folder in
 * no listed one comes back as given.
 */
export function listedSpelling(listed: readonly string[], now = Date.now()): (cwd: string) => Promise<string> {
  const names = new Set(listed);
  for (const [path, kept] of ids) if (now - kept.at >= FOLDER_ID_MS) ids.delete(path);
  let byId: Promise<Map<string, string>> | undefined;
  const lookUp = async () => {
    const found = await Promise.all(listed.map(async (path) => [await folderId(path, now), path] as const));
    return new Map(found.flatMap(([id, path]) => (id ? [[id, path] as const] : [])));
  };
  return async (cwd) => {
    if (names.has(cwd)) return cwd;
    const known = await (byId ??= lookUp());
    for (let at = cwd; ; at = dirname(at)) {
      if (names.has(at)) return cwd;
      const id = await folderId(at, now);
      const as = id ? known.get(id) : undefined;
      if (as) return `${as}${cwd.slice(at.length)}`;
      if (at === dirname(at)) return cwd;
    }
  };
}
