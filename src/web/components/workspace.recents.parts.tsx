import type { ReactNode, SyntheticEvent } from "react";
import { Check } from "lucide-react";
import { FOCUS, TITLE_MAX } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { chatName: "Chat name", region: "Selected chats", selected: (n: number) => `${n} selected`, archive: "Archive", del: "Delete for good", cancel: "Cancel" },
  { chatName: "Nama chat", region: "Chat terpilih", selected: (n) => `${fmtInt(n)} dipilih`, archive: "Arsipkan", del: "Hapus selamanya", cancel: "Tidak jadi" },
);

/** Multi-select state of one row: `mode` once anything is picked; `pick(true)` extends from the last pick (Shift). */
export interface Select { mode: boolean; on: boolean; pick: (range: boolean) => void }

/** True for the clicks that select instead of open: Shift, ⌘ or Ctrl. */
export const isSelectClick = (e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }): boolean => e.shiftKey || e.metaKey || e.ctrlKey;

/** The tick shown at the start of a row while selecting. */
export const SelectMark = ({ on }: { on: boolean }) => (
  <span aria-hidden className={cn("flex size-4 flex-none items-center justify-center rounded-sm border", on ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/60")}>
    {on && <Check className="size-3" />}
  </span>
);

/** The room every row keeps for its ⋮. */
export const ROW_ROOM = "pr-9 max-sm:pr-11";
/** The ⋮ of any row in the column: it lies over that room, so showing it on hover moves nothing (always shown on touch). */
export const ROW_MORE = `absolute top-1/2 right-1 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground aria-expanded:opacity-100 max-sm:right-0 max-sm:size-11 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/row:opacity-100 [@media(hover:hover)]:group-hover/row:opacity-100 ${FOCUS}`;

/** Keeps a ⋮ in sight with a pointer too (merge it after ROW_MORE with `cn`). */
export const ROW_MORE_SHOWN = "[@media(hover:hover)]:opacity-100";

/** After Esc out of a row's rename box: the focus goes to that row's ⋮ button. */
const focusRowMenu = (title: string) => requestAnimationFrame(() => [...document.querySelectorAll<HTMLElement>("[data-row-menu]")].find((b) => b.dataset.rowMenu === title)?.focus());

/** Takes the new name, or null when nothing changed. */
export type RenameDone = (name: string | null) => void;

/**
 * A row's name line, and while `onDone` is given the name box over it: the name stays underneath, unseen, so the row and the
 * list keep their height. Enter or blur saves, Esc cancels. Nothing done in the box reaches the row, which must not be a link or button meanwhile.
 */
export function RenameLine({ title, onDone, children }: { title: string; onDone?: RenameDone; children: ReactNode }) {
  if (!onDone) return children;
  const done = (el: HTMLInputElement, save: boolean) => {
    const name = el.value.trim().slice(0, TITLE_MAX);
    onDone(save && name && name !== title ? name : null);
  };
  const stop = (e: SyntheticEvent) => e.stopPropagation();
  return (
    <span className="relative flex min-w-0 flex-1">
      <span aria-hidden className="invisible flex min-w-0 flex-1 items-center gap-1.5">{children}</span>
      <input autoFocus aria-label={SAY().chatName} defaultValue={title} maxLength={TITLE_MAX} onFocus={(e) => e.currentTarget.select()} onBlur={(e) => done(e.currentTarget, true)}
        onClick={stop} onContextMenu={stop}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") done(e.currentTarget, true); else if (e.key === "Escape") { e.preventDefault(); done(e.currentTarget, false); focusRowMenu(title); } }}
        className="absolute inset-x-0 top-1/2 h-6 w-full -translate-y-1/2 rounded-md border bg-background px-1 text-sm text-foreground outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30" />
    </span>
  );
}

/** Sticks to the bottom of the list while chats are picked: the count, Archive, Delete for good (off with the reason in `block`) and Cancel. */
export function SelectionBar({ count, onArchive, onDelete, onCancel, block }: { count: number; onArchive: () => void; onDelete: () => void; onCancel: () => void; block?: string | null }) {
  const t = SAY();
  return (
    <div role="region" aria-label={t.region} className="sticky bottom-0 -mx-2 mt-2 flex flex-wrap items-center gap-1 border-t bg-background px-2 py-1.5">
      <span role="status" className="min-w-0 flex-1 whitespace-nowrap text-sm">{t.selected(count)}</span>
      <button type="button" onClick={onArchive} className={`inline-flex h-8 flex-none items-center rounded-md px-2 text-sm hover:bg-accent max-sm:h-11 ${FOCUS}`}>{t.archive}</button>
      <button type="button" disabled={!!block} title={block ?? undefined} onClick={onDelete} className={`inline-flex h-8 flex-none items-center rounded-md px-2 text-sm font-medium text-tone-danger-fg hover:bg-accent disabled:opacity-50 max-sm:h-11 ${FOCUS}`}>{t.del}</button>
      <button type="button" onClick={onCancel} className={`inline-flex h-8 flex-none items-center rounded-md px-2 text-sm hover:bg-accent max-sm:h-11 ${FOCUS}`}>{t.cancel}</button>
      {block && <p className="basis-full text-xs text-muted-foreground">{block}</p>}
    </div>
  );
}
