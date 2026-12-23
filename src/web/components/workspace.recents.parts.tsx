import { Archive, Check, EllipsisVertical, ListChecks, Pencil, Trash2 } from "lucide-react";
import { closeMenu, FOCUS, MENU_ITEM, TITLE_MAX } from "@/components/workspace.header.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";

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

/** Inline name box: Enter or blur saves, Esc cancels. `onDone` gets the new name, or null when nothing changed. */
/** After Esc out of a row's rename box: the focus goes to that row's ⋮ button, drawn again in the next frame. */
const focusRowMenu = (title: string) => requestAnimationFrame(() => [...document.querySelectorAll<HTMLElement>('[aria-haspopup="menu"]')].find((b) => b.getAttribute("aria-label") === `More for ${title}`)?.focus());

export function RenameField({ title, onDone }: { title: string; onDone: (name: string | null) => void }) {
  const done = (el: HTMLInputElement, save: boolean) => {
    const name = el.value.trim().slice(0, TITLE_MAX);
    onDone(save && name && name !== title ? name : null);
  };
  return (
    <li className="px-0.5">
      <input autoFocus aria-label="Chat name" defaultValue={title} maxLength={TITLE_MAX} onFocus={(e) => e.currentTarget.select()} onBlur={(e) => done(e.currentTarget, true)}
        onKeyDown={(e) => { if (e.key === "Enter") done(e.currentTarget, true); else if (e.key === "Escape") { e.preventDefault(); done(e.currentTarget, false); focusRowMenu(title); } }}
        className="h-8 w-full rounded-md border bg-background px-2 text-sm outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 max-sm:h-11" />
    </li>
  );
}

/** The ⋮ button of a row and its menu: Rename, Select (the keyboard and touch way into multi-select), Archive, Delete (disabled, with the reason, while `block` is set). */
export function RowMenu({ title, onRename, onSelect, onArchive, onDelete, block }: { title: string; onRename: () => void; onSelect: () => void; onArchive: () => void; onDelete: () => void; block?: string | null }) {
  return (
    <Popover align="end" label={`Actions for ${title}`} trigger={(p) => (
      <button type="button" aria-haspopup="menu" aria-label={`More for ${title}`} {...p}
        className={`absolute top-1/2 right-1 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground aria-expanded:opacity-100 max-sm:size-11 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/row:opacity-100 [@media(hover:hover)]:group-hover/row:opacity-100 ${FOCUS}`}>
        <EllipsisVertical aria-hidden className="size-3.5" />
      </button>
    )}>
      <div role="menu" aria-label="Chat actions" className="py-1">
        <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, onRename)}><Pencil aria-hidden className="size-4 text-muted-foreground" />Rename</button>
        <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, onSelect)}><ListChecks aria-hidden className="size-4 text-muted-foreground" />Select</button>
        <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, onArchive)}><Archive aria-hidden className="size-4 text-muted-foreground" />Archive</button>
        <button type="button" role="menuitem" disabled={!!block} title={block ?? undefined} className={`${MENU_ITEM} text-tone-danger-fg disabled:opacity-60`} onClick={(e) => closeMenu(e, onDelete)}>
          <Trash2 aria-hidden className="size-4 flex-none" /><span className="min-w-0"><span className="block">Delete</span>{block && <span className="block text-xs whitespace-normal text-muted-foreground">{block}</span>}</span>
        </button>
      </div>
    </Popover>
  );
}

/** Sticks to the bottom of the list while chats are picked: the count, Archive selected, Delete selected (off with the reason in `block`) and Cancel. */
export function SelectionBar({ count, onArchive, onDelete, onCancel, block }: { count: number; onArchive: () => void; onDelete: () => void; onCancel: () => void; block?: string | null }) {
  return (
    <div role="region" aria-label="Selected chats" className="sticky bottom-0 -mx-2 mt-2 flex flex-wrap items-center gap-1 border-t bg-background px-2 py-1.5">
      <span role="status" className="min-w-0 flex-1 whitespace-nowrap text-sm">{count} selected</span>
      <button type="button" onClick={onArchive} className={`inline-flex h-8 flex-none items-center rounded-md px-2 text-sm hover:bg-accent max-sm:h-11 ${FOCUS}`}>Archive</button>
      <button type="button" disabled={!!block} title={block ?? undefined} onClick={onDelete} className={`inline-flex h-8 flex-none items-center rounded-md px-2 text-sm font-medium text-tone-danger-fg hover:bg-accent disabled:opacity-50 max-sm:h-11 ${FOCUS}`}>Delete</button>
      <button type="button" onClick={onCancel} className={`inline-flex h-8 flex-none items-center rounded-md px-2 text-sm hover:bg-accent max-sm:h-11 ${FOCUS}`}>Cancel</button>
      {block && <p className="basis-full text-xs text-muted-foreground">{block}</p>}
    </div>
  );
}
