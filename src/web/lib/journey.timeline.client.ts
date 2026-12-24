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

type Further = { rows: TimelineRow[]; next: string | null };

/** A row that moved between pages shows once, as page one has it now. */
function joined(page: TimelinePage, further: Further | undefined): TimelinePage {
  if (!further) return page;
  const fresh = new Set(page.rows.map((r) => r.id));
  return { ...page, rows: [...page.rows, ...further.rows.filter((r) => !fresh.has(r.id))], next: further.next };
}

/** For one project, kind and span: the caller remounts (by `key`) when any of them changes. `live`: the span holds now. */
export function useTimeline(project: string, kind: TimelineKind, span: Span, live: boolean, state?: TimelineFilter): TimelineRead {
  const key = state ?? "";
  // Page one per state: a late answer for a state he has left never shows under the one he picked.
  const pages = useRef(new Map<string, TimelinePage>());
  const first = useDockRead(async () => {
    // A narrowed answer holds no open rows: a stretch first read with a state picked reads the whole page once as well.
    const [page, whole] = await Promise.all([
      readTimeline(project, kind, span, undefined, state),
      state && !pages.current.has("") ? readTimeline(project, kind, span) : null,
    ]);
    if (whole) pages.current.set("", whole);
    pages.current.set(key, page);
    return page;
  }, { on: true, ms: live ? TIMELINE_POLL_MS : 0, key });
  const [further, setFurther] = useState<ReadonlyMap<string, Further>>(new Map());
  const [moreFail, setMoreFail] = useState<{ key: string; fail: ReadFail } | null>(null);
  const [loading, setLoading] = useState(false);
  const of = (k: string): TimelinePage | null => {
    const page = pages.current.get(k);
    return page ? joined(page, further.get(k)) : null;
  };
  const page = of(key);
  const more = async () => {
    if (!page?.next || loading) return;
    setLoading(true);
    setMoreFail(null);
    try {
      const got = await readTimeline(project, kind, span, page.next, state);
      setFurther((f) => new Map(f).set(key, { rows: [...(f.get(key)?.rows ?? []), ...got.rows], next: got.next }));
    } catch (e) {
      setMoreFail({ key, fail: failOf(e) });
    } finally {
      setLoading(false);
    }
  };
  return { page, latest: first.data, unfiltered: of("")?.rows ?? [], fail: first.fail, moreFail: moreFail?.key === key ? moreFail.fail : null, loading, reload: first.reload, more };
}
