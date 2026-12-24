// The timeline's two reads, its further pages, and the poll of page one while the shown stretch holds now.
import { useRef, useState } from "react";
import type { TimelineFilter, TimelineKind, TimelinePage, TimelineProject, TimelineRow } from "../../tasks/timeline.types.ts";
import type { Span } from "./journey.timeline.scale.ts";
import { getJsonWithToken } from "./workspace.files.ts";
import { failOf, useDockRead, type ReadFail } from "./workspace.dock.read.ts";

const PATH = "/api/tasks/timeline";
export const TIMELINE_POLL_MS = 30_000;

export const readTimeline = (project: string, kind: TimelineKind, { from, to }: Span, cursor?: string, state?: TimelineFilter): Promise<TimelinePage> =>
  getJsonWithToken<TimelinePage>(PATH, { project, kind, from: String(from), to: String(to), ...(cursor ? { cursor } : {}), ...(state ? { state } : {}) });

export const readTimelineProjects = async (kind: TimelineKind, { from, to }: Span): Promise<TimelineProject[]> =>
  (await getJsonWithToken<{ projects: TimelineProject[] }>(`${PATH}/projects`, { kind, from: String(from), to: String(to) })).projects;

export interface TimelineRead {
  /** Page one of the picked state with its further pages under it; null until its first read lands. */
  page: TimelinePage | null;
  /** The newest answer of any state: what does not depend on the state is read from it. */
  latest: TimelinePage | null;
  /** Every row read without a state, further pages included. */
  unfiltered: TimelineRow[];
  fail: ReadFail | null;
  moreFail: ReadFail | null;
  loading: boolean;
  reload: () => Promise<void>;
  more: () => Promise<void>;
}

/** The pages read after page one, and how many they are. */
type Further = { rows: TimelineRow[]; next: string | null; pages: number };

/** A row that moved between pages shows once, as the earlier page has it. */
function joined(page: TimelinePage, further: Further | undefined): TimelinePage {
  if (!further) return page;
  const seen = new Set<number>();
  const rows = [...page.rows, ...further.rows].filter((r) => !seen.has(r.id) && !!seen.add(r.id));
  return { ...page, rows, next: further.next };
}

/** For one project, kind and span: the caller remounts (by `key`) when any of them changes. `live`: the span holds now. */
export function useTimeline(project: string, kind: TimelineKind, span: Span, live: boolean, state?: TimelineFilter): TimelineRead {
  const key = state ?? "";
  // Page one per state: a late answer for a state he has left never shows under the one he picked.
  const pages = useRef(new Map<string, TimelinePage>());
  const further = useRef(new Map<string, Further>());
  // A poll and `more` take turns: each starts from the pages the other left.
  const turns = useRef<Promise<unknown>>(Promise.resolve());
  const inTurn = <T,>(run: () => Promise<T>): Promise<T> => {
    const mine = turns.current.then(run, run);
    turns.current = mine;
    return mine;
  };
  /** Page one of a state, and as many further pages as were loaded for it, from its new cursor on. */
  const readState = async (picked: TimelineFilter | undefined) => {
    const page = await readTimeline(project, kind, span, undefined, picked);
    const loaded = further.current.get(picked ?? "")?.pages ?? 0;
    const under: Further = { rows: [], next: page.next, pages: 0 };
    while (under.pages < loaded && under.next) {
      const got = await readTimeline(project, kind, span, under.next, picked);
      under.rows.push(...got.rows);
      under.next = got.next;
      under.pages++;
    }
    return { key: picked ?? "", page, under };
  };
  const first = useDockRead(() => inTurn(async () => {
    // A narrowed answer holds no open rows: with a state picked the rows without one are read as well.
    const read = await Promise.all([readState(state), ...(state ? [readState(undefined)] : [])]);
    // Swapped only once all of it is read, so a row never drops out in between.
    for (const r of read) {
      pages.current.set(r.key, r.page);
      if (r.under.pages) further.current.set(r.key, r.under);
      else further.current.delete(r.key);
    }
    return read[0]!.page;
  }), { on: true, ms: live ? TIMELINE_POLL_MS : 0, key });
  // The pages live in refs, so `more` says when they grew.
  const [, setGrown] = useState(0);
  const [moreFail, setMoreFail] = useState<{ key: string; fail: ReadFail } | null>(null);
  const [loading, setLoading] = useState(false);
  const of = (k: string): TimelinePage | null => {
    const page = pages.current.get(k);
    return page ? joined(page, further.current.get(k)) : null;
  };
  const page = of(key);
  const more = async () => {
    if (!page?.next || loading) return;
    setLoading(true);
    setMoreFail(null);
    try {
      await inTurn(async () => {
        const cursor = of(key)?.next;
        if (!cursor) return;
        const got = await readTimeline(project, kind, span, cursor, state);
        const under = further.current.get(key);
        further.current.set(key, { rows: [...(under?.rows ?? []), ...got.rows], next: got.next, pages: (under?.pages ?? 0) + 1 });
        setGrown((n) => n + 1);
      });
    } catch (e) {
      setMoreFail({ key, fail: failOf(e) });
    } finally {
      setLoading(false);
    }
  };
  return { page, latest: first.data, unfiltered: of("")?.rows ?? [], fail: first.fail, moreFail: moreFail?.key === key ? moreFail.fail : null, loading, reload: first.reload, more };
}
