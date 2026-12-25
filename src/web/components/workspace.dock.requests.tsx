import { useCallback, useId, useState } from "react";
import { nextNotice, type Notice } from "@/components/requests.actions.tsx";
import { Day, Fold, MatchDay } from "@/components/requests.day.tsx";
import { smartEntries, SmartList } from "@/components/requests.smart.list.tsx";
import { SmartHead } from "@/components/smart.sections.tsx";
import { Toast } from "@/components/toaster.tsx";
import { ACTION_TOAST_MS } from "@/components/workspace.toast.tsx";
import { Row, type RowContext } from "@/components/requests.row.tsx";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { NothingNow, StaleNote, type CardView } from "@/components/workspace.dock.cards.tsx";
import { cardEntries, RequestsPaged } from "@/components/workspace.dock.requests.paged.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { useNow } from "@/lib/now.ts";
import { byDay, chooseFilter, fillFilter, filterCounts, hasOlder, shownRows, type SmartPick } from "@/lib/requests.filter.ts";
import { FOCUS } from "@/components/workspace.header.tsx";
import { SELECTED } from "@/lib/selected.style.ts";
import { loadOlder, openFromEarlier, patchRequests, readPageOne, setRequestsMode, useRequestsMode, useRequestsState, type RequestsMode } from "@/lib/requests.store.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";
import type { Journey } from "../../board/journey.types.ts";

export const REQUESTS_POLL_MS = 30_000;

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
}

