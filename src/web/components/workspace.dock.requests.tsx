import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { nextNotice, type Notice } from "@/components/requests.actions.tsx";
import { Day, Fold, MatchDay } from "@/components/requests.day.tsx";
import { smartEntries, SmartList } from "@/components/requests.smart.list.tsx";
import { MatchLine, NothingMatches, type CardSearch } from "@/components/search.results.tsx";
import { SmartHead } from "@/components/smart.sections.tsx";
import { Toast } from "@/components/toaster.tsx";
import { ACTION_TOAST_MS } from "@/components/workspace.toast.tsx";
import { keysOf, Row, SENTENCE, type Opened, type RowContext } from "@/components/requests.row.tsx";
import { Progress, progressOf, progressText } from "@/components/workspace.dock.progress.tsx";
import { rowName } from "@/lib/workspace.journey.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { cardCount, NothingNow, StaleNote, type CardView } from "@/components/workspace.dock.cards.tsx";
import { cardEntries, RequestsPaged } from "@/components/workspace.dock.requests.paged.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { useNow } from "@/lib/now.ts";
import { onWork } from "@/lib/needs.store.ts";
import { byDay, chooseFilter, fillFilter, filterCounts, hasOlder, knownRows, restoreFilter, shownRows, type SmartPick } from "@/lib/requests.filter.ts";
import { ALL_PROJECTS, loadOlder, openFromEarlier, patchRequests, queryOf, readPageOne, requestsState, searchKey, setRequestsMode, takePage, useRequestsMode, useRequestsState, type RequestsState } from "@/lib/requests.store.ts";
import { FOCUS } from "@/components/workspace.header.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { useTasksLink } from "@/lib/tasks.link.ts";
import { TASKS_ROUTE } from "@/lib/tasks.route.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { CircleHelp, History, SearchX, TriangleAlert } from "lucide-react";
import { ActBefore, Mark } from "@/components/workspace.dock.marks.tsx";
import { seeStepList } from "@/lib/requests.act.ts";
import { useHeld } from "@/lib/held.use.ts";
import { heldName, useDockRead } from "@/lib/workspace.dock.read.ts";
import type { Journey } from "../../board/journey.types.ts";
import { words } from "../../lang/lang.ts";

// The details window opens on a click: downloaded right after first paint (lazy.page.tsx).
const RequestWindow = lazyPage("RequestWindow", () => import("@/components/requests.window.tsx").then((m) => m.RequestWindow), { quiet: true });
export const REQUESTS_POLL_MS = 30_000;
const SAY = words({ unchecked: "Not checked yet" }, { unchecked: "Belum dicek" });

/** `ROW_RULE` of the Tasks card (smart.row.tsx) on every row of every list in here: Smart, by date, a page, a filter. */
const ROWS_RULE = "[&_li[data-row]]:relative [&_li[data-row]:not(:first-child)]:before:absolute [&_li[data-row]:not(:first-child)]:before:top-0 [&_li[data-row]:not(:first-child)]:before:right-1 [&_li[data-row]:not(:first-child)]:before:left-10 [&_li[data-row]:not(:first-child)]:before:h-px [&_li[data-row]:not(:first-child)]:before:bg-border";

/** The host says "work changed" when he sends a message, from any channel, and when one is filed or merged: read again then. */
export function useReadOnWork(on: boolean, reload: () => Promise<void>): void {
  useEffect(() => (on ? onWork(() => void reload()) : undefined), [on, reload]);
}

/** Reads page one of `project`; a held one fills the store before the first paint, so the rows are there after a reload too. */
export function useRequestsRead(project: string, on: boolean, stamp?: string) {
  const read = useDockRead(() => readPageOne(project), { on, ms: REQUESTS_POLL_MS, key: project, stamp, name: "card:requests" });
  useLayoutEffect(() => { if (!requestsState(project).loaded) restoreFilter(project); }, [project]);
  useLayoutEffect(() => { if (read.data && !requestsState(project).loaded) takePage(project, read.data); }, [project, read.data]);
  useReadOnWork(on, read.reload);
  // Here, not only in the lazy details window: an act on a step must reach this list before that chunk has arrived, or if it never does.
  if (project) seeStepList(project);
  return read;
}

