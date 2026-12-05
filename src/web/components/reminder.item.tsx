import type { MouseEvent } from "react";
import { AlarmClock, Check, Ellipsis, Pencil } from "lucide-react";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { AuthorChip, DueChip, LockTip, OWNER_ONLY, ScopeChip } from "@/components/reminder.chips.tsx";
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

const ICON_BTN = "max-sm:size-11";

/** Round checkbox that completes (or reopens) a reminder; locked on a read-only dashboard. */
function CompleteBox({ r, canWrite, onComplete }: Pick<RowProps, "r" | "canWrite" | "onComplete">) {
  const done = r.status === "done";
  const label = `${done ? "Reopen" : "Complete"}: ${r.text}`;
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
  return (
    <li data-reminder={r.id} data-selected={selected || undefined} tabIndex={active ? 0 : -1}
      onClick={(e) => onClick(e, r)}
      className={cn("group relative flex items-start gap-3 rounded-lg px-3 py-2.5 outline-hidden select-none hover:bg-surface-hover focus-visible:ring-[3px] focus-visible:ring-ring/50",
        selected && "bg-primary/[0.06] ring-1 ring-primary/40 hover:bg-primary/10 dark:bg-primary/10")}>
      <CompleteBox r={r} canWrite={canWrite} onComplete={onComplete} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        {selected && <span className="sr-only">Selected.</span>}
        <p className={cn("text-sm", expanded ? "break-words whitespace-pre-wrap" : "truncate", done && "text-muted-foreground line-through decoration-muted-foreground/50")} title={expanded ? undefined : r.text}>{r.text}</p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <DueChip r={r} now={now} />
          <ScopeChip r={r} />
          <AuthorChip a={author} />
          {author.kind === "owner" && <LockTip text={OWNER_ONLY} />}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100 motion-safe:transition-opacity" onClick={(e) => e.stopPropagation()}>
        {!canWrite ? <LockTip text={READ_ONLY_REASON} /> : <>
          {!done && <SnoozeMenu label={`Snooze ${r.id}`} onPick={(at, label) => onSnooze(r, at, label)}
            trigger={(t) => <Button size="icon-sm" variant="ghost" aria-label={`Snooze: ${r.text}`} title="Snooze" className={ICON_BTN} {...t}><AlarmClock aria-hidden /></Button>} />}
          <Button size="icon-sm" variant="ghost" aria-label={`Edit: ${r.text}`} title="Edit (e)" className="max-sm:hidden" onClick={() => onAct("edit", r)}><Pencil aria-hidden /></Button>
        </>}
        <Popover label="Reminder actions" align="end"
          trigger={(t) => <Button size="icon-sm" variant="ghost" aria-label={`More actions: ${r.text}`} className={ICON_BTN} {...t}><Ellipsis aria-hidden /></Button>}>
          <div role="menu" className="flex w-48 flex-col py-1">
            {canWrite && item("edit", "Edit")}
            {item("select", selected ? "Unselect" : "Select")}
            {item("copy", "Copy text")}
            {item("history", "History")}
            {canWrite && item("delete", "Delete", true)}
          </div>
        </Popover>
      </div>
    </li>
  );
}
