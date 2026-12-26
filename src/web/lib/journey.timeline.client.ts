// The timeline's two reads, its further pages, the poll of page one while the shown stretch holds now, and what the chart
// remembers: how far back it reaches, which steps are open and whether its box is narrow.
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { matchesSearch } from "../../tasks/search.match.ts";
import { TIMELINE_DAYS_MAX, type TimelineFilter, type TimelineKind, type TimelinePage, type TimelineProject, type TimelineRow } from "../../tasks/timeline.types.ts";
import { WINDOW_DAYS, windowOf } from "./gantt.scale.ts";
import { dayStart, type JourneyRange, type Span } from "./journey.timeline.scale.ts";
import { FILTERS, matches, type RequestFilter } from "./requests.filter.ts";
import { getJsonWithToken } from "./workspace.files.ts";
import { failOf, useDockRead, type ReadFail } from "./workspace.dock.read.ts";

const PATH = "/api/tasks/timeline";
export const TIMELINE_POLL_MS = 30_000;

export const readTimeline = (project: string, kind: TimelineKind, { from, to }: Span, cursor?: string, state?: TimelineFilter, q?: string): Promise<TimelinePage> =>
  getJsonWithToken<TimelinePage>(PATH, { project, kind, from: String(from), to: String(to), ...(cursor ? { cursor } : {}), ...(state ? { state } : {}), ...(q ? { q } : {}) });

/** The rows of a searched page. The host has narrowed them; an older one ignores `q`, and they are cut down here by number or title. */
export const searchedRows = (page: TimelinePage, find: readonly string[]): TimelineRow[] =>
  (page.matched !== undefined ? page.rows : page.rows.filter((r) => matchesSearch(find, r.id, r.title)));

/** How many match over all pages; null while an older host's rows are not all read. */
export const matchCount = (page: TimelinePage, find: readonly string[]): number | null =>
  page.matched ?? (page.next ? null : searchedRows(page, find).length);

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

/**
 * For one project and kind: the caller remounts (by `key`) when either changes. A new start of the span reads again, and the
 * rows already read stay until the new ones land. `live`: the span holds now.
 */
