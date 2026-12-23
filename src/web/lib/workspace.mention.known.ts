import { useEffect, useMemo, useState } from "react";
import { listDir, parentOf, whyFailed } from "./workspace.files.ts";

// Which bare `@name` mentions (Makefile, `@scope/pkg`) name real project files, so only those become chips. One folder
// listing per distinct parent folder, cached per project for the page's life; the change history counts as known too.

const listings = new Map<string, Promise<string[]>>();

/** The paths in `dir` (its first page), read once per project and folder; a failed read lists nothing and is logged once. */
function namesIn(root: string, dir: string): Promise<string[]> {
  const key = `${root}\u0000${dir}`;
  let p = listings.get(key);
  if (!p) {
    // ponytail: first page only; a folder past one page can miss a bare name, which then stays text (never a wrong chip).
    p = listDir(root, dir).then((page) => page.items.map((i) => i.path), (e: unknown) => {
      console.warn(`mention check: cannot list "${dir || "."}" in ${root}: ${whyFailed(e)}`);
      return [];
    });
    listings.set(key, p);
  }
  return p;
}

/** The folders to list for `candidates`, each once. */
export const foldersOf = (candidates: readonly string[]): string[] => [...new Set(candidates.map(parentOf))];

/** A check for "this path exists": the candidates' folders as listed, plus `extra` (files the change history knows). */
export function useKnownPaths(root: string | undefined, candidates: readonly string[], extra: readonly string[]): (path: string) => boolean {
  const [found, setFound] = useState<ReadonlySet<string>>(new Set());
  const want = foldersOf(candidates).sort().join("\n");
  useEffect(() => {
    if (!root || !want) return;
    let alive = true;
    Promise.all(want.split("\n").map((d) => namesIn(root, d))).then((lists) => { if (alive) setFound(new Set(lists.flat())); });
    return () => { alive = false; };
  }, [root, want]);
  // The same function while its answers are the same: every message of his is drawn again when it changes.
  const more = [...new Set(extra)].sort().join("\n");
  return useMemo(() => { const known = new Set([...found, ...more.split("\n")]); return (path: string) => path !== "" && known.has(path); }, [found, more]);
}
