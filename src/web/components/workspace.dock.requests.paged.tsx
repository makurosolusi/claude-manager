import type { RequestDay, RequestRow } from "../../tasks/requests.types.ts";
import { CardPageSize, Pager, usePager, useReadingPager } from "@/components/pager.tsx";
import { dayName, Talks } from "@/components/requests.day.tsx";
import { Row, type RowContext } from "@/components/requests.row.tsx";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { byDay, hasOlder, shownRows } from "@/lib/requests.filter.ts";
import { loadOlder, openFromEarlier, requestsState, type RequestsState } from "@/lib/requests.store.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";

/** One line of the card's list. `row` is null for a day that has only talks. */
export interface CardEntry {
  /** "earlier" or the day: the heading it stands under. */
  list: string;
  row: RequestRow | null;
  /** On the day's last line. */
  talks?: RequestDay["talks"];
}

/** The card as one list: what is still open from earlier days, then the days newest first; filtered, the matches. No request twice. */
export function cardEntries(s: RequestsState): CardEntry[] {
  if (s.filter !== "all") return byDay(shownRows(s, s.filter)).flatMap(([day, rows]) => rows.map((row) => ({ list: day, row })));
  const earlier = openFromEarlier(s);
  const above = new Set(earlier.map((r) => r.key));
  const days = s.days.flatMap((d): CardEntry[] => {
    const lines: CardEntry[] = d.rows.filter((r) => !above.has(r.key)).map((row) => ({ list: d.day, row }));
    if (d.talks.length === 0) return lines;
    const last = lines.pop() ?? { list: d.day, row: null };
    return [...lines, { ...last, talks: d.talks }];
  });
  return [...earlier.map((row) => ({ list: "earlier", row })), ...days];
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
  const { visible, pager } = usePager(entries, SHOW_MORE_WIDGET);
  const go = useReadingPager(pager, hasMore(s), (want) => (requestsState(project).busy ? undefined : readOn(project, want)));
  const sections: CardEntry[][] = [];
  for (const e of visible) {
    const last = sections.at(-1);
    if (last?.[0]!.list === e.list) last.push(e);
    else sections.push([e]);
  }
  const earlier = openFromEarlier(s).length;
  return (
    <CardPageSize value={SHOW_MORE_WIDGET}>
      {sections.map((lines) => {
        const { list } = lines[0]!;
        const talks = lines.find((e) => e.talks)?.talks;
        return (
          <section key={list} className="flex min-w-0 flex-col">
            <h3 className="py-1 text-xs font-semibold">{list === "earlier" ? t.earlier(earlier) : dayName(list, ctx.now)}</h3>
            <ul className="flex flex-col">{lines.map((e) => e.row && <Row key={e.row.key} row={e.row} list={list} ctx={ctx} />)}</ul>
            {talks && <Talks talks={talks} ctx={ctx} size={SHOW_MORE_WIDGET} />}
          </section>
        );
      })}
      <Pager {...pager} onPage={go} more={hasMore(s)} label={t.list} />
      {s.busy && <p role="status" className="text-xs text-muted-foreground">{t.loading}</p>}
      {s.moreFail && <p role="alert" className="text-xs text-tone-danger-fg">{t.failed}</p>}
    </CardPageSize>
  );
}
