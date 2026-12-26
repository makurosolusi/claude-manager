// The timeline of all projects: one Gantt in which each project is a group of lines. On a narrow box, one section per project.
import { useEffect, useId, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { TimelineBar, TimelineKind, TimelineProject, TimelineRow, TimelineState } from "../../tasks/timeline.types.ts";
import type { ProjectPlace } from "../../tasks/requests.types.ts";
import { searchWords } from "../../tasks/search.match.ts";
import { MatchLine } from "@/components/search.results.tsx";
import { GanttFrame } from "@/components/gantt.frame.tsx";
import { STATE_ICON } from "@/components/gantt.history.tsx";
import { GanttGroupRow } from "@/components/gantt.row.tsx";
import { chartNow, GanttLines, JourneyTimeline, Legend, MoreRows, paneOf, RangeBar, TimelineFailed, useOpenBar, type GanttLinesProps, type JourneyTimelineProps } from "@/components/journey.timeline.view.tsx";
import { FilterChips } from "@/components/filter.chips.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { countsOf, matchCount, matchesRow, oldestOf, readTimelineProjects, searchedRows, TIMELINE_POLL_MS, useGanttView, useNarrow, useOpenSteps, useStable, useTimeline } from "@/lib/journey.timeline.client.ts";
import { includesNow, spanOf, type Span } from "@/lib/journey.timeline.scale.ts";
import { shortDay, TIMELINE_WORDS } from "@/lib/journey.timeline.words.ts";
import { FILTERS, type RequestFilter } from "@/lib/requests.filter.ts";
import { timeZone } from "@/lib/requests.store.ts";
import { REQUEST_WORDS, requestChips } from "@/lib/requests.words.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";

/** Projects that are open before the owner has opened or closed any. */
const OPEN_AT_START = 5;

export interface JourneyProjectsProps extends Pick<JourneyTimelineProps, "kind" | "range" | "onRange" | "hidePaths" | "openId" | "onBar" | "q"> {
  renderDetails?: (row: TimelineRow, place: ProjectPlace) => ReactNode;
  /** Undefined for a row: no Ask on it. */
  onAskFor?: (row: TimelineRow, place: ProjectPlace) => (() => void) | undefined;
  onOpen?: (bar: TimelineBar, place: ProjectPlace) => void;
  projectHref?: (place: ProjectPlace) => string | undefined;
}

/** The project list and which of them are open. It lives above both layouts, so a resize keeps the owner's choices. */
function useProjects(kind: TimelineKind, span: Span, live: boolean, on: boolean, searching: boolean) {
  const read = useDockRead(() => readTimelineProjects(kind, span), { on, ms: live ? TIMELINE_POLL_MS : 0, key: kind, stamp: String(span.from), name: "card:timeline.projects" });
  const [started, setStarted] = useState<readonly string[] | null>(null);
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(new Map());
  // A search reads every project, so a match is never behind a closed one; what he closes meanwhile is kept apart.
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => setShut(new Set()), [searching]);
  const first = started ?? (read.data ?? []).filter((p) => p.asked + p.finished + p.open > 0).slice(0, OPEN_AT_START).map((p) => p.place.root);
  // Kept from the first answer on: a poll that reorders the projects must not close one under the owner's eyes.
  useEffect(() => {
    if (!started && first.length) setStarted(first);
  });
  return {
    read,
    isOpen: (root: string) => (searching ? !shut.has(root) : chosen.get(root) ?? first.includes(root)),
    toggle: (root: string, open: boolean) => (searching
      ? setShut((s) => new Set(open ? [...s].filter((r) => r !== root) : [...s, root]))
      : setChosen((c) => new Map(c).set(root, open))),
    setAll: (open: boolean) => (searching
      ? setShut(new Set(open ? [] : (read.data ?? []).map((p) => p.place.root)))
      : setChosen(new Map((read.data ?? []).map((p) => [p.place.root, open])))),
  };
}