/** Everything read so far: what is still open from earlier days, the days and "Show older". `scroll` is the card: the same in pages. */
export function RequestsView({ project = "", hidePaths, readOnly, onAsk, askFor, journeys, scroll }:RequestsViewProps & { scroll?: boolean }) {
  const s = useRequestsState(project);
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
  const ctx: RowContext = { journeys, hidePaths,now, project, onAsk: write ? onAsk : undefined, askFor: write ? askFor : undefined, tell: write ? tell : undefined, openRow: s.openRow, onOpenRow: (openRow) => patchRequests(project, { openRow }) };
  const filtered = s.filter !== "all";
  const earlier = filtered ? [] : openFromEarlier(s);
  const matched = filtered ? shownRows(s, s.filter) : [];
  const older = filtered ? hasOlder(s, s.filter) : !!s.next;
  const counts = filterCounts(s, now);
  // The card pages its rows; with none to page it keeps the plain line and "Show older".
  const paged = !!scroll && (smart ? smartEntries(s, now) : cardEntries(s)).length > 0;
  const part = (key: SmartPick) => ({ key, label: t.pick[key], count: counts[key] });
  const listKey = `${project} ${s.filter}`;
  const order = (next: RequestsMode, label: string) => (
    <button type="button" aria-pressed={mode === next} onClick={() => setRequestsMode(next)} className={cn(TAP, "min-h-6 cursor-pointer rounded-md border px-2 text-xs", mode === next ? SELECTED : "text-muted-foreground hover:bg-surface-hover", FOCUS)}>{label}</button>
  );
  if (s.days.length === 0) {
    if (s.loaded) return <NothingNow>{t.empty}</NothingNow>;
    if (!s.failed) return <p role="status" className="text-xs text-muted-foreground">{t.loading}</p>;
    // In the card the note above says it.
    return scroll ? null : <p role="alert" className="text-xs text-tone-danger-fg">{t.failed}</p>;
  }
  return (
    <div className="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-2">
      {(filtered || counts.all + counts.done + counts.cancelled > 0) && (
        <>
          <SmartHead label={t.filterLabel} moreLabel={t.more} active={s.filter === "all" ? null : s.filter} onPick={(f) => chooseFilter(project, f ?? "all")}
            shown={[{ ...part("needs"), tone: "warning" }, { ...part("lying"), tone: "danger" }, { ...part("running"), tone: "info" }, { ...part("check"), tone: "success" }]}
            more={[part("next"), part("held"), part("done"), part("cancelled")]} />
          <div role="group" aria-label={t.order} className={cn("flex min-w-0 flex-wrap justify-end gap-1", TAP_ROW)}>{order("smart", t.smart)}{order("date", t.byDate)}</div>
        </>
      )}
      <div className="@container flex min-w-0 flex-col gap-2">
        {!smart && !paged && earlier.length > 0 && (
          <div className="min-w-0 text-xs font-medium">
            <Fold open={s.earlierOpen} controls={earlierId} onToggle={() => patchRequests(project, { earlierOpen: !s.earlierOpen })}>{t.earlier(earlier.length)}</Fold>
            <ul id={earlierId} hidden={!s.earlierOpen} className="flex flex-col font-normal">
              {s.earlierOpen && earlier.map((r) => <Row key={r.key} row={r} list="earlier" ctx={ctx} />)}
            </ul>
          </div>
        )}
        {notice && (
          // Keyed by its number: a second one gets its own full time.
          <Toast key={notice.n} tone={notice.tone} onClose={closeNotice} autoDismissMs={ACTION_TOAST_MS} action={notice.undo && { label: t.undo, onClick: notice.undo }}>{notice.text}</Toast>
        )}
        {smart ? <SmartList key={listKey} project={project} s={s} ctx={ctx} paged={paged} />
          : paged ? <RequestsPaged key={listKey} project={project} s={s} ctx={ctx} />
          : filtered
          ? byDay(matched).map(([day, rows]) => <MatchDay key={day} day={day} rows={rows} ctx={ctx} />)
          : s.days.map((d) => <Day key={d.day} day={d} open={!!s.opened[d.day]} onToggle={() => patchRequests(project, { opened: { ...s.opened, [d.day]: !s.opened[d.day] } })} ctx={ctx} />)}
        {filtered && matched.length === 0 && !older && (
          <div className={cn("flex flex-wrap items-center gap-2", TAP_ROW)}>
            <p role="status" className="text-xs text-muted-foreground">{t.noMatch}</p>
            <Button type="button" size="xs" variant="outline" className={TAP} onClick={() => chooseFilter(project, "all")}>{t.showAll}</Button>
          </div>
        )}
        {!paged && older && (
          <div className={cn("flex flex-wrap items-center gap-2", TAP_ROW)}>
            <Button type="button" size="xs" variant="outline" className={TAP} disabled={s.busy} onClick={() => void (filtered ? fillFilter(project, s.filter) : loadOlder(project))}>{s.busy ? t.loading : t.older}</Button>
            {s.moreFail && <span role="alert" className="text-xs text-tone-danger-fg">{t.failed}</span>}
          </div>
        )}
      </div>
    </div>
  );
}

/** The widget as the column sees it. A request the board sees change makes it read again at once. */
export function useRequestsCard(on: boolean, journeys: readonly Journey[] | undefined, props: RequestsViewProps): CardView {
  const { project = "" } = props;
  const states = journeys?.map((j) => `${j.requestId}:${j.state}`).join() ?? "";
  const s = useRequestsState(project);
  const reading = on && !!project;
  const read = useDockRead(() => readPageOne(project), { on: reading, ms: REQUESTS_POLL_MS, key: `${project}|${states}` });
  const t = REQUEST_WORDS();
  const facts = { content: s.days.length > 0, still: openFromEarlier(s).length === 0 && !s.days.some((d) => d.rows.some((r) => r.state === "working" || r.state === "waiting")), loading: reading && !read.okAt && !read.fail, fail: read.fail, okAt: read.okAt };
  const open = new Set([...s.days.flatMap((d) => d.rows), ...s.openEarlier].filter((r) => r.state !== "done" && r.state !== "cancelled").map((r) => r.key)).size;
  return {
    facts,
    meta: open > 0 ? t.open(open) : "",
    body: (
      <>
        <StaleNote what={t.list} facts={facts} onRetry={() => void read.reload()} />
        <RequestsView {...props} journeys={journeys} scroll />
      </>
    ),
  };
}
