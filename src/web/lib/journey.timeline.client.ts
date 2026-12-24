// The timeline's two reads, its further pages, and the poll of page one while the shown stretch holds now.
import { useState } from "react";
import type { TimelineKind, TimelinePage, TimelineProject, TimelineRow } from "../../tasks/timeline.types.ts";
import type { Span } from "./journey.timeline.scale.ts";
import { getJsonWithToken } from "./workspace.files.ts";
import { failOf, useDockRead, type ReadFail } from "./workspace.dock.read.ts";

const PATH = "/api/tasks/timeline";
export const TIMELINE_POLL_MS = 30_000;

export const readTimeline = (project: string, kind: TimelineKind, { from, to }: Span, cursor?: string): Promise<TimelinePage> =>
  getJsonWithToken<TimelinePage>(PATH, { project, kind, from: String(from), to: String(to), ...(cursor ? { cursor } : {}) });

export const readTimelineProjects = async (kind: TimelineKind, { from, to }: Span): Promise<TimelineProject[]> =>
  (await getJsonWithToken<{ projects: TimelineProject[] }>(`${PATH}/projects`, { kind, from: String(from), to: String(to) })).projects;

export interface TimelineRead {
  /** Page one with the rows of the further pages under it; null until the first read lands. */
  page: TimelinePage | null;
  fail: ReadFail | null;
  moreFail: ReadFail | null;
  loading: boolean;
  reload: () => Promise<void>;
  more: () => Promise<void>;
}

/** For one project, kind and span: the caller remounts (by `key`) when any of them changes. `live`: the span holds now. */
export function useTimeline(project: string, kind: TimelineKind, span: Span, live: boolean): TimelineRead {
  const first = useDockRead(() => readTimeline(project, kind, span), { on: true, ms: live ? TIMELINE_POLL_MS : 0 });
  const [further, setFurther] = useState<{ rows: TimelineRow[]; next: string | null } | null>(null);
  const [moreFail, setMoreFail] = useState<ReadFail | null>(null);
  const [loading, setLoading] = useState(false);
  const next = further ? further.next : (first.data?.next ?? null);
  const more = async () => {
    if (!next || loading) return;
    setLoading(true);
    setMoreFail(null);
    try {
      const page = await readTimeline(project, kind, span, next);
      setFurther((f) => ({ rows: [...(f?.rows ?? []), ...page.rows], next: page.next }));
    } catch (e) {
      setMoreFail(failOf(e));
    } finally {
      setLoading(false);
    }
  };
  let page = first.data;
  if (page && further) {
    // A row that moved between pages shows once, as page one has it now.
    const fresh = new Set(page.rows.map((r) => r.id));
    page = { ...page, rows: [...page.rows, ...further.rows.filter((r) => !fresh.has(r.id))], next };
  }
  return { page, fail: first.fail, moreFail, loading, reload: first.reload, more };
}
