// The timeline of all projects: one summary line per project, which opens to that project's timeline.
import { useEffect, useId, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type { TimelineProject, TimelineRow, TimelineState } from "../../tasks/timeline.types.ts";
import type { ProjectPlace } from "../../tasks/requests.types.ts";
import { STATE_ICON } from "@/components/journey.timeline.row.tsx";
import { JourneyTimeline, Legend, RangeBar, TimelineFailed, type JourneyTimelineProps } from "@/components/journey.timeline.view.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { readTimelineProjects, TIMELINE_POLL_MS } from "@/lib/journey.timeline.client.ts";
import { includesNow, spanOf, type Span } from "@/lib/journey.timeline.scale.ts";
import { TIMELINE_WORDS } from "@/lib/journey.timeline.words.ts";
import { timeZone } from "@/lib/requests.store.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";

/** Projects that are open before the owner has opened or closed any. */
const OPEN_AT_START = 5;

export interface JourneyProjectsProps extends Pick<JourneyTimelineProps, "kind" | "range" | "onRange" | "hidePaths"> {
  renderDetails?: (row: TimelineRow, place: ProjectPlace) => ReactNode;
  /** Undefined for a row: no Ask on it. */
  onAskFor?: (row: TimelineRow, place: ProjectPlace) => (() => void) | undefined;
  onOpen?: (row: TimelineRow, place: ProjectPlace) => void;
  projectHref?: (place: ProjectPlace) => string | undefined;
}

interface Choices {
  /** The roots that started open; null until a read had a project with activity. */
  started: readonly string[] | null;
  onStarted: (roots: readonly string[]) => void;
  /** What the owner opened or closed himself. */
  chosen: ReadonlyMap<string, boolean>;
  onChoose: (root: string, open: boolean) => void;
}

export function JourneyProjects(props: JourneyProjectsProps) {
  const { kind, range, onRange } = props;
  const [started, setStarted] = useState<readonly string[] | null>(null);
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(new Map());
  const now = Date.now();
  const span = spanOf(range, now, timeZone());
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <RangeBar range={range} onRange={onRange} />
      <Projects key={`${kind}|${span.from}|${span.to}`} {...props} span={span} live={includesNow(span, now)}
        started={started} onStarted={setStarted} chosen={chosen} onChoose={(root, open) => setChosen((c) => new Map(c).set(root, open))} />
    </div>
  );
}

function Projects(props: JourneyProjectsProps & Choices & { span: Span; live: boolean }) {
  const { kind, span, live, started, onStarted, chosen, onChoose } = props;
  const t = TIMELINE_WORDS();
  const read = useDockRead(() => readTimelineProjects(kind, span), { on: true, ms: live ? TIMELINE_POLL_MS : 0 });
  const first = started ?? (read.data ?? []).filter((p) => p.asked + p.finished + p.open > 0).slice(0, OPEN_AT_START).map((p) => p.place.root);
  // Kept from the first answer on: a poll that reorders the projects must not close one under the owner's eyes.
  useEffect(() => {
    if (!started && first.length) onStarted(first);
  });
  const failed = read.fail && <TimelineFailed message={read.fail.message} retry={() => void read.reload()} />;
  if (!read.data) return failed || <p role="status" className="text-sm text-muted-foreground">{REQUEST_WORDS().loading}</p>;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {failed}
      {!read.data.length && <p className="text-sm text-muted-foreground">{t.empty}</p>}
      {read.data.map((project) => {
        const root = project.place.root;
        const open = chosen.get(root) ?? first.includes(root);
        return <Project key={root} {...props} project={project} open={open} onToggle={() => onChoose(root, !open)} />;
      })}
      {read.data.length > 0 && (
        <>
          <p className="text-xs text-muted-foreground">{t.notRecorded}</p>
          <Legend states={Object.keys(STATE_ICON) as TimelineState[]} />
        </>
      )}
    </div>
  );
}

function Project({ project, open, onToggle, kind, range, onRange, hidePaths, renderDetails, onAskFor, onOpen, projectHref }: JourneyProjectsProps & { project: TimelineProject; open: boolean; onToggle: () => void }) {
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
          <JourneyTimeline project={place.root} kind={kind} range={range} onRange={onRange} hidePaths={hidePaths} bar={false} notes={false}
            renderDetails={renderDetails && ((row) => renderDetails(row, place))}
            onAskFor={onAskFor && ((row) => onAskFor(row, place))}
            onOpen={onOpen && ((row) => onOpen(row, place))} />
        )}
      </div>
    </section>
  );
}
