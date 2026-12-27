import { useRef, useState, type ReactNode } from "react";
import type { NeedItem, NeedsView } from "../../needs/needs.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { matchesSearch, searchWords } from "../../tasks/search.match.ts";
import { TAP, TAP_SPACE } from "@/components/card.actions.tsx";
import { backAt, ClosedLine, useNeedsActions, type NeedsActions } from "@/components/needs.act.tsx";
import { AcceptAllButton } from "@/components/needs.all.tsx";
import { NeedRowView } from "@/components/needs.row.tsx";
import { NEEDS_PAGE } from "@/components/needs.peek.tsx";
import { CardPageSize, Pager, useCardPager, usePager } from "@/components/pager.tsx";
import { SHOW_MORE_PANEL, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useTaskHref } from "@/components/work.board.tsx";
import { cardCount, CountMark, type CardView } from "@/components/workspace.dock.cards.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { NEEDS_ICON } from "@/lib/icon.map.ts";
import { sayOf } from "@/lib/host.say.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { NEEDS_HREF } from "@/lib/managers.attention.ts";
import { ofProject, originOf, splitByChat, type NeedProject } from "@/lib/need.origin.ts";
import { useNeeds, type NeedsState } from "@/lib/needs.store.ts";
import { useNow } from "@/lib/now.ts";
import { acceptAll, needRow, needsNote } from "@/lib/overview.suggest.ts";
import { useInbox } from "@/lib/use.managers.ts";
import { asOf, failOf } from "@/lib/workspace.dock.read.ts";
import { inKeyOrder, useStill } from "@/lib/workspace.still.ts";
import { words } from "../../lang/lang.ts";

// The "Needs you" list (docs/plans/improve-backbone.md §3) as the Overview's first card, on the Tasks page and on the Needs you page: the
// same items, the same count, the answers in the rows.

const LINE = "text-xs text-muted-foreground";

const SAY = words(
  {
    putOff: "Put off", back: (at: string) => `back ${at}`, bringBack: "Bring back", bringBackNamed: (title: string) => `Bring back: ${title}`,
    hidden: (n: number) => `${n} put off; back by itself at the time you chose.`, undo: "Undo", later: (n: number) => `${n} later`, thisChat: "This chat",
    needs: "Needs you", thing: "thing waiting for you", things: "things waiting for you", also: "Also waiting", seeAll: (n: number) => `See all ${n}`,
    elsewhere: "From elsewhere", otherProjects: (n: number) => `${n} more ${n === 1 ? "waits" : "wait"} in other projects`, closed: "Closed by itself",
  },
  {
    putOff: "Ditunda", back: (at) => `kembali ${at}`, bringBack: "Munculkan lagi", bringBackNamed: (title) => `Munculkan lagi: ${title}`,
    hidden: (n) => `${fmtInt(n)} ditunda; muncul sendiri pada waktu yang Anda pilih.`, undo: "Batalkan", later: (n) => `${fmtInt(n)} ditunda`, thisChat: "Chat ini",
    needs: "Menunggu Anda", thing: "hal menunggu Anda", things: "hal menunggu Anda", also: "Juga menunggu", seeAll: (n) => `Lihat semua (${fmtInt(n)})`,
    elsewhere: "Dari tempat lain", otherProjects: (n) => `${fmtInt(n)} lagi menunggu di proyek lain`, closed: "Ditutup sendiri",
  },
);

/** What he put off, on any device, each with the time it is back and a way to have it back now. */
export function LaterList({ later, items = [], actions, readOnly }: { later: number; items?: NeedsView["laterItems"]; actions: NeedsActions; readOnly: boolean }) {
  const t = SAY();
  const { visible, pager } = useCardPager(items);
  return (
    <>
      <ul aria-label={t.putOff} className="flex w-full min-w-0 flex-col gap-1.5">
        {visible.map((p) => {
          const { title } = sayOf(p);
          return (
            <li key={p.keys.join()} className="flex min-w-0 items-start gap-2 text-xs">
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{title} <span className="text-muted-foreground">{t.back(backAt(p.until))}</span></span>
              {!readOnly && <Button type="button" size="xs" variant="outline" className={cn(TAP, TAP_SPACE)} disabled={p.keys.some((k) => actions.busy.has(k))} aria-label={t.bringBackNamed(title)} onClick={() => actions.back(p.keys)}>{t.bringBack}</Button>}
            </li>
          );
        })}
        {items.length < later && <li className={LINE}>{t.hidden(later - items.length)}</li>}
      </ul>
      <Pager {...pager} label={t.putOff} className="w-full" />
    </>
  );
}

