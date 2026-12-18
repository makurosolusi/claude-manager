// The list of notes for a scope, search text and tag; read again after a change (`version`) and after a short pause in typing.
import { useEffect, useState } from "react";
import type { NoteMeta } from "../../notes/notes.types.ts";
import { listNotes } from "./notes.client.ts";
import { projectOf, type Scope } from "./notes.view.ts";
import { whyFailed } from "./workspace.files.ts";

/** Pause after the last key before the search is sent. */
export const SEARCH_DELAY_MS = 250;
/** Notes asked for at once (the API's own page cap is 200). */
export const LIST_LIMIT = 100;

export interface NotesListState { items: NoteMeta[]; total: number; loading: boolean; error: string | null }

/** Notes (or the trash, with `trashed`) of `scope`; `version` changes whenever the page changed something the list shows. */
export function useNotesList(scope: Scope, query: string, tag: string | null, trashed: boolean, version: number): NotesListState {
  const [state, setState] = useState<NotesListState>({ items: [], total: 0, loading: true, error: null });
  const project = projectOf(scope);
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      listNotes({ project, q: query.trim() || undefined, tag: tag ?? undefined, trashed, limit: LIST_LIMIT }).then(
        (p) => alive && setState({ items: p.items, total: p.total, loading: false, error: null }),
        (e: unknown) => alive && setState((s) => ({ ...s, loading: false, error: whyFailed(e) })),
      );
    }, query ? SEARCH_DELAY_MS : 0);
    return () => { alive = false; clearTimeout(t); };
  }, [project, query, tag, trashed, version]);
  return state;
}
