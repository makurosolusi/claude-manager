import type { MouseEvent } from "react";
import { AlarmClock, Check, Ellipsis, Pencil } from "lucide-react";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { AuthorChip, DueChip, LockTip, ownerOnly, ScopeChip } from "@/components/reminder.chips.tsx";
import { words } from "../../lang/lang.ts";
import { MENU_ITEM, SnoozeMenu } from "@/components/reminder.snooze.menu.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { READ_ONLY_REASON } from "@/lib/agent.write.ts";
import { cn } from "@/lib/cn.ts";
import type { Reminder } from "@/lib/reminders.client.ts";
import type { Author } from "@/lib/reminders.view.ts";

export type RowAction = "edit" | "delete" | "copy" | "history" | "select";
export interface RowProps {
  r: Reminder; now: number; author: Author; canWrite: boolean; selected: boolean; expanded: boolean; active: boolean;
  onClick: (e: MouseEvent, r: Reminder) => void;
  onComplete: (r: Reminder) => void;
  onSnooze: (r: Reminder, at: string, label: string) => void;
  onAct: (a: RowAction, r: Reminder) => void;
}

const SAY = words(
  {
    reopen: (text: string) => `Reopen: ${text}`, complete: (text: string) => `Complete: ${text}`, selected: "Selected.", snoozeId: (id: string) => `Snooze ${id}`, snoozeText: (text: string) => `Snooze: ${text}`, snooze: "Snooze",
    editText: (text: string) => `Edit: ${text}`, editKey: "Edit (e)", actions: "Reminder actions", more: (text: string) => `More actions: ${text}`,
    edit: "Edit", unselect: "Unselect", select: "Select", copy: "Copy text", history: "History", del: "Delete",
  },
  {
    reopen: (text) => `Buka lagi: ${text}`, complete: (text) => `Selesaikan: ${text}`, selected: "Dipilih.", snoozeId: (id) => `Tunda ${id}`, snoozeText: (text) => `Tunda: ${text}`, snooze: "Tunda",
    editText: (text) => `Edit: ${text}`, editKey: "Edit (e)", actions: "Tindakan pengingat", more: (text) => `Tindakan lain: ${text}`,
    edit: "Edit", unselect: "Batal pilih", select: "Pilih", copy: "Salin teks", history: "Riwayat", del: "Hapus",
  },
);
const ICON_BTN = "max-sm:size-11";

/** Round checkbox that completes (or reopens) a reminder; locked on a read-only dashboard. */
function CompleteBox({ r, canWrite, onComplete }: Pick<RowProps, "r" | "canWrite" | "onComplete">) {
  const done = r.status === "done";
  const label = done ? SAY().reopen(r.text) : SAY().complete(r.text);
  return (
    <button type="button" role="checkbox" aria-checked={done} aria-label={label} aria-disabled={!canWrite || undefined} title={canWrite ? label : READ_ONLY_REASON}
      onClick={(e) => { e.stopPropagation(); if (canWrite) onComplete(r); }}
      className="group/box -m-2 inline-flex size-9 shrink-0 items-center justify-center rounded-full outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:size-11 aria-disabled:cursor-not-allowed">
      <span className={cn("inline-flex size-5 items-center justify-center rounded-full border-2 motion-safe:transition-colors",
        done ? "border-tone-success bg-tone-success text-white dark:text-background" : "border-muted-foreground/50 text-transparent group-hover/box:border-tone-success group-hover/box:text-tone-success",
        !canWrite && "opacity-50")}>
        <Check aria-hidden className="size-3" strokeWidth={3} />
      </span>
    </button>
  );
}

/** One reminder: checkbox, the text (one line, all of it when expanded), chips, and Snooze / Edit / ⋯ on hover or focus. */
export function ReminderItem({ r, now, author, canWrite, selected, expanded, active, onClick, onComplete, onSnooze, onAct }: RowProps) {
  const done = r.status === "done";
  const item = (a: RowAction, label: string, danger?: boolean) => (
    <button key={a} type="button" role="menuitem" className={cn(MENU_ITEM, danger && "border-t text-tone-danger-fg")} onClick={(e) => closeMenu(e, () => onAct(a, r))}>{label}</button>
  );
  const t = SAY();
  return (
    <li data-reminder={r.id} data-selected={selected || undefined} tabIndex={active ? 0 : -1}
      onClick={(e) => onClick(e, r)}
      className={cn("group relative flex items-start gap-3 rounded-lg px-3 py-2.5 outline-hidden select-none hover:bg-surface-hover focus-visible:ring-[3px] focus-visible:ring-ring/50",
        selected && "bg-primary/[0.06] ring-1 ring-primary/40 hover:bg-primary/10 dark:bg-primary/10")}>
      <CompleteBox r={r} canWrite={canWrite} onComplete={onComplete} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        {selected && <span className="sr-only">{t.selected}</span>}
        <p className={cn("text-sm", expanded ? "break-words whitespace-pre-wrap" : "truncate", done && "text-muted-foreground line-through decoration-muted-foreground/50")} title={expanded ? undefined : r.text}>{r.text}</p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <DueChip r={r} now={now} />
          <ScopeChip r={r} />
          <AuthorChip a={author} />
          {author.kind === "owner" && <LockTip text={ownerOnly()} />}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100 motion-safe:transition-opacity" onClick={(e) => e.stopPropagation()}>
        {!canWrite ? <LockTip text={READ_ONLY_REASON} /> : <>
          {!done && <SnoozeMenu label={t.snoozeId(r.id)} onPick={(at, label) => onSnooze(r, at, label)}
            trigger={(menu) => <Button size="icon-sm" variant="ghost" aria-label={t.snoozeText(r.text)} title={t.snooze} className={ICON_BTN} {...menu}><AlarmClock aria-hidden /></Button>} />}
          <Button size="icon-sm" variant="ghost" aria-label={t.editText(r.text)} title={t.editKey} className="max-sm:hidden" onClick={() => onAct("edit", r)}><Pencil aria-hidden /></Button>
        </>}
        <Popover label={t.actions} align="end"
          trigger={(menu) => <Button size="icon-sm" variant="ghost" aria-label={t.more(r.text)} className={ICON_BTN} {...menu}><Ellipsis aria-hidden /></Button>}>
          <div role="menu" className="flex w-48 flex-col py-1">
            {canWrite && item("edit", t.edit)}
            {item("select", selected ? t.unselect : t.select)}
            {item("copy", t.copy)}
            {item("history", t.history)}
            {canWrite && item("delete", t.del, true)}
          </div>
        </Popover>
      </div>
    </li>
  );
}