/** What was closed by itself (one line each, with Undo) and what he put off ("2 later", which opens it). */
export function NeedsFoot({ needs, actions, readOnly }: { needs: NeedsState; actions: NeedsActions; readOnly: boolean }) {
  const [open, setOpen] = useState(false);
  const t = SAY();
  const { closed = [], later = 0, laterItems } = needs.view ?? {};
  const lines = useCardPager(closed);
  if (!closed.length && !later) return null;
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      {lines.visible.map((c) => (
        <div key={c.batch} className={`${LINE} max-w-full`}>
          <ClosedLine titles={c.tasks.map((x) => x.title)} undo={!readOnly && <button type="button" disabled={actions.busy.has(c.batch)} onClick={() => actions.undoClosed(c.batch)} className="rounded-sm font-medium underline underline-offset-2 hover:text-foreground focus-ring max-sm:min-h-11 max-sm:min-w-11">{t.undo}</button>} />
        </div>
      ))}
      <Pager {...lines.pager} label={t.closed} className="w-full" />
      {later > 0 && <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={`${LINE} rounded-sm hover:text-foreground focus-ring max-sm:min-h-11`}>{t.later(later)}</button>}
      {open && later > 0 && <LaterList later={later} items={laterItems} actions={actions} readOnly={readOnly} />}
    </div>
  );
}

interface RowsProps {
  items: readonly NeedItem[];
  /** The open chat: its items say "This chat". */
  chat?: string;
  readOnly: boolean;
  now: number;
  actions: NeedsActions;
  onLeave?: () => void;
  /** A very long row is cut to a few lines, with "Show all". */
  fold?: boolean;
  /** Names the list and its pager when it is not the whole "Needs you". */
  label?: string;
}

/** The rows of `items`; approvals get what they are about from the pending ones. */
function NeedRows({ items, chat, readOnly, now, actions, onLeave, fold, label }: RowsProps) {
  const chats: readonly ManagerRow[] = useManagerRows() ?? [];
  const { approvals, requests } = useInbox();
  const taskHref = useTaskHref();
  const who = (id: string | null) => {
    if (id && id === chat) return { who: SAY().thisChat };
    const m = chats.find((c) => c.id === id);
    return m && { who: originOf(m), animal: m.animal };
  };
  return (
    <ul aria-label={label ?? SAY().needs} className="flex min-w-0 flex-col gap-1">
      {items.map((i) => <NeedRowView key={i.key} row={needRow(i, { chats, approvals, requests, taskHref })} {...who(i.managerId)} now={now} readOnly={readOnly} actions={actions} requests={requests} onLeave={onLeave} fold={fold} chats={chats} open={chat} />)}
    </ul>
  );
}

/** In a card: a few rows a page, so it never pushes the others down the column. What is new waits at the end while he is at the list. */
function NeedPages(p: RowsProps) {
  const box = useRef<HTMLDivElement>(null);
  const keys = useStill(p.items.map((i) => i.key), () => box.current);
  const { visible, pager } = usePager(inKeyOrder(p.items, keys, (i) => i.key), NEEDS_PAGE);
  return <div ref={box} className="flex min-w-0 flex-col gap-2"><NeedRows {...p} items={visible} fold /><Pager {...pager} label={p.label ?? SAY().needs} /></div>;
}

/** Beside a chat: its own items first, then what comes from elsewhere under a heading, each with its own pages. */
export function NeedGroups(p: RowsProps & { chat: string }) {
  const { own, others } = splitByChat(p.items, p.chat);
  const t = SAY();
  return (
    <>
      {own.length > 0 && <NeedPages {...p} items={own} />}
      {others.length > 0 && (
        <div className={`flex min-w-0 flex-col gap-2${own.length ? " mt-1 pt-3" : ""}`}>
          <h3 className="text-sm font-semibold">{t.elsewhere} <span className="text-muted-foreground tabular-nums">{fmtInt(others.length)}</span></h3>
          <NeedPages {...p} items={others} label={t.elsewhere} />
        </div>
      )}
    </>
  );
}

/** On a page of its own: the longer list, and more on demand. */
function NeedMore(p: RowsProps) {
  const { visible, left, more } = useShowMore(p.items, { initial: SHOW_MORE_PANEL });
  return <><NeedRows {...p} items={visible} /><ShowMore left={left} onMore={more} /></>;
}

/** What the Overview's headline needs of this list. `foot`: what stands under it while the card itself is not there. */
export interface NeedsBrief { count: number; allClear: boolean; loading: boolean; note?: string; foot?: ReactNode }

