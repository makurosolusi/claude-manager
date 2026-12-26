import { useEffect, useRef, useState } from "react";
import { ChartGantt, List, type LucideIcon } from "lucide-react";
import { HostDownNotice } from "@/components/host.down.notice.tsx";
import { FIND_WORDS, SEARCH_DEBOUNCE_MS } from "@/components/search.results.tsx";
import { SearchField } from "@/components/search.field.tsx";
import { pageKey } from "@/lib/tasks.board.keys.ts";
import { isHostDownText } from "@/lib/host.down.ts";
import { JourneyProjects } from "@/components/journey.timeline.projects.tsx";
import { JourneyTimeline } from "@/components/journey.timeline.view.tsx";
import { RequestsTimelineWindow } from "@/components/requests.timeline.window.tsx";
import { REQUESTS_NAME, REQUESTS_REGION_ID } from "@/components/requests.toggle.tsx";
import { Button } from "@/components/ui/button.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { REQUESTS_POLL_MS, RequestsList, useReadOnWork } from "@/components/workspace.dock.requests.tsx";
import { cn } from "@/lib/cn.ts";
import { pickTask } from "@/lib/companion.focus.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { ALL_PROJECTS, readPageOne, searchKey, useRequestsState } from "@/lib/requests.store.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";
import { isRequestsTimeline, rangeOf, rangeParams } from "@/lib/tasks.route.ts";
import type { JourneyRange } from "@/lib/journey.timeline.scale.ts";
import type { ProjectPlace } from "../../tasks/requests.types.ts";
import type { TimelineBar, TimelineRow } from "../../tasks/timeline.types.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";
import { words } from "../../lang/lang.ts";
import type { RequestRow } from "../../tasks/requests.types.ts";

const SAY = words(
  { back: "Back to chat", layout: "Layout", list: "List", timeline: "Timeline" },
  { back: "Kembali ke chat", layout: "Tata letak", list: "List", timeline: "Timeline" },
);

/** The fields the Ask destination is chosen from; a timeline row plus its place has them too. */
export type AskRow = Pick<RequestRow, "managerId" | "chatOpen" | "place">;

interface Props {
  /** A project folder, or `ALL_PROJECTS`; undefined while it is not known yet. */
  project: string | undefined;
  readOnly: boolean;
  /** The chat Ask leads to for a row; undefined: that row has no Ask. */
  askHref: (row: AskRow) => string | undefined;
  /** Shown as "Back to chat". */
  backHref?: string;
  /** The page's params: List or Timeline, and the timeline's stretch. */
  params: URLSearchParams;
  /** This page with those view params. */
  viewHref: (extra: Record<string, string>) => string;
  /** Where a project's own timeline is, from the all-projects one; undefined: no link. */
  projectHref?: (place: ProjectPlace, range: JourneyRange) => string | undefined;
}

