import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type UIEvent } from "react";
import { Bot, GitMerge, ShieldQuestion } from "lucide-react";
import { TASK_DRAG_TYPE, TaskCard } from "@/components/tasks.board.card.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { cn } from "@/lib/cn.ts";
import { PRIORITY_ICON, TASK_STATUS_ICON } from "@/lib/icon.map.ts";
import { boardColumns, boardKey, columnOrder, doneGroups, dropAction, type BoardAction } from "@/lib/tasks.board.keys.ts";
import { ApiWriteError } from "@/lib/api.write.ts";
import { setPriority, setStatus, whyFailed } from "@/lib/tasks.client.ts";
import { BOARD_COLUMNS, mergeNotDetected, priorityLabel, PRIORITY_TONE, STATUS_LABEL, STATUS_TONE } from "@/lib/tasks.view.ts";
import { taskRef, type TaskListItem, type TaskStatus } from "../../tasks/tasks.types.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    unverified: "unverified", merge: "merge not detected", to: (status: string) => `to ${status}`, toPriority: (p: string) => `to ${p} priority`,
    moved: (ref: string, what: string) => `Moved ${ref} ${what}.`, changed: (ref: string) => `${ref} changed meanwhile and was not moved. The board now shows where it is.`,
    failed: (ref: string, what: string, why: string) => `Could not move ${ref} ${what}: ${why}`, board: "Task board", tasks: (n: number) => `${n} task${n === 1 ? "" : "s"}`,
    nothing: "Nothing here.", done: { Today: "Today", "This week": "This week", Older: "Older" }, more: (n: number) => `Show more (${n} left)`,
    keys: "Arrows move between cards. Alt+Left or Right moves a card to the next status, Alt+Up or Down changes its priority. On a card in Review, A accepts it and B sends it back. Drag a card to move it.",
    cancelled: (n: number) => `Cancelled (${n})`, drop: "drop a card here to cancel it",
  },
  {
    unverified: "belum diperiksa", merge: "merge belum terlihat", to: (status) => `ke ${status}`, toPriority: (p) => `ke prioritas ${p}`,
    moved: (ref, what) => `${ref} dipindahkan ${what}.`, changed: (ref) => `${ref} sudah berubah sementara itu, jadi tidak dipindahkan. Board kini menunjukkan posisinya.`,
    failed: (ref, what, why) => `${ref} tidak bisa dipindahkan ${what}: ${why}`, board: "Board tugas", tasks: (n) => `${fmtInt(n)} tugas`,
    nothing: "Tidak ada apa-apa di sini.", done: { Today: "Hari ini", "This week": "Minggu ini", Older: "Lebih lama" }, more: (n) => `Tampilkan lagi (tersisa ${fmtInt(n)})`,
    keys: "Tombol panah berpindah antarkartu. Alt+Kiri atau Kanan memindahkan kartu ke status berikutnya, Alt+Atas atau Bawah mengubah prioritasnya. Pada kartu yang perlu dicek, A menerimanya dan B mengirimnya balik. Seret kartu untuk memindahkannya.",
    cancelled: (n) => `Dibatalkan (${fmtInt(n)})`, drop: "taruh kartu di sini untuk membatalkannya",
  },
);

/** The chips a task shows in a row and in the drawer: priority (when not normal), assignee, unverified, merge not detected. */
export function TaskChips({ t, now, noMerge }: { t: Pick<TaskListItem, "priority" | "assigneeName" | "unverified" | "status" | "updatedAt">; now: number; noMerge?: boolean }) {
  return (
    <>
      {t.priority !== 2 && <ToneBadge tone={PRIORITY_TONE[t.priority]} icon={PRIORITY_ICON[t.priority]}>{priorityLabel(t.priority)}</ToneBadge>}
      {t.assigneeName && <ToneBadge icon={Bot}>{t.assigneeName}</ToneBadge>}
      {t.unverified && <ToneBadge tone="warning" icon={ShieldQuestion}>{SAY().unverified}</ToneBadge>}
      {!noMerge && <MergeChip t={t} now={now} />}
    </>
  );
}

export function MergeChip({ t, now }: { t: Pick<TaskListItem, "status" | "updatedAt">; now: number }) {
  return mergeNotDetected(t, now) ? <ToneBadge tone="warning" icon={GitMerge}>{SAY().merge}</ToneBadge> : null;
}

const CONFLICT = 409;
/** The columns beside an empty Backlog: with its strip, six of them still fit the board of a 1440 px screen. */
const STRIP_COL = "2.75rem";
const NARROW_COL = "minmax(12.5rem,1fr)";
/** Pixels from a scroll edge under which that edge counts as reached (no fade there). */
const EDGE_PX = 4;
const FADE = "2rem";
/** The fade mask at the edges that have more to scroll. */
const fadeMask = (start: boolean, end: boolean) =>
  start && end ? undefined : `linear-gradient(to right, ${start ? "#000" : "transparent"}, #000 ${FADE}, #000 calc(100% - ${FADE}), ${end ? "#000" : "transparent"})`;

