import { mergeHits, useProjectSearch, type SearchHit } from "./workspace.files.search.ts";
import { mentionToken } from "./workspace.mention.ts";

// Files in the `@` menu: the open project's, from the search the Files panel uses, so what that hides is not offered here either.

/** Most files the menu lists; a longer name narrows it. */
export const FILES_MAX = 8;

/** One file to mention; `insert` is the text "Mention a project file" puts in. */
export interface FileChoice { path: string; insert: string }
/** `offered`: there is a project whose files can be mentioned. */
export interface FileRows { items: FileChoice[]; offered: boolean; busy: boolean; failed: boolean }
export const NO_FILES: FileRows = { items: [], offered: false, busy: false, failed: false };

/** The files that fit `query`, best first; a path that cannot be mentioned is left out. */
export const fileChoices = (hits: readonly SearchHit[], query: string): FileChoice[] => mergeHits([], hits, query)
  .flatMap((h) => { const insert = h.kind === "file" ? mentionToken(h.path) : null; return insert ? [{ path: h.path, insert }] : []; })
  .slice(0, FILES_MAX);

/** The files for what is typed after `@` (null: the menu is closed) in project `root`. */
export function useFileRows(root: string | undefined, query: string | null): FileRows {
  const search = useProjectSearch(root ?? "", root && query ? query : "");
  if (!root || query === null) return NO_FILES;
  return { items: fileChoices(search.hits, query), offered: true, busy: search.busy, failed: search.error !== null };
}
