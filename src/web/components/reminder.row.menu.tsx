import { Ellipsis } from "lucide-react";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import type { Reminder } from "@/lib/reminders.client.ts";

const ITEM = "flex min-h-11 w-full items-center px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-9";

export type ReminderAction = "edit" | "snooze" | "toggle" | "delete" | "history";

/** The "More actions" menu of one reminder; a reader (read-only dashboard) only gets History. */
export function ReminderRowMenu({ r, canWrite, onAct }: { r: Reminder; canWrite: boolean; onAct: (a: ReminderAction, r: Reminder) => void }) {
  const item = (a: ReminderAction, label: string, danger?: boolean) => (
    <button key={a} type="button" role="menuitem" className={cn(ITEM, danger && "border-t text-tone-danger-fg")} onClick={(e) => closeMenu(e, () => onAct(a, r))}>{label}</button>
  );
  return (
    <Popover label="Reminder actions" align="end"
      trigger={(t) => <Button size="icon-sm" variant="ghost" aria-label={`More actions for reminder ${r.id}`} className="max-sm:size-11" {...t}><Ellipsis aria-hidden /></Button>}>
      <div role="menu" className="flex w-48 flex-col py-1">
        {canWrite && item("edit", "Edit")}
        {canWrite && r.status !== "done" && item("snooze", "Snooze")}
        {canWrite && item("toggle", r.status === "done" ? "Reopen" : "Mark done")}
        {item("history", "History")}
        {canWrite && item("delete", "Delete", true)}
      </div>
    </Popover>
  );
}
