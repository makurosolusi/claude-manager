// "My requests" in the smart order (docs/plans/smart-request-cards.md): one flat list with a heading where the section changes, so a row
// that moves to another section stays the same row, with its focus and open details. It shows in pages: short ones in the card.
import { useEffect, useId, useRef, useState } from "react";
import { ArrowUp } from "lucide-react";
import type { RequestDay, RequestRow } from "../../tasks/requests.types.ts";
import { TAP } from "@/components/card.actions.tsx";
import { CardPageSize, Pager, usePager, useReadingPager } from "@/components/pager.tsx";
import { acceptAll } from "@/components/requests.actions.tsx";
import { dayName, Talks } from "@/components/requests.day.tsx";
import { keysOf, Row, type RowContext }from "@/components/requests.row.tsx";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { SmartHeading } from "@/components/smart.sections.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { hasOlder, knownRows, shownRows } from "@/lib/requests.filter.ts";
import { newestRows, saidOf, sectionOf, smartOrder, type Section } from "@/lib/requests.smart.ts";
import { dayOf, loadOlder, patchRequests, queryOf, requestsState, type RequestsState } from "@/lib/requests.store.ts";
import { REQUEST_WORDS } from "@/lib/requests.words.ts";
import { inKeyOrder, useStill } from "@/lib/workspace.still.ts";

/** One line of the list. `row` is null for a day that has only talks. */
export interface SmartEntry {
  section: Section | "newest";
  /** The heading it stands under: the section, or `finished:<day>`. */
  list: string;
  row: RequestRow | null;
  /** On the day's last line. */
  talks?: RequestDay["talks"];
}

/** Where a row stands by its own state. */
function place(row: RequestRow, now: number): Pick<SmartEntry, "section" | "list"> {
  const section = sectionOf(row, now);
  return { section, list: section === "finished" ? `finished:${dayOf(row.closedAt ?? row.updatedAt)}` : section };
}

/**
 * Every line in the smart order, "Put off" included while folded. What he wrote about last stands first (`newest`, not in a search or
 * under a filter). Finished rows stand under the day they closed, with its talks.
 */
export function smartEntries(s: RequestsState, now = Date.now(), newest = true): SmartEntry[] {
  const rows = s.filter === "all" ? knownRows(s) : shownRows(s, s.filter, now);
  const top = newest && s.filter === "all" ? newestRows(rows) : [];
  const lines: SmartEntry[] = [
    ...top.map((row) => ({ section: "newest" as const, list: "newest", row })),
    ...smartOrder(rows.filter((r) => !top.includes(r)), now).map((row) => ({ ...place(row, now), row })),
  ];
  if (s.filter !== "all") return lines;
  const finished = lines.filter((e) => e.section === "finished");
  for (const d of s.days) {
    if (d.talks.length === 0) continue;
    const list = `finished:${d.day}`;
    const last = finished.findLast((e) => e.list === list);
    if (last) last.talks = d.talks;
    else finished.push({ section: "finished", list, row: null, talks: d.talks });
  }
  // Newest day first; within a day the order stays.
  finished.sort((a, b) => b.list.localeCompare(a.list));
  return [...lines.filter((e) => e.section !== "finished"), ...finished];
}

const isFolded = (s: RequestsState, e: SmartEntry): boolean => e.section === "held" && !s.heldOpen && s.filter !== "held";
export const smartHasMore = (s: RequestsState): boolean => (s.filter === "all" ? !!s.next : hasOlder(s, s.filter));

/** Reads older pages until the list holds `want` lines, none are left or one fails. */
async function readOn(project: string, want: number): Promise<number> {
  const { filter } = requestsState(project);
  const count = () => {
    const s = requestsState(project);
    return smartEntries(s, Date.now(), !queryOf(project)).filter((e) => !isFolded(s, e)).length;
  };
  const short = () => {
    const s = requestsState(project);
    return s.filter === filter && !s.moreFail && smartHasMore(s) && count() < want;
  };
  do await loadOlder(project);
  while (short());
  return count();
}

/** Rows on one page outside the card. */
export const SMART_PAGE_ROWS = 20;