type Projects = ReturnType<typeof useProjects>;

export function JourneyProjects(props: JourneyProjectsProps) {
  const { kind, range, onRange } = props;
  const [box, narrow] = useNarrow();
  const now = chartNow();
  const tz = timeZone();
  const gantt = useGanttView(range, now, tz);
  const span = narrow ? spanOf(range, now, tz) : gantt.view;
  const projects = useProjects(kind, span, !narrow || includesNow(span, now), narrow !== null, searchWords(props.q).length > 0);
  const { read } = projects;
  const failed = read.fail && <TimelineFailed message={read.fail.message} retry={() => void read.reload()} />;
  return (
    <div ref={box} className={cn("flex min-w-0 flex-col gap-2", narrow === false && "min-h-0 flex-1")}>
      {narrow && <RangeBar range={range} onRange={onRange} />}
      {failed}
      {!read.data ? !failed && <p role="status" className="text-sm text-muted-foreground">{REQUEST_WORDS().loading}</p>
        : narrow ? <Sections {...props} list={read.data} projects={projects} />
        : <Chart {...props} list={read.data} projects={projects} view={span} now={now} older={gantt.older} />}
      {!!read.data?.length && (
        <>
          <p className="text-xs text-muted-foreground">{TIMELINE_WORDS().notRecorded}</p>
          <Legend states={Object.keys(STATE_ICON) as TimelineState[]} />
        </>
      )}
    </div>
  );
}

type ListProps = JourneyProjectsProps & { list: readonly TimelineProject[]; projects: Projects };

/** What an open project tells the chart around it. */
interface Report { rows: readonly TimelineRow[]; counts: Record<RequestFilter, number>; oldest: number; /** A search: how many match, null while not known. */ found: number | null }

/** The matches of all projects; nothing while one is closed or not read. */
function FoundLine({ q, list, found }: { q: string; list: readonly TimelineProject[]; found: (root: string) => number | null | undefined }) {
  const each = list.map((p) => found(p.place.root));
  return each.every((n) => typeof n === "number") ? <MatchLine q={q} n={each.reduce<number>((sum, n) => sum + n!, 0)} /> : null;
}

