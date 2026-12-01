import { BellRing, CircleCheck, Clock, Globe } from "lucide-react";
import { type Column } from "@/components/data.table.tsx";
import { ReminderRowMenu, type ReminderAction } from "@/components/reminder.row.menu.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { useNow } from "@/lib/now.ts";
import { fmtDue, fmtDueExact, isDueNow, scopeLabel, whoLabel, type Reminder } from "@/lib/reminders.client.ts";

export const DUE_NOW_LABEL = "Due now";

function DueCell({ r }: { r: Reminder }) {
  const now = useNow();
  return (
    <span className="flex flex-col items-start gap-1">
      <time dateTime={r.due} title={fmtDueExact(r.due)} className="whitespace-nowrap tabular-nums">{fmtDue(r.due, now)}</time>
      {isDueNow(r, now) && <ToneBadge tone="warning" icon={BellRing}>{DUE_NOW_LABEL}</ToneBadge>}
    </span>
  );
}

const STATUS_TEXT = { open: "Open", snoozed: "Snoozed", done: "Done", deleted: "Deleted" } as const;

/** Columns of the reminders table; `onAct` and `canWrite` feed the row menu. */
export function reminderColumns(canWrite: boolean, onAct: (a: ReminderAction, r: Reminder) => void): Column<Reminder>[] {
  return [
    { id: "text", header: "Reminder", primary: true, fill: true, hideable: false, cell: (r) => <span title={r.text} className="block whitespace-normal break-words">{r.text}</span> },
    { id: "due", header: "Due", width: "w-36", cell: (r) => <DueCell r={r} /> },
    { id: "scope", header: "Scope", hideBelow: "sm", cell: (r) => (
      <span title={r.project} className="inline-flex max-w-40 items-center gap-1.5 truncate">{r.scope === "global" && <Globe aria-hidden className="size-3.5 shrink-0" />}{scopeLabel(r)}</span>
    ) },
    { id: "author", header: "Author", hideBelow: "md", cell: (r) => whoLabel(r.author) },
    { id: "status", header: "Status", cell: (r) => (
      <ToneBadge tone={r.status === "done" ? "success" : "neutral"} icon={r.status === "done" ? CircleCheck : Clock}>{STATUS_TEXT[r.status]}</ToneBadge>
    ) },
    { id: "actions", header: <span className="sr-only">Actions</span>, align: "right", width: "w-14", hideable: false, cell: (r) => <ReminderRowMenu r={r} canWrite={canWrite} onAct={onAct} /> },
  ];
}