export function SmartList({ project, s, ctx, paged, card }: { project: string; s: RequestsState; ctx: RowContext; paged: boolean; card: boolean }) {
  const t = REQUEST_WORDS();
  const heldId = useId();
  const entries = smartEntries(s, ctx.now, !queryOf(project));
  // What is new or moves waits while he is at the list, so the row he reads or types in does not jump. Folded rows are ordered too,
  // so opening "Put off" never drops them at the end.
  const box = useRef<HTMLDivElement>(null);
  const idOf = (e: SmartEntry) => e.row?.key ?? e.list;
  const [turn, setTurn] = useState(0);
  const wanted = entries.map(idOf);
  const keys = useStill(wanted, () => box.current, turn);
  const waits = keys.join() !== wanted.join();
  // How each line stood when the list was last brought up to date: while held, a row keeps its heading too.
  const seen = useRef(new Map<string, Pick<SmartEntry, "section" | "list"> & { said: number }>());
  useEffect(() => {
    if (!waits) seen.current = new Map(entries.map((e) => [idOf(e), { section: e.section, list: e.list, said: e.row ? saidOf(e.row) : 0 }]));
  });
  const latest = Math.max(0, ...[...seen.current.values()].map((v) => v.said));
  // What he asked or added to since then: held back, so he is told and can bring it in.
  const isFresh = (e: SmartEntry) => !!e.row && saidOf(e.row) > (seen.current.get(e.row.key)?.said ?? latest);
  const fresh = waits ? entries.filter(isFresh).length : 0;
  // A new request stays out until he asks for it; a line read from an older page joins where its own state puts it.
  const stood = !waits ? entries : entries.flatMap((e) => {
    const was = seen.current.get(idOf(e));
    if (was) return [{ ...e, section: was.section, list: was.list }];
    return isFresh(e) ? [] : [e.row ? { ...e, ...place(e.row, ctx.now) } : e];
  });
  const ordered = inKeyOrder(stood, keys, idOf);
  const unfolded = ordered.filter((e) => !isFolded(s, e));
  const size = card ? SHOW_MORE_WIDGET : SMART_PAGE_ROWS;
  const { visible, pager } = usePager(unfolded, size);
  const go = useReadingPager(pager, smartHasMore(s), (want) => (requestsState(project).busy ? undefined : readOn(project, want)));
  // Filtered, the list is one walk; else each section is its own.
  const walk = (section: SmartEntry["section"]) => keysOf(ordered.filter((e) => s.filter !== "all" || e.section === section).map((e) => e.row));
  const countOf = (list: string) =>ordered.filter((e) => e.list === list && e.row).length;
  const closedText = (list: string) => {
    const of = (state: RequestRow["state"]) => ordered.filter((e) => e.list === list && e.row?.state === state).length;
    return [of("done") && t.done(of("done")), of("cancelled") && t.dropped(of("cancelled"))].filter(Boolean).join(" · ");
  };
  const titleOf = (e: SmartEntry) => (e.section === "finished" ? `${t.sections.finished} · ${dayName(e.list.slice("finished:".length), ctx.now)}` : t.sections[e.section]);
  const tell = ctx.tell;
  const toAccept = ordered.flatMap((e) => (e.section === "check" && e.row?.status === "review" && e.row.id !== null && !s.acting.includes(e.row.key) ? [e.row] : []));
  const action = (section: SmartEntry["section"]) => (section === "check" && tell && toAccept.length > 0
    ? <Button type="button" size="xs" variant="outline" className={TAP} disabled={ctx.stale} onClick={() => void acceptAll(project, toAccept, tell)}>{t.allDone}</Button>
    : undefined);
  const held = countOf("held");
  const foldable = held > 0 && s.filter !== "held";
  const heldHeading = (
    <SmartHeading title={t.sections.held} count={held} fold={{ open: s.heldOpen, controls: heldId, onToggle: () => patchRequests(project, { heldOpen: !s.heldOpen }) }} />
  );
  // The folded heading stands where its rows would; the card, and a list of several pages, keep it at the foot of every page.
  const foldAt = !card && unfolded.length <= size && foldable && !s.heldOpen ? visible.findIndex((e) => e.section === "finished") : -1;
  return (
    <CardPageSize value={card ? SHOW_MORE_WIDGET : undefined}>
      <div ref={box} className="relative flex min-w-0 flex-col gap-2">
        {/* It lies at the end of the first heading's line, where nothing stands: taking room would move the rows under his pointer. */}
        <div aria-live="polite" className="absolute top-0 right-0 z-10 whitespace-nowrap max-sm:-translate-y-2">
          {fresh > 0 && (
            <Button type="button" size="xs" className={cn(TAP, "rounded-full shadow-md")} onClick={() => { setTurn((n) => n + 1); pager.onPage(0); }}>
              <ArrowUp aria-hidden />{t.newRequests(fresh)}
            </Button>
          )}
        </div>
        <ul id={heldId} className="flex min-w-0 flex-col">
          {visible.flatMap((e, i) => {
            const nth = visible.slice(0, i).filter((other, j) => other.list === e.list && visible[j - 1]?.list !== e.list).length;
            const starts = visible[i - 1]?.list !== e.list;
            return [
              i === foldAt && <li key="held" className="min-w-0">{heldHeading}</li>,
              starts && (
                <li key={`heading:${e.list}#${nth}`} className="min-w-0">
                  {e.section === "held" && foldable ? heldHeading : <SmartHeading title={titleOf(e)} count={countOf(e.list)} counted={e.section === "finished" ? closedText(e.list) : undefined} action={action(e.section)} />}
                </li>
              ),
              e.row && <Row key={e.row.key} row={e.row} keys={walk(e.section)} ctx={ctx} />,
              e.talks && <li key={`talks:${e.list}`} className="min-w-0"><Talks talks={e.talks} ctx={ctx} size={card ? SHOW_MORE_WIDGET : undefined} /></li>,
            ];
          })}
        </ul>
        {foldable && !s.heldOpen && foldAt < 0 && heldHeading}
        {paged && <Pager {...pager} onPage={go} more={smartHasMore(s)} finished={unfolded.filter((e) => e.row?.state === "done").length} dropped={unfolded.filter((e) => e.row?.state === "cancelled").length} label={t.list} />}
      </div>
      {paged && s.busy && <p role="status" className="text-xs text-muted-foreground">{t.loading}</p>}
      {paged && s.moreFail && <p role="alert" className="text-xs text-tone-danger-fg">{t.failed}</p>}
    </CardPageSize>
  );
}
