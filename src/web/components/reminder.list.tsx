import { useEffect, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Check, ChevronRight, Clock, TriangleAlert } from "lucide-react";
import { ReminderItem, type RowAction } from "@/components/reminder.item.tsx";
import { cn } from "@/lib/cn.ts";
import type { Reminder } from "@/lib/reminders.client.ts";
import { authorOf, type Group } from "@/lib/reminders.view.ts";

interface Props {
  groups: Group[]; now: number; names: ReadonlyMap<string, string>; canWrite: boolean; selected: ReadonlySet<string>;
  /** Done starts collapsed under the open groups; on the Done view it is the only group and starts open. */
  doneOpen: boolean;
  onSelect: (id: string, how: "toggle" | "range" | "only") => void;
  onClearSelection: () => void;
  onComplete: (r: Reminder) => void;
  onSnooze: (r: Reminder, at: string, label: string) => void;
  onAct: (a: RowAction, r: Reminder) => void;
}

const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && !!t.closest("input,textarea,select,[contenteditable],[popover]");

/** Reminders grouped by time with a count per group and a collapsible Done; j/k move, x selects, e edits, Enter completes. */
export function ReminderList({ groups, now, names, canWrite, selected, doneOpen, onSelect, onClearSelection, onComplete, onSnooze, onAct }: Props) {
  const [showDone, setShowDone] = useState(doneOpen);
  const [active, setActive] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  useEffect(() => setShowDone(doneOpen), [doneOpen]);
  const visible = groups.flatMap((g) => (g.key !== "done" || showDone ? g.items : []));
  const activeId = visible.some((r) => r.id === active) ? active : visible[0]?.id ?? null;
  const byId = (id: string | null) => visible.find((r) => r.id === id);

  const focus = (id: string) => {
    setActive(id);
    document.querySelector<HTMLElement>(`[data-reminder="${CSS.escape(id)}"]`)?.focus();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    const cur = (e.target as HTMLElement).closest?.("[data-reminder]")?.getAttribute("data-reminder") ?? activeId;
    const at = visible.findIndex((r) => r.id === cur);
    const r = byId(cur);
    const step = e.key === "j" || e.key === "ArrowDown" ? 1 : e.key === "k" || e.key === "ArrowUp" ? -1 : 0;
    if (step && visible.length) {
      e.preventDefault();
      const next = visible[Math.max(0, Math.min(visible.length - 1, at + step))]!;
      focus(next.id);
      if (e.shiftKey) onSelect(next.id, "range");
    } else if (e.key === "x" && r) { e.preventDefault(); onSelect(r.id, "toggle"); }
    else if (e.key === "e" && r && canWrite) { e.preventDefault(); onAct("edit", r); }
    else if (e.key === "Enter" && r && canWrite && (e.target as HTMLElement).dataset.reminder) { e.preventDefault(); onComplete(r); }
    else if (e.key === "Escape" && selected.size) { e.preventDefault(); onClearSelection(); }
  };
  const onClick = (e: MouseEvent, r: Reminder) => {
    setActive(r.id);
    if (e.shiftKey) onSelect(r.id, "range");
    else if (e.metaKey || e.ctrlKey) onSelect(r.id, "toggle");
    else if (selected.size) onSelect(r.id, "toggle");
    else setExpanded((x) => (x === r.id ? null : r.id));
  };

  return (
    <div className="flex flex-col gap-5" onKeyDown={onKeyDown}>
      {groups.map((g) => {
        const isDone = g.key === "done";
        const head = `${g.label}, ${g.items.length}`;
        const list = (
          <ul aria-label={head} className="flex flex-col">
            {g.items.map((r) => (
              <ReminderItem key={r.id} r={r} now={now} author={authorOf(r.author, names)} canWrite={canWrite} selected={selected.has(r.id)} expanded={expanded === r.id}
                active={r.id === activeId} onClick={onClick} onComplete={onComplete} onSnooze={onSnooze} onAct={onAct} />
            ))}
          </ul>
        );
        return (
          <section key={g.key} aria-labelledby={`rg-${g.key}`} className="flex flex-col gap-1">
            {isDone ? (
              <button type="button" id={`rg-${g.key}`} aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}
                className="flex min-h-11 items-center gap-1.5 self-start rounded-md px-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase outline-hidden hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-8">
                <ChevronRight aria-hidden className={cn("size-4 motion-safe:transition-transform", showDone && "rotate-90")} />
                <Check aria-hidden className="size-3.5 shrink-0" />{g.label}<span className="rounded-full bg-muted px-1.5 tabular-nums">{g.items.length}</span>
              </button>
            ) : (
              <h2 id={`rg-${g.key}`} className={cn("flex items-center gap-1.5 px-2 text-xs font-semibold tracking-wide uppercase", g.key === "overdue" ? "text-tone-danger-fg" : "text-muted-foreground")}>
                {g.key === "overdue" ? <TriangleAlert aria-hidden className="size-3.5 shrink-0" /> : <Clock aria-hidden className="size-3.5 shrink-0" />}
                {g.label}<span className="rounded-full bg-muted px-1.5 text-muted-foreground tabular-nums">{g.items.length}</span>
              </h2>
            )}
            {(!isDone || showDone) && list}
          </section>
        );
      })}
    </div>
  );
}