function Chart({ list, projects, view, now, older, ...props }: ListProps & { view: Span; now: number; older: (oldest: number) => void }) {
  const { kind, range, onRange, hidePaths, renderDetails, onAskFor, onOpen, openId, onBar, projectHref, q } = props;
  const t = TIMELINE_WORDS();
  const searching = searchWords(q).length > 0;
  const [chosen, setFilter] = useState<RequestFilter>("all");
  const filter = searching ? "all" : chosen;
  const [reports, setReports] = useState<ReadonlyMap<string, Report>>(new Map());
  const report = useStable((root: string, next: Report | null) => setReports((all) => {
    const copy = new Map(all);
    if (next) copy.set(root, next);
    else copy.delete(root);
    return copy;
  }));
  const steps = useOpenSteps();
  const [selected, setSelected] = useState<number | null>(null);
  const placeOf = (id: number) => list.find((p) => reports.get(p.place.root)?.rows.some((r) => r.id === id || r.steps.some((s) => s.id === id)))?.place;
  const open = useStable((bar: TimelineBar) => (onOpen ? onOpen(bar, placeOf(bar.id)!) : setSelected((id) => (id === bar.id ? null : bar.id))));
  const all = [...reports.values()];
  const counts = Object.fromEntries(FILTERS.map((f) => [f, all.reduce((n, r) => n + r.counts[f], 0)])) as Record<RequestFilter, number>;
  const rows = all.flatMap((r) => r.rows);
  // With no project open nothing says where history begins: then the calendar grows as far as he scrolls.
  const oldest = () => (list.some((p) => projects.isOpen(p.place.root)) ? all.reduce((n, r) => Math.min(n, r.oldest), Infinity) : 0);
  const place = selected === null ? undefined : placeOf(selected);
  const details = place && renderDetails && ((row: TimelineRow) => renderDetails(row, place));
  return (
    <>
      {searching && <FoundLine q={q!} list={list} found={(root) => (projects.isOpen(root) ? reports.get(root)?.found : null)} />}
      {!searching && (counts.all > 0 || filter !== "all") && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <FilterChips label={REQUEST_WORDS().filterLabel} value={filter} allValue="all" onChange={setFilter} options={requestChips(counts)} />
          <span className="text-xs text-muted-foreground">{t.countsOpened}</span>
        </div>
      )}
      <GanttFrame className="min-h-96 flex-1" label={t.list} unit={range.scale} onUnit={(scale) => onRange({ scale, at: range.at })}
        view={view} at={range.at} onAt={(at) => onRange({ scale: range.scale, at })} onNearStart={() => older(oldest())}
        now={now} hidePaths={hidePaths}
        onOpenAll={() => { projects.setAll(true); steps.setAll(true); }} onCloseAll={() => { projects.setAll(false); steps.setAll(false); }}
        footer={!list.length && <p className="text-sm text-muted-foreground">{t.empty}</p>}
        pane={onOpen ? undefined : paneOf(rows, selected, details, () => setSelected(null))}>
        {list.map((project) => {
          const { root } = project.place;
          const shown = projects.isOpen(root);
          const href = projectHref?.(project.place);
          return (
            <div key={root}>
              <GanttGroupRow name={project.place.name} hidePaths={hidePaths} open={shown} onOpen={(next) => projects.toggle(root, next)}
                info={<>
                  <span className="truncate tabular-nums">{t.counts(kind === "tasks" ? t.created : t.asked, project.asked, project.finished, project.open)}</span>
                  {href && <a href={href} aria-label={t.openProjectNamed(project.place.name)} className={cn("shrink-0 rounded px-1 underline", FOCUS)}>{t.openProject}</a>}
                </>} />
              {shown && (
                <GroupLines root={root} kind={kind} view={view} filter={filter} onReport={report} isOpen={steps.isOpen} selected={selected} now={now} from={view.from} unit={range.scale} hidePaths={hidePaths}
                  onOpen={onOpen || renderDetails ? open : undefined} onToggle={steps.toggle} openId={openId} onBar={onBar} q={q}
                  onAskFor={onAskFor && ((row) => onAskFor(row, project.place))} />
              )}
            </div>
          );
        })}
      </GanttFrame>
    </>
  );
}

type GroupProps = Omit<GanttLinesProps, "rows"> & Pick<JourneyTimelineProps, "openId" | "onBar" | "q"> & {
  root: string;
  kind: TimelineKind;
  view: Span;
  filter: RequestFilter;
  onReport: (root: string, report: Report | null) => void;
};

/** A line of words or a button under a group, kept beside the table. */
const Under = ({ children }: { children: ReactNode }) => <div className="sticky left-0 flex w-(--gantt-w) flex-col border-b p-1">{children}</div>;