/** "My requests" on a full page: the heading with List or Timeline, a failed read with Retry, and the list or the timeline. */
export function RequestsScreen({ project, readOnly, askHref, backHref, params, viewHref, projectHref }: Props) {
  const key = project ?? "";
  const timeline = isRequestsTimeline(params);
  const range = rangeOf(params);
  const q = params.get("q") ?? "";
  // While he searches, everything below reads the search's own copy.
  const listKey = searchKey(key, q);
  const s = useRequestsState(listKey);
  const read = useDockRead(() => readPageOne(listKey), { on: !!project && !timeline, ms: REQUESTS_POLL_MS, key: listKey });
  useReadOnWork(!!project && !timeline, read.reload);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (pageKey(e.key, { tag: el?.tagName ?? "", editable: !!el?.isContentEditable, mod: e.ctrlKey || e.metaKey || e.altKey }) !== "search" || !search.current) return;
      e.preventDefault();
      search.current.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const hidePaths = usePrivacy();
  const t = REQUEST_WORDS();
  const askFor = (row: RequestRow) => {
    const href = askHref(row);
    // Pointed at after the move, so the message carries the page it is written on.
    return href === undefined ? undefined : () => { location.hash = href; pickTask(row.id!, row.title); };
  };
  const show = (on: boolean, next: JourneyRange = range, find = q) =>
    location.replace(viewHref({ ...(on ? { mode: "timeline", ...rangeParams(next) } : {}), ...(find ? { q: find } : {}) }));
  const setQ = (find: string) => show(timeline, range, find);
  // The timeline's row has already pointed at the request when this runs.
  const askOn = (row: TimelineRow, place?: ProjectPlace) => {
    const href = askHref({ managerId: row.managerId, chatOpen: !!row.chatOpen, place });
    return href === undefined ? undefined : () => { location.hash = href; };
  };
  // The timeline's window: `bar` follows each read of the request or step `id`; `ids` are the requests as shown when it was opened.
  const section = useRef<HTMLElement>(null);
  const [opened, setOpened] = useState<{ id: number; ids: readonly number[]; bar: TimelineBar } | null>(null);
  // Where each row's project is, said by the all-projects timeline as it draws the row's Ask.
  const places = useRef(new Map<number, ProjectPlace>());
  const onOpen = (bar: TimelineBar) => {
    const lists = [...(section.current?.querySelectorAll("[data-requests]") ?? [])];
    // A row stands under every day it changed on: it is walked once.
    const ids = [...new Set(lists.flatMap((list) => list.getAttribute("data-requests")!.split(",").filter(Boolean).map(Number)))];
    setOpened({ id: bar.id, ids, bar });
  };
  const onBar = (bar: TimelineBar) => setOpened((o) => (o?.id === bar.id ? { ...o, bar } : o));
  const askRow = (row: TimelineRow, place?: ProjectPlace) => {
    if (place) places.current.set(row.id, place);
    return askOn(row, place);
  };
  const shown = opened?.bar ?? null;
  const shared = { kind: "requests", range, onRange: (next: JourneyRange) => show(true, next), hidePaths, q, onOpen, openId: opened?.id, onBar } as const;
  // The shape of the Tasks page's layout switch.
  const tab = (on: boolean, label: string, Icon: LucideIcon) => (
    <button type="button" aria-pressed={timeline === on} onClick={() => show(on)} className={cn("inline-flex h-9 cursor-pointer items-center gap-1.5 px-3 text-sm whitespace-nowrap max-sm:min-h-11", timeline === on ? cn(SELECTED_FILL, "font-medium") : "text-muted-foreground hover:bg-accent", FOCUS)}><Icon aria-hidden className="size-4 max-sm:hidden" />{label}</button>
  );
  return (
    <section ref={section} id={REQUESTS_REGION_ID} aria-label={REQUESTS_NAME().requests} className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      <div className={cn("mx-auto flex w-full min-w-0 shrink-0 flex-wrap items-center gap-2", !timeline && "max-w-5xl")}>
        <h2 className="text-lg font-medium">{REQUESTS_NAME().requests}</h2>
        <SearchField ref={search} shortcut label={FIND_WORDS().requests} value={q} onChange={setQ} debounce={SEARCH_DEBOUNCE_MS} className="min-w-40 flex-1" />
        <div role="group" aria-label={SAY().layout} className="inline-flex overflow-hidden rounded-md bg-foreground/[0.04]">{tab(false, SAY().list, List)}{tab(true, SAY().timeline, ChartGantt)}</div>
        {backHref && <a href={backHref} onClick={(e) => { e.preventDefault(); location.replace(backHref); }} className={cn("inline-flex min-h-9 items-center rounded-md px-2 text-sm text-muted-foreground hover:text-foreground max-sm:min-h-11", FOCUS)}>{SAY().back}</a>}
      </div>
      {timeline && project && (
        <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col">
          {project === ALL_PROJECTS
            ? <JourneyProjects {...shared} onAskFor={askRow} projectHref={projectHref && ((place) => projectHref(place, range))} />
            : <JourneyTimeline {...shared} project={project} onAskFor={(row) => askOn(row)} />}
        </div>
      )}
      {timeline && (
        <RequestsTimelineWindow bar={shown} ids={opened?.ids ?? []} hidePaths={hidePaths} onClose={() => setOpened(null)}
          onStep={(id) => setOpened((o) => o && { ...o, id })}
          onAsk={shown && "steps" in shown ? askOn(shown as TimelineRow, places.current.get(shown.id)) : undefined} />
      )}
      {!timeline && s.failed && isHostDownText(read.fail?.message) && (
        <div className="mx-auto w-full max-w-5xl"><HostDownNotice canStart={!readOnly} onStarted={() => void read.reload()} /></div>
      )}
      {!timeline && s.failed && !isHostDownText(read.fail?.message) && (
        <div role="alert" className="mx-auto flex w-full max-w-5xl min-w-0 flex-wrap items-center gap-2 text-xs text-tone-danger-fg">
          <span className="min-w-0 break-words">{t.failed} {read.fail?.message}</span>
          <Button type="button" size="xs" variant="outline" className="max-sm:h-11" onClick={() => void read.reload()}>{t.retry}</Button>
        </div>
      )}
      {!timeline && (s.days.length > 0 || !s.failed) && <RequestsList project={listKey} hidePaths={hidePaths} readOnly={readOnly} askFor={askFor} onClear={() => { setQ(""); search.current?.focus(); }} />}
    </section>
  );
}