interface Props {
  items: TaskListItem[];
  counts?: Record<TaskStatus, number>;
  /** Columns that have more cards on the host (cursor each), and the loader of one column's next page. */
  nexts?: Partial<Record<TaskStatus, string>>;
  onMore?: (status: TaskStatus) => void;
  href: (id: number) => string;
  now: number;
  /** A read-only dashboard: no drag, no Alt+arrow moves. */
  readOnly?: boolean;
  /** The cards are from before a reload: the board looks the same, and moves nothing until they are read again. */
  stale?: boolean;
  /** After a move was saved: reload the tasks. */
  onMoved?: () => void;
  /** The status columns shown, in order (default: all of them). */
  columns?: readonly TaskStatus[];
  showProject?: boolean;
}

/**
 * Status columns side by side (all visible on a wide screen; else one scroller with edge fades and sticky headers), a
 * count per column, Cancelled folded under them. The owner moves a card by dragging it (across: status; up or down: priority)
 * or with Alt+arrows on a focused card; arrows move the focus.
 */
export function TasksBoard({ items, counts, nexts, onMore, href, now, readOnly = true, stale = false, onMoved, columns = BOARD_COLUMNS, showProject }: Props) {
  const cols = useMemo(() => boardColumns(items, columns), [items, columns]);
  const cancelled = useMemo(() => columnOrder(items.filter((t) => t.status === "cancelled")), [items]);
  const [focusId, setFocusId] = useState<number | null>(null);
  const [said, setSaid] = useState("");
  /** A failed move, shown until the next move. */
  const [notice, setNotice] = useState<string | null>(null);
  const [edges, setEdges] = useState({ start: true, end: false });
  const [over, setOver] = useState<TaskStatus | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const byId = (id: number) => items.find((t) => t.id === id);

  const focusCard = (id: number) => {
    setFocusId(id);
    root.current?.querySelector<HTMLElement>(`[data-task-id="${id}"]`)?.focus();
  };
  const run = useCallback(async (a: BoardAction) => {
    const t = items.find((x) => x.id === a.id);
    if (!t || a.kind === "focus" || stale) return;
    const say = SAY();
    const what = a.kind === "status" ? say.to(STATUS_LABEL()[a.to]) : say.toPriority(priorityLabel(a.to));
    setNotice(null);
    try {
      if (a.kind === "status") await setStatus(a.id, a.to, t.status);
      else await setPriority(a.id, a.to);
      setSaid(say.moved(taskRef(a.id), what));
      onMoved?.();
    } catch (e) {
      // 409: the task moved after this board was drawn (manager, ticker, another tab). Show its real place, move nothing.
      if (e instanceof ApiWriteError && e.status === CONFLICT) {
        setNotice(say.changed(taskRef(a.id)));
        onMoved?.();
      } else setNotice(say.failed(taskRef(a.id), what, whyFailed(e)));
    }
  }, [items, onMoved, stale]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const id = Number((e.target as HTMLElement).dataset?.taskId);
    if (!id) return;
    const a = boardKey(cols, columns, id, e.key, e.altKey);
    if (!a) return;
    e.preventDefault();
    if (a.kind === "focus") focusCard(a.id);
    else if (!readOnly) { refocus.current = true; void run(a); }
  };
  const measure = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const start = el.scrollLeft <= EDGE_PX;
    const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - EDGE_PX;
    setEdges((p) => (p.start === start && p.end === end ? p : { start, end }));
  }, []);
  const onScroll = (e: UIEvent<HTMLDivElement>) => measure(e.currentTarget);
  useEffect(() => {
    const el = scroller.current;
    measure(el);
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure(el));
    ro.observe(el);
    return () => ro.disconnect();
  }, [items, measure]);
  // A keyboard move re-renders the card in its new place: give it the focus back once the reload shows it there.
  useEffect(() => {
    if (!refocus.current || focusId == null) return;
    const el = root.current?.querySelector<HTMLElement>(`[data-task-id="${focusId}"]`);
    if (el && document.activeElement !== el) { el.focus(); refocus.current = false; }
  }, [items, focusId]);
  const dropOn = (to: TaskStatus) => ({
    onDragOver: (e: DragEvent) => { if (!readOnly && e.dataTransfer.types.includes(TASK_DRAG_TYPE)) { e.preventDefault(); setOver(to); } },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); },
    onDrop: (e: DragEvent) => {
      setOver(null);
      const id = Number(e.dataTransfer.getData(TASK_DRAG_TYPE));
      if (readOnly || !byId(id)) return;
      e.preventDefault();
      const before = Number((e.target as HTMLElement).closest<HTMLElement>("[data-task-id]")?.dataset.taskId) || null;
      const col = columns.indexOf(to);
      const a = col < 0 ? (byId(id)!.status === to ? null : { kind: "status" as const, id, to }) : dropAction(cols, columns, id, col, before === id ? null : before);
      if (a) void run(a);
    },
  });
  // An empty Backlog is a strip, so it does not push Blocked off the screen; it still takes a drop, and widens with its first card.
  const strip = columns.map((s, i) => s === "backlog" && cols[i]!.length === 0 && !counts?.backlog);
  const tabId = focusId != null && byId(focusId) ? focusId : cols.find((c) => c.length)?.[0]?.id;
  const t = SAY();
  const status = STATUS_LABEL();

  return (
    <div ref={root} className="flex min-h-[max(20rem,75dvh)] flex-1 flex-col gap-3" onKeyDown={onKey}>
      <p role="status" aria-live="polite" className="sr-only">{said}</p>
      {notice && <p role="alert" className="text-xs text-tone-danger-fg">{notice}</p>}
      <div ref={scroller} role="list" aria-label={t.board} aria-describedby={readOnly ? undefined : "board-keys"} onScroll={onScroll} data-start={edges.start || undefined} data-end={edges.end || undefined}
        style={{ maskImage: fadeMask(edges.start, edges.end), WebkitMaskImage: fadeMask(edges.start, edges.end),
          gridTemplateColumns: strip.includes(true) ? strip.map((thin) => (thin ? STRIP_COL : NARROW_COL)).join(" ") : undefined }}
        className="grid min-h-0 flex-1 auto-cols-[minmax(14rem,1fr)] grid-flow-col gap-3 overflow-auto overscroll-x-contain pb-2">
        {columns.map((s, i) => {
          const all = cols[i]!;
          const n = counts?.[s] ?? all.length;
          const Icon = TASK_STATUS_ICON[s];
          return (
            <section key={s} role="listitem" aria-label={status[s]}{...dropOn(s)}
              className={cn("flex min-w-0 flex-col gap-2 rounded-lg bg-muted/40 px-2 pb-2", over === s && "ring-2 ring-ring/50")}>
              <h3 className={cn("sticky top-0 z-10 -mx-2 flex items-center gap-2 rounded-t-lg bg-muted py-2 text-xs font-semibold", strip[i] ? "flex-col px-1" : "px-3")}>
                {strip[i] ? <><Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" /><span className="[writing-mode:vertical-rl]">{status[s]}</span></> : <ToneBadge tone={STATUS_TONE[s]} icon={Icon}>{status[s]}</ToneBadge>}
                <span className="text-muted-foreground tabular-nums" aria-label={t.tasks(n)}>{n}</span>
              </h3>
              {strip[i] ? null : all.length === 0 ? <p className="px-1 py-2 text-xs text-muted-foreground">{t.nothing}</p>
                : (s === "done" ? doneGroups(all, now) : [{ label: null, cards: all }]).map((g) => (
                  <div key={g.label ?? s} role="group" aria-label={g.label ? t.done[g.label] : undefined} className="flex flex-col gap-2">
                    {g.label && <h4 className="px-1 pt-1 text-xs font-medium text-muted-foreground">{t.done[g.label]}</h4>}
                    {g.cards.map((c) => <TaskCard showProject={showProject} key={c.id} t={c} href={href(c.id)} now={now} tabbable={c.id === tabId} draggable={!readOnly && !stale} onFocus={() => setFocusId(c.id)} />)}
                  </div>))}
              {nexts?.[s] && <button type="button" onClick={() => onMore?.(s)} className="min-h-8 rounded-md border px-2 text-xs text-muted-foreground hover:bg-accent focus-ring max-sm:min-h-11">{t.more(Math.max(n - all.length, 0))}</button>}
            </section>
          );
        })}
      </div>
      {!readOnly && <p id="board-keys" className="sr-only">{t.keys}</p>}
      {(cancelled.length > 0 || (counts?.cancelled ?? 0) > 0 || !readOnly) && (
        <details {...dropOn("cancelled")} className={cn("rounded-lg bg-muted/40 p-2 text-sm", over === "cancelled" && "ring-2 ring-ring/50")}>
          <summary className="min-h-8 cursor-pointer text-xs font-medium max-sm:min-h-11 max-sm:leading-[2.75rem]">{t.cancelled(counts?.cancelled ?? cancelled.length)}{!readOnly && <span className="ml-2 font-normal text-muted-foreground">{t.drop}</span>}</summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{cancelled.map((c) => <TaskCard showProject={showProject} key={c.id} t={c} href={href(c.id)} now={now} tabbable={false} draggable={!readOnly && !stale} onFocus={() => setFocusId(c.id)} />)}</div>
        </details>
      )}
    </div>
  );
}
