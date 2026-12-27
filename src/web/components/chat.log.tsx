import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";
import { msgDomId } from "@/components/chat.bubble.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { groupRuns, nearBottom, type RunRow } from "@/lib/telegram.history.client.ts";
import { CHAT_COLUMN } from "@/lib/workspace.layout.ts";

const FLASH_MS = 1_200;
/** Closer to the bottom than this, new messages are followed. */
const STICK_PX = 64;
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const SAY = words(
  {
    hide: "Hide repeats", show: (n: number) => `Show ${n} identical messages`, loading: "Loading…", older: "Load older",
    jump: (unseen: number) => (unseen > 0 ? `Jump to newest, ${unseen} new` : "Jump to newest"),
  },
  {
    hide: "Sembunyikan yang berulang", show: (n) => `Tampilkan ${fmtInt(n)} pesan yang sama`, loading: "Memuat…", older: "Muat yang lebih lama",
    jump: (unseen) => (unseen > 0 ? `Lompat ke yang terbaru, ${fmtInt(unseen)} baru` : "Lompat ke yang terbaru"),
  },
);

export interface FoldedRow<T> extends RunRow<T> {
  /** How many identical notices this row stands for, or ends when open. */
  count: number;
  open: boolean;
  /** Ids of those notices. */
  ids: (number | string)[];
}

/** Identical notices in a row (same non-null key) become the last of them with a count; an opened group shows them all, the toggle on the last. */
export function foldNotices<T extends { id: number | string }>(rows: readonly RunRow<T>[], keyOf: (row: T) => string | null, opened: ReadonlySet<number | string>): FoldedRow<T>[] {
  const out: FoldedRow<T>[] = [];
  for (let i = 0; i < rows.length;) {
    const key = keyOf(rows[i]!.msg);
    let end = i + 1;
    while (key !== null && end < rows.length && keyOf(rows[end]!.msg) === key) end++;
    const group = rows.slice(i, end);
    const ids = group.map((r) => r.msg.id);
    const last = group.at(-1)!;
    const open = group.length > 1 && ids.some((id) => opened.has(id));
    if (open) out.push(...group.map((r, n) => ({ ...r, open, ids, count: n === group.length - 1 ? group.length : 1 })));
    else out.push({ msg: last.msg, tight: group[0]!.tight, tail: last.tail, open, ids, count: group.length });
    i = end;
  }
  return out;
}

export interface RowRun {
  tight: boolean;
  tail: boolean;
  flash: boolean;
  /** Scrolls to a message of this log and flashes it. */
  jumpTo: (id: number | string) => void;
  /** The "N identical messages" button, for the bubble's action slot; null when nothing folded here. */
  fold: ReactNode;
}

export interface ChatLogProps<T> {
  /** Ascending by time. */
  rows: readonly T[];
  now: number;
  /** Accessible name of the log. */
  label: string;
  /** Who sent a row: rows of one sender close together form a run. */
  senderOf: (row: T) => string;
  /** Rows with the same key in a row fold into one; null never folds. */
  noticeOf?: (row: T) => string | null;
  /** Older messages exist. */
  more: boolean;
  /** An older page is loading. */
  older: boolean;
  onOlder: () => void;
  /** Said instead of Load older when the log holds as many as it can. */
  fullNote?: string;
  /** Returns the row's `li`, keyed. */
  renderRow: (row: T, run: RowRun) => ReactNode;
}

/**
 * A conversation that fills its height: sticky day pills, runs of one sender, a sentinel near the top that loads older (keeping the scroll
 * place) with a Load older button as the fallback, and Jump to newest with the count of new messages. It follows new messages only when
 * the reader is at the bottom.
 */