export function useTimeline(project: string, kind: TimelineKind, span: Span, live: boolean, state?: TimelineFilter, q = ""): TimelineRead {
  const keyOf = (picked: TimelineFilter | undefined) => `${picked ?? ""}\n${q}`;
  const key = keyOf(state);
  // Page one per state and search: a late answer for one he has left never shows under the one he picked.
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
    const page = await readTimeline(project, kind, span, undefined, picked, q);
    const loaded = further.current.get(keyOf(picked))?.pages ?? 0;
    const under: Further = { rows: [], next: page.next, pages: 0 };
    while (under.pages < loaded && under.next) {
      const got = await readTimeline(project, kind, span, under.next, picked, q);
      under.rows.push(...got.rows);
      under.next = got.next;
      under.pages++;
    }
    return { key: keyOf(picked), page, under };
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
    return read;
  }), { on: true, ms: live ? TIMELINE_POLL_MS : 0, key: `${project}|${kind}|${q}`, stamp: `${key}|${span.from}`, name: "card:timeline" });
  // A new mount starts from the held pages; a read of this mount is newer and stays.
  for (const r of first.data ?? []) {
    if (pages.current.has(r.key)) continue;
    pages.current.set(r.key, r.page);
    if (r.under.pages) further.current.set(r.key, r.under);
  }
  // The pages live in refs, so `more` says when they grew.
  const [, setGrown] = useState(0);
  const [moreFail, setMoreFail] = useState<{ key: string; fail: ReadFail } | null>(null);
  const [loading, setLoading] = useState(false);
  const of = (k: string): TimelinePage | null => {
    const page = pages.current.get(k);
    return page ? joined(page, further.current.get(k)) : null;
  };
  // The same page and rows between draws until a read brings others, so nothing below draws again for nothing.
  const page = useMemo(() => of(key), [pages.current.get(key), further.current.get(key)]);
  const all = keyOf(undefined);
  const unfiltered = useMemo(() => of(all)?.rows ?? [], [pages.current.get(all), further.current.get(all)]);
  const more = async () => {
    if (!page?.next || loading) return;
    setLoading(true);
    setMoreFail(null);
    try {
      await inTurn(async () => {
        const cursor = of(key)?.next;
        if (!cursor) return;
        const got = await readTimeline(project, kind, span, cursor, state, q);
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
  return { page, latest: first.data?.[0]?.page ?? null,unfiltered, fail: first.fail, moreFail: moreFail?.key === key ? moreFail.fail : null, loading, reload: first.reload, more };
}

export const matchesRow = (r: TimelineRow, filter: RequestFilter): boolean =>
  r.state === "unknown" ? filter === "all" || (filter === "open" && r.closedAt === null) : matches({ state: r.state }, filter);

/** The number on each filter chip: the closed ones count every row, the parts of open work count the open rows read. */
export function countsOf(latest: TimelinePage, unfiltered: readonly TimelineRow[]): Record<RequestFilter, number> {
  const open = unfiltered.filter((r) => r.closedAt === null);
  // An older host sends no counts: then the loaded rows are all there is to count.
  const sums = latest.counts ?? { open: open.length, done: unfiltered.filter((r) => r.state === "done").length, cancelled: unfiltered.filter((r) => r.state === "cancelled").length };
  return {
    ...(Object.fromEntries(FILTERS.map((f) => [f, open.filter((r) => matchesRow(r, f)).length])) as Record<RequestFilter, number>),
    ...sums, all: sums.open + sums.done + sums.cancelled,
  };
}

/** The oldest moment known of: nothing lies before it, so the calendar need not reach further back. */
export const oldestOf = (latest: TimelinePage, rows: readonly TimelineRow[]): number =>
  rows.reduce((at, r) => Math.min(at, r.askedAt), latest.knownFrom ?? Infinity);

/**
 * The chart's calendar. It ends with the room after now and only ever grows to the left: by one window each time `older` is
 * called, never past `oldest` or the host's longest range. A linked moment before it is read too.
 */
export function useGanttView({ scale, at }: JourneyRange, now: number, tz: string): { view: Span; older: (oldest: number) => void } {
  const window = windowOf(scale, null, now, tz);
  const floor = dayStart(window.to, tz, 1 - TIMELINE_DAYS_MAX);
  const [held, setHeld] = useState({ unit: scale, from: window.from });
  let from = held.unit === scale ? held.from : window.from;
  if (at !== null && at < from) from = windowOf(scale, at, now, tz).from;
  from = Math.max(floor, from);
  if (held.unit !== scale || held.from !== from) setHeld({ unit: scale, from });
  const older = (oldest: number) => {
    if (oldest < from && from > floor) setHeld({ unit: scale, from: Math.max(floor, dayStart(from, tz, -WINDOW_DAYS[scale])) });
  };
  return { view: { from, to: window.to }, older };
}

/** A function that stays the same between draws and runs the newest `fn`, so memoised rows do not draw again. */
export function useStable<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void {
  const newest = useRef(fn);
  newest.current = fn;
  return useCallback((...args: A) => newest.current(...args), []);
}

/** Which requests show their steps: none until opened; "Open all" also covers rows that are read later. */
export function useOpenSteps() {
  const [state, setState] = useState<{ all: boolean; but: ReadonlyMap<number, boolean> }>({ all: false, but: new Map() });
  const toggle = useCallback((id: number, open: boolean) => setState((s) => ({ ...s, but: new Map(s.but).set(id, open) })), []);
  return { isOpen: (id: number) => state.but.get(id) ?? state.all, toggle, setAll: (all: boolean) => setState({ all, but: new Map() }) };
}

/** Below this width of its box the chart gives way to the list per day. */
const NARROW_PX = 640;

/** Whether the box is narrow; null until it was measured. */
export function useNarrow(): [RefObject<HTMLDivElement | null>, boolean | null] {
  const box = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    const el = box.current!;
    // Width 0 is a box that is not laid out (a hidden tab): keep what was shown.
    const measure = () => { const { width } = el.getBoundingClientRect(); setNarrow((was) => (width ? width < NARROW_PX : (was ?? false))); };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  return [box, narrow];
}