/** The Overview's first card. `calm`: the one line that stands in its place at zero, never a claim that is not known. */
export function useNeedsCard({ chat, onLeave }: { chat?: string; onLeave?: () => void }): CardView & { calm: ReactNode; brief: NeedsBrief } {
  const needs = useNeeds();
  const actions = useNeedsActions();
  const readOnly = useWriteMode() === false;
  const now = useNow();
  const { view, count, error, allClear } = needs;
  const loading = !view && !error;
  const tail = actions.said.length > 0 || (view && (view.later > 0 || view.closed.length > 0));
  const fail = error && failOf(error);
  const note = needsNote(needs);
  const foot = <NeedsFoot needs={needs} actions={actions} readOnly={readOnly} />;
  const line = note && <p role="status" className="text-sm text-muted-foreground">{note}</p>;
  return {
    facts: { content: count > 0, loading,fail: fail?.offline ? fail : null /* else said by the note */, okAt: view?.at },
    head: <CountMark count={cardCount(count, SAY().thing, SAY().things, { warn: true })} />, // not `count`: the phone's title shows `head` too
    meta: count > 0 && !needs.fresh ? asOf(view!.at) : "",
    body: (
      <CardPageSize value={NEEDS_PAGE}>
        {actions.said}
        {line}
        {!readOnly && <AcceptAllButton all={acceptAll(view)} actions={actions} />}
        {count > 0 && (chat
          ? <NeedGroups items={view!.items} chat={chat} readOnly={readOnly} now={now} actions={actions} onLeave={onLeave} />
          : <NeedPages items={view!.items} readOnly={readOnly} now={now} actions={actions} onLeave={onLeave} />)}
        {foot}
      </CardPageSize>
    ),
    calm: (line || tail) && <CardPageSize value={NEEDS_PAGE}><div className="flex min-w-0 flex-col gap-1 px-1">{actions.said}{line}{foot}</div></CardPageSize>,
    brief: {
      count, allClear, loading, note: (!allClear && note) || undefined, // when all is clear, the headline itself says so
      foot: tail ? <CardPageSize value={NEEDS_PAGE}><div className="flex min-w-0 flex-col gap-1 px-1">{actions.said}{foot}</div></CardPageSize> : undefined,
    },
  };
}

interface SectionProps {
  readOnly: boolean;
  /** Rows shown; the rest sit behind "See all", which links to `allHref`. */
  limit?: number;
  allHref?: string;
  /** Only what no approval card above it shows already. */
  skipApprovals?: boolean;
  /** Something was done here: the page around it shows the same tasks. */
  onDone?: () => void;
  /** Only what waits in this project; one line counts the rest. */
  project?: NeedProject;
  /** A search of the page: only the items matching by title or number; none, no block. */
  q?: string;
  /** Inside a box that already counts them and says how old they are: the rows alone, no heading, note or card of their own. */
  bare?: boolean;
}

/** What "Needs you" holds for a page: everything, or with `project` its own items and how many wait elsewhere. */
export function useProjectNeeds(project?: NeedProject): { view: NeedsView | null; count: number; elsewhere: number } {
  const { view, count } = useNeeds();
  const rows = useManagerRows();
  if (!project || !view) return { view, count, elsewhere: 0 };
  // Until the managers are read, whose an item is cannot be told: neither "here" nor "elsewhere" is claimed.
  const own = rows ? ofProject(view.items, rows, project) : [];
  return { view: { ...view, items: own, count: own.length }, count: own.length, elsewhere: rows ? view.items.length - own.length : 0 };
}

/** The list on a page of its own (Tasks, Needs you). With a `limit` it takes no room at zero. */
export function NeedsSection({ readOnly, limit, allHref, skipApprovals = false, onDone, project, q, bare = false }: SectionProps) {
  const needs = useNeeds();
  const { view, count, elsewhere } = useProjectNeeds(project);
  const actions = useNeedsActions(onDone);
  const now = useNow();
  const t = SAY();
  const find = searchWords(q);
  const searching = find.length > 0;
  const items = (view?.items ?? []).filter((i) => (!skipApprovals || i.kind !== "approval") && matchesSearch(find, i.taskId, i.title, sayOf(i).title));
  const note = needsNote({ ...needs, count });
  if (!items.length && (searching || (!elsewhere && (limit != null || skipApprovals)))) return actions.said;
  return (
    <section aria-label={t.needs} className="flex flex-col gap-2">
      {bare ? null : skipApprovals ? needs.count > items.length && <h2 className="flex items-center gap-2 text-sm font-semibold"><NEEDS_ICON aria-hidden className="size-4 shrink-0 text-muted-foreground" />{t.also}</h2> : (
        <h2 className="flex items-center gap-2 text-sm font-semibold"><NEEDS_ICON aria-hidden className="size-4 shrink-0 text-muted-foreground" />{t.needs}{count > 0 && <span className="text-muted-foreground tabular-nums">{searching ? items.length : count}</span>}
          {limit != null && allHref && items.length > limit && <a href={allHref} className="ml-auto text-xs font-normal text-primary hover:underline focus-ring max-sm:leading-[2.75rem]">{t.seeAll(searching ? items.length : count)}</a>}
        </h2>
      )}
      {actions.said}
      {note && !bare && <p role="status" className="text-xs text-muted-foreground">{note}</p>}
      {/* "Accept all", the count elsewhere and what was closed are not of the matches. */}
      {!readOnly && !skipApprovals && !searching && <AcceptAllButton all={acceptAll(view)} actions={actions} />}
      {items.length > 0 && <div className={bare ? "min-w-0 pb-2" : "rounded-lg bg-card p-3"}><NeedMore items={limit == null ? items : items.slice(0, limit)} readOnly={readOnly} now={now} actions={actions} /></div>}
      {elsewhere > 0 && !searching && <a href={NEEDS_HREF} className={`${LINE} inline-flex items-center self-start rounded-sm underline underline-offset-2 hover:text-foreground focus-ring max-sm:min-h-11`}>{t.otherProjects(elsewhere)}</a>}
      {!searching && <NeedsFoot needs={needs} actions={actions} readOnly={readOnly} />}
    </section>
  );
}
