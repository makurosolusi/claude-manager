import { useEffect, useRef, useState } from "react";
import type { StepRow } from "../../server/browser.steps.ts";
import { call, whyOf } from "./managers.client.ts";
import type { BrowserFeed, BrowserStepFrame } from "./use.browser.feed.ts";

// The steps of one agent session: the saved list once, then the pushed `bstep` rows merged in by their position `n`.

/** Pictures shown for one session: the newest this many (older steps keep their rows, not their stills). */
export const STILLS_MAX = 100;
/** Rows kept in memory per session; a longer session shows its newest. */
export const ROWS_MAX = 500;

/** What is known of a session's steps: the rows by position, and the position the next row will have. */
export interface StepsState { rows: StepRow[]; next: number }
export const NO_STEPS: StepsState = { rows: [], next: 0 };

/** The state after a `bstep`, and whether the page must load the list again (a reset, or a gap before the batch). Rows already held are not added twice. */
export function mergeSteps(state: StepsState, frame: Pick<BrowserStepFrame, "from" | "rows" | "reset">): { state: StepsState; reload: boolean } {
  if (frame.reset || frame.from > state.next) return { state, reload: true };
  const fresh = frame.rows.filter((r) => r.n >= state.next);
  if (fresh.length === 0) return { state, reload: false };
  return { state: { rows: [...state.rows, ...fresh].slice(-ROWS_MAX), next: fresh[fresh.length - 1]!.n + 1 }, reload: false };
}

/** A loaded list as state. */
export const stepsOf = (rows: readonly StepRow[]): StepsState => ({ rows: rows.slice(-ROWS_MAX), next: rows.length ? rows[rows.length - 1]!.n + 1 : 0 });

/** The rows that have a picture, newest STILLS_MAX of them, oldest first. */
export const stillsOf = (rows: readonly StepRow[]): StepRow[] => rows.filter((r) => r.thumb).slice(-STILLS_MAX);

const loadRows = async (id: string): Promise<StepRow[]> => (await call<{ rows: StepRow[] }>("GET", `/api/browser/history/${encodeURIComponent(id)}`)).rows;

export interface StepsView { rows: StepRow[]; loading: boolean; error: string | null }

/** The steps of session `id`: loaded once, kept current by `bstep` frames; a gap or a reset loads the list again. `load` is for tests. */
export function useBrowserSteps(feed: BrowserFeed | null, id: string | null, load: (id: string) => Promise<StepRow[]> = loadRows): StepsView {
  const [state, setState] = useState<StepsState>(NO_STEPS);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(state);
  current.current = state;
  useEffect(() => {
    setState(NO_STEPS);
    current.current = NO_STEPS;
    setError(null);
    if (!id) return;
    let live = true;
    let busy = false;
    const fetchList = () => {
      if (busy) return;
      busy = true;
      setLoading(true);
      load(id).then((rows) => { if (live) { current.current = stepsOf(rows); setState(current.current); setError(null); } })
        .catch((e: unknown) => { if (live) setError(`Could not load the steps: ${whyOf(e)}`); })
        .finally(() => { busy = false; if (live) setLoading(false); });
    };
    fetchList();
    const off = feed?.on("steps", (f) => {
      if (f.id !== id || busy) return; // a frame during a load: the list read after it has those rows, a later gap loads again
      const m = mergeSteps(current.current, f);
      if (m.reload) return fetchList();
      current.current = m.state;
      setState(m.state);
    });
    return () => { live = false; off?.(); };
  }, [feed, id, load]);
  return { rows: state.rows, loading, error };
}
