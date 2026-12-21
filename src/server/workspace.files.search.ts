import { lstat, readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { confine } from "./workspace.path.ts";

// GET /api/workspace/files/search: names under the project that contain the query, in folders the tree never opened.
// Read-only. Symlinks are never followed (a link is neither listed nor walked), so the walk cannot leave the project root.

export const MAX_RESULTS = 200;
/** Entries looked at and wall-clock time before the walk gives up and answers with what it has. */
export const MAX_ENTRIES = 50_000;
export const MAX_WALK_MS = 1_500;
/** Never searched: the tree mutes these (workspace.tree.ts DEFAULT_IGNORED); `.git` and `node_modules` are skipped whatever else is set. */
const SKIPPED = new Set(["node_modules", "dist", "build", ".next", "coverage", ".git"]);

export interface SearchHit { path: string; kind: "file" | "dir" }
export interface SearchResult { query: string; results: SearchHit[]; capped: boolean }
export interface SearchLimits { results: number; entries: number; ms: number }
const DEFAULT_LIMITS: SearchLimits = { results: MAX_RESULTS, entries: MAX_ENTRIES, ms: MAX_WALK_MS };

/** Plain names of the project's root `.gitignore` (the same subset the tree mutes: no globs, negations or nested paths). */
async function gitignoreNames(root: string): Promise<string[]> {
  try {
    return (await readFile(join(root, ".gitignore"), "utf8")).split("\n").map((l) => l.trim().replace(/^\//, "").replace(/\/$/, "")).filter((l) => l && !l.startsWith("#") && !l.startsWith("!") && !/[*?[\]/\\]/.test(l));
  } catch {
    return []; // no readable .gitignore: the fixed list alone applies
  }
}

/** Entries whose path contains `query` (any case), best first: an exact name, a name start, a name hit, then a path hit. `dir` limits the walk to one folder. */
export async function searchFiles(root: string, query: string, dir = "", limits: SearchLimits = DEFAULT_LIMITS): Promise<SearchResult> {
  const q = query.trim().toLowerCase();
  const start = confine(root, dir, false);
  if (!q) return { query: "", results: [], capped: false };
  // Async fs: the walk can take up to limits.ms and must never block the dashboard server (test/fs.guard.test.ts).
  const skip = new Set([...SKIPPED, ...(await gitignoreNames(root))]);
  const hits: Array<SearchHit & { rank: number }> = [];
  const deadline = Date.now() + limits.ms;
  let seen = 0;
  let capped = false;
  const queue = [start];
  for (let at = 0; at < queue.length && !capped; at++) {
    let names: string[];
    try {
      names = (await readdir(queue[at]!)).sort();
    } catch {
      continue; // a folder that vanished or cannot be read is skipped, not fatal
    }
    for (const name of names) {
      if (skip.has(name)) continue;
      if (++seen > limits.entries || Date.now() > deadline) { capped = true; break; }
      const full = join(queue[at]!, name);
      let st;
      try {
        st = await lstat(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      const kind = st.isDirectory() ? "dir" : st.isFile() ? "file" : null;
      if (!kind) continue;
      const path = relative(root, full).split(sep).join("/");
      const lower = name.toLowerCase();
      if (path.toLowerCase().includes(q)) {
        if (hits.length >= limits.results) { capped = true; break; }
        hits.push({ path, kind, rank: lower === q ? 0 : lower.startsWith(q) ? 1 : lower.includes(q) ? 2 : 3 });
      }
      if (kind === "dir") queue.push(full);
    }
  }
  hits.sort((a, b) => a.rank - b.rank || a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path));
  return { query: query.trim(), results: hits.map(({ path, kind }) => ({ path, kind })), capped };
}