export function ChatLog<T extends { id: number | string; at: string }>(p: ChatLogProps<T>) {
  const { rows, more, older, fullNote } = p;
  const box = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const [far, setFar] = useState(false);
  const [seenAt, setSeenAt] = useState("");
  const [flash, setFlash] = useState<number | string | null>(null);
  const [opened, setOpened] = useState<ReadonlySet<number | string>>(new Set());
  const keep = useRef<number | null>(null);
  const firstId = rows[0]?.id;
  const lastId = rows.at(-1)?.id;
  const lastAt = rows.at(-1)?.at ?? "";
  const unseen = seenAt ? rows.filter((r) => r.at > seenAt).length : 0;

  const toBottom = (smooth: boolean) => { const el = box.current; el?.scrollTo({ top: el.scrollHeight, behavior: smooth && !reduced() ? "smooth" : "auto" }); };
  // Older rows went in on top: hold the place the reader was at. New rows at the bottom: follow them only when already there.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (keep.current !== null) { el.scrollTop = el.scrollHeight - keep.current; keep.current = null; return; }
    if (stuck.current) { toBottom(false); setSeenAt(lastAt); }
  }, [firstId, lastId]); // only when the ends of the list change, not on every scroll
  const loadOlder = () => { const el = box.current; if (el) keep.current = el.scrollHeight - el.scrollTop; p.onOlder(); };
  useEffect(() => {
    const t = top.current;
    if (!t || !more || fullNote || typeof IntersectionObserver !== "function") return;
    const io = new IntersectionObserver((e) => { if (e[0]?.isIntersecting && !older) loadOlder(); }, { root: box.current, rootMargin: "200px 0px 0px 0px" });
    io.observe(t);
    return () => io.disconnect();
  }, [more, fullNote, older, firstId]);
  const onScroll = () => {
    const el = box.current;
    if (!el) return;
    stuck.current = nearBottom(el, STICK_PX);
    setFar(!nearBottom(el));
    if (stuck.current) setSeenAt(lastAt);
  };

  const days = groupRuns(rows, p.now, p.senderOf).map((day) => ({ ...day, rows: foldNotices(day.rows, p.noticeOf ?? (() => null), opened) }));
  const jumpTo = (id: number | string) => {
    // a folded message is shown by the row that stands for it
    const shown = days.flatMap((d) => d.rows).find((r) => !r.open && r.ids.includes(id))?.msg.id ?? id;
    const el = document.getElementById(msgDomId(shown));
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: reduced() ? "auto" : "smooth" });
    setFlash(shown);
    setTimeout(() => setFlash((f) => (f === shown ? null : f)), FLASH_MS);
  };
  const toggle = (row: FoldedRow<T>) => setOpened((s) => {
    const next = new Set(s);
    for (const id of row.ids) if (row.open) next.delete(id); else next.add(id);
    return next;
  });
  const foldButton = (row: FoldedRow<T>) => row.count > 1 && (
    <button type="button" aria-expanded={row.open} onClick={() => toggle(row)}
      className="focus-ring inline-flex min-h-7 items-center rounded-full border bg-background px-2.5 text-xs text-muted-foreground tabular-nums hover:bg-accent max-sm:min-h-11">
      {row.open ? SAY().hide : SAY().show(row.count)}
    </button>
  );

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={box} onScroll={onScroll} role="log" aria-label={p.label} aria-live="polite" tabIndex={0} className="focus-ring min-h-0 flex-1 overflow-x-hidden overflow-y-auto bg-muted/30">
        <div className={cn(CHAT_COLUMN, "flex min-h-full flex-col justify-end pb-3 max-sm:px-2")}>
          <div ref={top} aria-hidden className="h-px" />
          {fullNote ? <p className="py-2 text-center text-xs text-muted-foreground">{fullNote}</p>
            : more && <Button type="button" variant="ghost" size="sm" className="mx-auto my-2 max-sm:min-h-11" busy={older && "look"} disabled={older} onClick={loadOlder}>{older ? SAY().loading : SAY().older}</Button>}
          {days.map((day) => (
            <section key={day.key} aria-label={day.label} className="flex flex-col">
              <h3 className="sticky top-2 z-10 mx-auto mt-3 rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground shadow-sm">{day.label}</h3>
              <ul className="flex flex-col">
                {day.rows.map((r) => p.renderRow(r.msg, { tight: r.tight, tail: r.tail, flash: flash === r.msg.id, jumpTo, fold: foldButton(r) || null }))}
              </ul>
            </section>
          ))}
        </div>
      </div>
      {(far || unseen > 0) && (
        <button type="button" onClick={() => toBottom(true)} aria-label={SAY().jump(unseen)}
          className="focus-ring absolute right-3 bottom-3 flex size-11 items-center justify-center rounded-full border bg-background text-foreground shadow-md hover:bg-accent">
          <ChevronDown aria-hidden className="size-5" />
          {unseen > 0 && <span className="absolute -top-1.5 -right-1 min-w-5 rounded-full bg-primary px-1 text-center text-[11px] leading-5 text-primary-foreground tabular-nums">{unseen}</span>}
        </button>
      )}
    </div>
  );
}
