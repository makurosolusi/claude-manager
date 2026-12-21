import { useEffect, useState } from "react";
import { apiJson, whyFailed } from "./workspace.files.ts";

/** Cap the server applies (src/server/workspace.files.search.ts MAX_RESULTS); the "showing first 200" note names it. */
export const SEARCH_LIMIT = 200;
export const SEARCH_DEBOUNCE_MS = 200;

export interface SearchHit { path: string; kind: "file" | "dir" }
export interface SearchAnswer { query: string; results: SearchHit[]; capped: boolean }

export const searchProject = (root: string, q: string) =>
  apiJson<SearchAnswer>("GET", `/api/workspace/files/search?${new URLSearchParams({ root, q })}`);

/** How well a path matches: 0 exact name, 1 name starts with it, 2 name contains it, 3 only the folders do; -1 no match. */
export function matchRank(path: string, query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return -1;
  const name = (path.split("/").pop() ?? path).toLowerCase();
  if (name === q) return 0;
  if (name.startsWith(q)) return 1;
  if (name.includes(q)) return 2;
  return path.toLowerCase().includes(q) ? 3 : -1;
}

/** The local hits first (already on screen), then the server's, no path twice, best match first; ties keep their order (local before server). */
export function mergeHits(local: readonly SearchHit[], remote: readonly SearchHit[], query: string): SearchHit[] {
  const seen = new Set<string>();
  const all: Array<{ hit: SearchHit; rank: number; at: number }> = [];
  for (const hit of [...local, ...remote]) {
    const rank = matchRank(hit.path, query);
    if (rank < 0 || seen.has(hit.path)) continue;
    seen.add(hit.path);
    all.push({ hit, rank, at: all.length });
  }
  return all.sort((a, b) => a.rank - b.rank || a.at - b.at).map((a) => a.hit);
}

/** `path` cut around the first match of `query` (any case) so the match can be marked; no match leaves it whole. */
export function splitMatch(path: string, query: string): { before: string; match: string; after: string } {
  const q = query.trim();
  const i = q ? path.toLowerCase().indexOf(q.toLowerCase()) : -1;
  return i < 0 ? { before: path, match: "", after: "" } : { before: path.slice(0, i), match: path.slice(i, i + q.length), after: path.slice(i + q.length) };
}

/** The folders above a path, outermost first: `a/b/c.ts` gives `a`, `a/b`. */
export function parentsOf(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

export interface SearchState { hits: SearchHit[]; capped: boolean; busy: boolean; error: string | null }
const IDLE: SearchState = { hits: [], capped: false, busy: false, error: null };

/** Project-wide search for `query`: waits for typing to pause, then asks the server; an older answer never replaces a newer one. */
export function useProjectSearch(root: string, query: string): SearchState {
  const q = query.trim();
  const [state, setState] = useState<SearchState>(IDLE);
  useEffect(() => {
    if (!q) { setState(IDLE); return; }
    let alive = true;
    setState((s) => ({ ...s, busy: true, error: null }));
    const timer = setTimeout(() => {
      searchProject(root, q).then(
        (a) => alive && setState({ hits: a.results, capped: a.capped, busy: false, error: null }),
        (e: unknown) => alive && setState({ hits: [], capped: false, busy: false, error: whyFailed(e) }),
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => { alive = false; clearTimeout(timer); };
  }, [root, q]);
  return state;
}