export interface RequestsViewProps {
  /** The project folder whose requests these are. */
  project: string | undefined;
  hidePaths: boolean | undefined;
  readOnly: boolean;
  /** Opens the message box after a request was pointed at. */
  onAsk?: () => void;
  /** Where Ask leads differs per row; replaces `onAsk`. */
  askFor?: RowContext["askFor"];
  /** The board's requests, for the time still left on a row. */
  journeys?: readonly Journey[];
  /** What "Needs you" on the same screen lists; see RowContext. */
  listed?: RowContext["listed"];
}

/** The list with the box of the header's search above it, for the card and the expanded view. A search has its own copy (searchKey). */
export function RequestsView({ search, ...props }: RequestsViewProps & { scroll?: boolean; search?: CardSearch }) {
  const key = searchKey(props.project ?? "", search?.q ?? "");
  const searching = !!props.project && !!queryOf(key);
  useRequestsRead(key, searching);
  return (
    <div className="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-2">
      {search?.field}
      <RequestsList {...props} project={key} onClear={search?.clear} />
    </div>
  );
}

/** The open work that is no request, with the way to it; nothing when there is none. */
function Beside({ project, beside }: { project: string; beside: NonNullable<RequestsState["beside"]> }) {
  const t = REQUEST_WORDS();
  const link = useTasksLink();
  const parts = [beside.tasks > 0 && t.otherTasks(beside.tasks), beside.material > 0 && t.material(beside.material)].filter(Boolean);
  if (parts.length === 0) return null;
  const href = project === ALL_PROJECTS ? hashHref(TASKS_ROUTE) : link();
  return (
    <p data-beside="" className="min-w-0 text-xs break-words text-muted-foreground">
      {t.alsoOpen} <a href={href} className={cn("rounded-sm text-primary hover:underline", FOCUS)}>Tasks</a>: {parts.join(", ")}
    </p>
  );
}

/**
 * Everything read so far: what is still open from earlier days, the days and "Show older". `scroll` is the card: the same in pages.
 * `project` is a store key, so it may be a search's.
 */
