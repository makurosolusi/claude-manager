import { useEffect, useRef } from "react";
import type { RequestDay, RequestRow } from "../../tasks/requests.types.ts";
import { CardPageSize, Pager, usePager, useReadingPager } from "@/components/pager.tsx";
import { dayCounts, DayTitle, Talks } from "@/components/requests.day.tsx";
import { Row, type RowContext } from "@/components/requests.row.tsx";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { byDay, hasOlder, shownRows } from "@/lib/requests.filter.ts";
import { dayOf, loadOlder, openFromEarlier, requestsState, type RequestsState } from "@/lib/requests.store.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { inKeyOrder, useStill } from "@/lib/workspace.still.ts";

/** One line of the card's list. `row` is null for a day that has only talks. */
export interface CardEntry {
  /** "earlier" or the day: the heading it stands under. */
  list: string;
  row: RequestRow | null;
  /** On the day's last line. */
  talks?: RequestDay["talks"];
}

/** The card as one list: today's requests, what is still open from earlier days, then the earlier days newest first; filtered, the matches. No request twice. */
export function cardEntries(s: RequestsState, today = dayOf(Date.now())): CardEntry[] {
  if (s.filter !== "all") return byDay(shownRows(s, s.filter)).flatMap(([day, rows]) => rows.map((row) => ({ list: day, row })));
  const earlier = openFromEarlier(s, today);
  const above = new Set(earlier.map((r) => r.key));
  const days = s.days.flatMap((d): CardEntry[] => {
    const lines: CardEntry[] = d.rows.filter((r) => !above.has(r.key)).map((row) => ({ list: d.day, row }));
    if (d.talks.length === 0) return lines;
    const last = lines.pop() ?? { list: d.day, row: null };
    return [...lines, { ...last, talks: d.talks }];
  });
  // A day of talks only is not a request of today: it stays behind what is still open.
  const first = days.some((e) => e.list === today && e.row) ? days.filter((e) => e.list === today) : [];
  return [...first, ...earlier.map((row) => ({ list: "earlier", row })), ...days.slice(first.length)];
}

export const hasMore = (s: RequestsState): boolean => (s.filter === "all" ? !!s.next : hasOlder(s, s.filter));

/** Reads older pages until the list holds `want` lines, none are left or one fails; a page of only rows already above adds nothing. */
async function readOn(project: string, want: number): Promise<number> {
  const { filter } = requestsState(project);
  const short = () => {
    const s = requestsState(project);
    return s.filter === filter && !s.moreFail && hasMore(s) && cardEntries(s).length < want;
  };
  do await loadOlder(project);
  while (short());
  return cardEntries(requestsState(project)).length;
}

/** Five lines a page; a page not full yet reads older ones first. Keyed by project and filter: another list starts at page 1. */
export function RequestsPaged({ project, s, ctx }: { project: string; s: RequestsState; ctx: RowContext }) {
  const t = REQUEST_WORDS();
  const entries = cardEntries(s);
  // What is new or moves waits while he is at the list, so the row he reads or types in stays on its page.
  const box = useRef<HTMLDivElement>(null);
  const idOf = (e: CardEntry) => e.row?.key ?? e.list;
  const keys = useStill(entries.map(idOf), () => box.current);
  const ordered = inKeyOrder(entries, keys, idOf);
  const { visible, pager } = usePager(ordered, SHOW_MORE_WIDGET);
  // A touch screen says nothing of where he is: there the page goes with the open row when new ones push it off.
  const openAt = ordered.findIndex((e) => e.row && `${e.list}:${e.row.key}` === ctx.openRow);
  const openPage = openAt < 0 ? -1 : Math.floor(openAt / SHOW_MORE_WIDGET);
  const seen = useRef<{ row: string | null; page: number } | null>(null);
  const pushed = openPage >= 0 && openPage !== pager.page && seen.current?.row === ctx.openRow && seen.current.page === pager.page;
  if (pushed && !matchMedia("(hover: hover)").matches) pager.onPage(openPage);
  useEffect(() => { seen.current = openPage === pager.page ? { row: ctx.openRow, page: pager.page } : null; });
  const go = useReadingPager(pager, hasMore(s), (want) => (requestsState(project).busy ? undefined : readOn(project, want)));
  const sections: CardEntry[][] = [];
  for (const e of visible) {
    const last = sections.at(-1);
    if (last?.[0]!.list === e.list) last.push(e);
    else sections.push([e]);
  }
  const earlier = openFromEarlier(s).length;
  const counts = (list: string) => (s.filter === "all"
    ? dayCounts(s.days.find((d) => d.day === list)?.rows ?? [])
    : [t.requests(entries.filter((e) => e.list === list).length)]);
  return (
    <CardPageSize value={SHOW_MORE_WIDGET}>
      <div ref={box} className="flex min-w-0 flex-col gap-2">
        {sections.map((lines, i) => {
          const { list } = lines[0]!;
          const talks = lines.find((e) => e.talks)?.talks;
          // A held-back line can put a day on the page twice.
          const nth = sections.slice(0, i).filter((other) => other[0]!.list === list).length;
          return (
            <section key={`${list}#${nth}`} className="flex min-w-0 flex-col">
              <h3 className="min-w-0 py-1 text-xs break-words">
                {list === "earlier" ? <span className="font-semibold">{t.earlier(earlier)}</span> : <DayTitle day={list} now={ctx.now} counts={counts(list)} />}
              </h3>
              <ul className="flex flex-col">{lines.map((e) => e.row && <Row key={e.row.key} row={e.row} list={list} ctx={ctx} />)}</ul>
              {talks && <Talks talks={talks} ctx={ctx} size={SHOW_MORE_WIDGET} />}
            </section>
          );
        })}
        <Pager {...pager} onPage={go} more={hasMore(s)} label={t.list} />
      </div>
      {s.busy && <p role="status" className="text-xs text-muted-foreground">{t.loading}</p>}
      {s.moreFail && <p role="alert" className="text-xs text-tone-danger-fg">{t.failed}</p>}
    </CardPageSize>
  );
}