function GroupLines({ root, kind, view, filter, onReport, openId, onBar, q, ...lines }: GroupProps) {
  const t = TIMELINE_WORDS();
  const find = searchWords(q);
  const words = REQUEST_WORDS();
  const picked = filter === "done" || filter === "cancelled" ? filter : undefined;
  const read = useTimeline(root, kind, view, true, picked, find.length ? q : "");
  const { page, latest, unfiltered } = read;
  const rows = page ? searchedRows(page, find).filter((r) => matchesRow(r, filter)) : [];
  useEffect(() => {
    if (latest) onReport(root, { rows, counts: countsOf(latest, unfiltered), oldest: oldestOf(latest, [...unfiltered, ...rows]), found: page ? matchCount(page, find) : null });
  }, [page, latest, unfiltered, filter, q]);
  useEffect(() => () => onReport(root, null), []);
  useOpenBar([...(page?.rows ?? []), ...unfiltered], { openId, onBar });
  const nothingMore = !!latest && filter !== "all" && !picked && unfiltered.filter((r) => r.closedAt === null).length >= countsOf(latest, unfiltered).open;
  return (
    <>
      {read.fail && <Under><TimelineFailed message={read.fail.message} retry={() => void read.reload()} /></Under>}
      {!page && !read.fail && <Under><p role="status" className="text-xs text-muted-foreground">{words.loading}</p></Under>}
      <GanttLines rows={rows} {...lines} />
      {page && !rows.length && <Under><p className="text-xs text-muted-foreground">{filter !== "all" || countsOf(latest!, unfiltered).all > 0 ? words.noMatch : t.empty}</p></Under>}
      {read.moreFail && <Under><TimelineFailed message={read.moreFail.message} /></Under>}
      {page?.next && !nothingMore && <Under><MoreRows loading={read.loading} failed={!!read.moreFail} onMore={() => void read.more()} /></Under>}
      {latest != null && latest.knownFrom !== null && <Under><p className="text-xs text-muted-foreground">{t.since(shortDay(latest.knownFrom))}</p></Under>}
    </>
  );
}

function Sections({ list, projects, ...props }: ListProps) {
  const [found, setFound] = useState<ReadonlyMap<string, number | null>>(new Map());
  const report = useStable((root: string, n: number | null) => setFound((all) => new Map(all).set(root, n)));
  if (!list.length) return <p className="text-sm text-muted-foreground">{TIMELINE_WORDS().empty}</p>;
  return (
    <>
      {searchWords(props.q).length > 0 && <FoundLine q={props.q!} list={list} found={(root) => (projects.isOpen(root) ? found.get(root) : null)} />}
      {list.map((project) => {
        const root = project.place.root;
        const open = projects.isOpen(root);
        return <Section key={root} {...props} project={project} open={open} onToggle={() => projects.toggle(root, !open)} onFound={(n) => report(root, n)} />;
      })}
    </>
  );
}

function Section({ project, open, onToggle, kind, range, onRange, hidePaths, renderDetails, onAskFor, onOpen, openId, onBar, projectHref, q, onFound }: JourneyProjectsProps & { project: TimelineProject; open: boolean; onToggle: () => void; onFound: (n: number | null) => void }) {
  const t = TIMELINE_WORDS();
  const id = useId();
  const { place, asked, finished, open: stillOpen } = project;
  const href = projectHref?.(place);
  return (
    <section className="flex min-w-0 flex-col gap-1 border-t pt-1 first:border-t-0">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2">
        <button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle}
          className={cn("flex min-w-0 flex-1 basis-56 cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-left hover:bg-surface-hover max-sm:min-h-11", FOCUS)}>
          <ChevronRight aria-hidden className={cn("size-4 shrink-0 text-muted-foreground motion-safe:transition-transform", open && "rotate-90")} />
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className="text-sm font-semibold break-words">{place.name}</span>
            <span className="text-xs text-muted-foreground tabular-nums">{t.counts(kind === "tasks" ? t.created : t.asked, asked, finished, stillOpen)}</span>
          </span>
        </button>
        {href && <a href={href} aria-label={t.openProjectNamed(place.name)} className={cn("inline-flex shrink-0 items-center rounded px-1 text-xs underline max-sm:min-h-11", FOCUS)}>{t.openProject}</a>}
      </div>
      <div id={id} hidden={!open} className="min-w-0">
        {open && (
          <JourneyTimeline project={place.root} kind={kind} range={range} onRange={onRange} hidePaths={hidePaths} bar={false} notes={false} q={q} onFound={onFound}
            renderDetails={renderDetails && ((row) => renderDetails(row, place))}
            onAskFor={onAskFor && ((row) => onAskFor(row, place))}
            onOpen={onOpen && ((bar) => onOpen(bar, place))} openId={openId} onBar={onBar} />
        )}
      </div>
    </section>
  );
}