export function RequestsList({ project = "", hidePaths, readOnly, onAsk, askFor, journeys, listed, scroll, onClear }: RequestsViewProps & { scroll?: boolean; onClear?: () => void }) {
  const s = useRequestsState(project);
  const { restored } = useHeld(heldName("card:requests", project), false);
  const q = queryOf(project);
  const mode = useRequestsMode();
  const smart = mode === "smart";
  const now = useNow();
  const noWrite = useWriteMode() === false;
  const earlierId = useId();
  const t = REQUEST_WORDS();
  // Kept here, not in the row: a decision can take its row out of the list, and the Undo must stay.
  const [notice, setNotice] = useState<ReturnType<typeof nextNotice> | null>(null);
  const closeNotice = useCallback(() => setNotice(null), []);
  const tell = useCallback((n: Notice) => setNotice((shown) => nextNotice(shown, n)), []);
  const write = !readOnly && !noWrite;
  const [opened, setOpened] = useState<Opened | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const ctx: RowContext = { journeys, hidePaths, now, project, onAsk: write ? onAsk : undefined, askFor: write ? askFor : undefined, tell: write ? tell : undefined, open: setOpened, stale: restored, listed };
  const filtered = s.filter !== "all";
  const earlier = filtered ? [] : openFromEarlier(s);
  const matched = filtered ? shownRows(s, s.filter) : [];
  const older = filtered ? hasOlder(s, s.filter) : !!s.next;
  const counts = filterCounts(s, now);
  // The smart list pages everywhere, by date only in the card; with no row to page it keeps the plain line and "Show older".
  const paged = smart ? smartEntries(s, now).length > 0 : !!scroll && cardEntries(s).length > 0;
  const part = (key: SmartPick) => ({ key, label: t.pick[key], count: counts[key] });
  const listKey = `${project} ${s.filter}`;
  const inBar = (key: SmartPick, kind: keyof typeof SENTENCE) => ({ ...part(key), tone: SENTENCE[kind][0], Icon: SENTENCE[kind][1] });
  const named = [inBar("needs", "waiting"), inBar("lying", "still"), inBar("running", "working"), inBar("check", "checking")];
  // The full page has room to say where every request stands; the card keeps the rest under "More". The bar draws open ones only.
  const overview = scroll ? named : [...named, inBar("next", "turn"), inBar("held", "later"), { ...inBar("done", "done"), noBar: true }, { ...inBar("cancelled", "cancelled"), noBar: true }];
  // An older host counts nothing: while it has older pages the number is not known.
  const found = !q ? null : s.matched ?? (s.next ? null : knownRows(s).length + s.days.reduce((n, d) => n + d.talks.length, 0));
  const none = s.loaded && found === 0;
  // It counts the whole project, so it says nothing under a search or a filter.
  const foot = !q && !filtered && s.beside && <Beside project={project} beside={s.beside} />;
  if (none || s.days.length === 0) {
    const line = none ? <NothingMatches q={q} onClear={onClear} />
      : s.loaded ? <NothingNow>{t.empty}</NothingNow>
      : !s.failed ? <p role="status" className="text-xs text-muted-foreground"><ActBefore act="look" />{t.loading}</p>
      // In the card the note above says it, of the plain list only.
      : scroll && !q ? null : <p role="alert" className="text-xs text-tone-danger-fg"><Mark icon={TriangleAlert} />{t.failed}</p>;
    // The same column as the list and the box above it.
    return line && <div className="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-2">{line}{foot}</div>;
  }
  return (
    <div ref={root} className="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-2">
      <RequestWindow opened={opened} onOpened={setOpened} rows={[...knownRows(s), ...s.days.flatMap((d) => d.rows)]} ctx={ctx} opener={(key) => root.current?.querySelector?.<HTMLElement>(`[data-row="${key}"] [aria-haspopup=dialog]`)} />
      {found !== null && found > 0 && <MatchLine q={q} n={found} />}
      {(filtered || counts.all + counts.done + counts.cancelled > 0) && (
        <SmartHead label={t.filterLabel} moreLabel={t.more} active={s.filter === "all" ? null : s.filter} onPick={(f) => chooseFilter(project, f ?? "all")}
          shown={overview}
          more={scroll ? [part("next"), part("held"), part("done"), part("cancelled")] : []}
          choice={{ label: t.order, value: mode, options: [{ value: "smart", label: t.smart }, { value: "date", label: t.byDate }], onPick: setRequestsMode }} />
      )}
      {!scroll && foot}
      <div className={cn("@container flex min-w-0 flex-col gap-2", ROWS_RULE)}>
        {!smart && !paged && earlier.length > 0 && (
          <div className="min-w-0 text-xs font-medium">
            <Fold open={s.earlierOpen} controls={earlierId} onToggle={() => patchRequests(project, { earlierOpen: !s.earlierOpen })}><Mark icon={History} />{t.earlier(earlier.length)}</Fold>
            <ul id={earlierId} hidden={!s.earlierOpen} className="flex flex-col font-normal">
              {s.earlierOpen && earlier.map((r) => <Row key={r.key} row={r} keys={keysOf(earlier)} ctx={ctx} />)}
            </ul>
          </div>
        )}
        {notice && (
          // Keyed by its number: a second one gets its own full time.
          <Toast key={notice.n} tone={notice.tone} onClose={closeNotice} autoDismissMs={ACTION_TOAST_MS} action={notice.undo && { label: t.undo, onClick: notice.undo }}>{notice.text}</Toast>
        )}
        {smart ? <SmartList key={listKey} project={project} s={s} ctx={ctx} paged={paged} card={!!scroll} />
          : paged ? <RequestsPaged key={listKey} project={project} s={s} ctx={ctx} />
          : filtered
          ? byDay(matched).map(([day, rows]) => <MatchDay key={day} day={day} rows={rows} keys={keysOf(matched)} ctx={ctx} />)
          : s.days.filter((d) => !q || d.rows.length || d.talks.length).map((d) =><Day key={d.day} day={d} open={!!s.opened[d.day]} onToggle={() => patchRequests(project, { opened: { ...s.opened, [d.day]: !s.opened[d.day] } })} ctx={ctx} />)}
        {/* A copy from before a reload calls no row working: that nothing matches is only known from a fresh read. */}
        {filtered && matched.length === 0 && !older && restored && <p role="status" className="text-xs text-muted-foreground"><Mark icon={CircleHelp} />{SAY().unchecked}</p>}
        {filtered && matched.length === 0 && !older && !restored && (
          <div className={cn("flex flex-wrap items-center gap-2", TAP_ROW)}>
            <p role="status" className="text-xs text-muted-foreground"><Mark icon={SearchX} />{t.noMatch}</p>
            <Button type="button" size="xs" variant="outline" className={TAP} onClick={() => chooseFilter(project, "all")}>{t.showAll}</Button>
          </div>
        )}
        {!paged && older && (
          <div className={cn("flex flex-wrap items-center gap-2", TAP_ROW)}>
            <Button type="button" size="xs" variant="outline" className={TAP} busy={s.busy && "look"} onClick={() => void (filtered ? fillFilter(project, s.filter) : loadOlder(project))}>{s.busy ? t.loading : t.older}</Button>
            {s.moreFail && <span role="alert" className="text-xs text-tone-danger-fg"><Mark icon={TriangleAlert} />{t.failed}</span>}
          </div>
        )}
        {scroll && foot}
      </div>
    </div>
  );
}

/**
 * The widget as the column sees it. A request the board sees change makes it read again at once. `shown`: the journeys the progress
 * line is drawn from, which may be the board kept from before it was read.
 */
export function useRequestsCard(on: boolean, journeys: readonly Journey[] | undefined, props: RequestsViewProps, search?: CardSearch, shown = journeys): CardView & { ready: number } {
  const { project = "" } = props;
  const states = journeys?.map((j) => `${j.requestId}:${j.state}`).join() ?? "";
  const s = useRequestsState(project);
  const reading = on && !!project;
  const read = useRequestsRead(project, reading, states);
  const t = REQUEST_WORDS();
  const quiet = openFromEarlier(s).length === 0 && !s.days.some((d) => d.rows.some((r) => r.state === "working" || r.state === "waiting"));
  // The copy kept over a reload names no row as working, so it cannot say whether the card was open: that is kept by itself until the fresh read.
  const last = useHeld<boolean>(heldName("ui:requests.quiet", project));
  const keepQuiet = last.hold;
  const known = !!read.data && !read.restored;
  useEffect(() => { if (known) keepQuiet(quiet); }, [known, quiet, keepQuiet]);
  const facts = { content: s.days.length > 0, still: read.restored ? last.data ?? quiet : quiet, loading: reading && !s.loaded && !read.fail, unread: reading && !known, fail: read.fail, okAt: read.okAt };
  const retry = () => void read.reload();
  const open = new Set([...s.days.flatMap((d) => d.rows), ...s.openEarlier].filter((r) => r.state !== "done" && r.state !== "cancelled").map((r) => r.key)).size;
  const progress = progressOf(shown);
  // The name its row has; the board's title until the row is read.
  const row = progress && knownRows(s).find((r) => r.id === progress.requestId);
  const name = progress && taskText(rowName(row?.title ?? progress.title, row?.label ?? undefined), props.hidePaths);
  return {
    facts, retry,
    ready: filterCounts(s).check,
    count: cardCount(open, t.openOne, t.openMany),
    meta: progress ? progressText(name!, progress) : open > 0 ? t.open(open) : "",
    tool: project ? search?.button : undefined,
    body: (
      <>
        {progress && <Progress j={progress} name={name!} />}
        <StaleNote what={t.list} facts={facts} onRetry={retry} />
        <RequestsView {...props} journeys={journeys} scroll search={search} />
      </>
    ),
  };
}
