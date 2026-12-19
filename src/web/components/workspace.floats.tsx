import { useCallback, useState } from "react";
import { Bell, LayoutList, NotebookPen, Timer } from "lucide-react";
import { JobsFloat } from "@/components/jobs.float.tsx";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { NotesFloat } from "@/components/notes.float.tsx";
import { RemindersFloat } from "@/components/reminders.float.tsx";
import { MENU_ITEM } from "@/components/reminder.snooze.menu.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { ICON_BTN } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { badgeText, jobsMark, jobsWords, notesMark, notesWords, remindersMark, remindersWords, type BadgeMark, type FloatName } from "@/lib/workspace.floats.ts";
import { toggleFloat, useFloatBadges, type FloatBadges } from "@/lib/workspace.floats.use.ts";

const TONE: Record<NonNullable<BadgeMark>["tone"], string> = {
  neutral: "bg-muted-foreground text-background",
  warning: "bg-tone-warning text-white dark:text-background",
  danger: "bg-tone-danger text-white",
};

/** A trigger's badge: a 16 px pill pinned to the button's corner (absolute, so the icon never moves), tabular numbers. */
export function HeaderBadge({ mark }: { mark: BadgeMark }) {
  if (!mark) return null;
  return <span aria-hidden data-badge={mark.tone} className={cn("pointer-events-none absolute -top-1 -right-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[11px] leading-none font-semibold tabular-nums ring-2 ring-background", TONE[mark.tone])}>{mark.text}</span>;
}

/** The phone menu's sum: notes changed, reminders open, jobs running. */
export const panelsTotal = (b: FloatBadges): number => b.notes + b.open + b.jobs.running;

/** The phone menu's badge: the sum, amber when a reminder is due; with nothing to count, a red "!" for a failed run. */
export function panelsMark(b: FloatBadges): BadgeMark {
  const total = panelsTotal(b);
  if (total > 0) return { text: badgeText(total), tone: b.due > 0 ? "warning" : "neutral" };
  return b.jobs.failed ? { text: "!", tone: "danger" } : null;
}

/** The phone menu's name and tooltip: each panel's totals in words. */
export const panelsLabel = (b: FloatBadges): string => [notesWords(b.notes), remindersWords(b), jobsWords(b.jobs)].join("; ");

/** Below 640 px the three triggers do not fit the header: one button opens a menu of the panels, its badge the sum. */
export function PanelsMenu({ badges }: { badges: FloatBadges }) {
  const item = (name: FloatName, Icon: typeof Bell, label: string, words: string, mark: BadgeMark) => (
    <button type="button" role="menuitem" aria-label={words} className={MENU_ITEM} onClick={(e) => closeMenu(e, () => toggleFloat(name))}>
      <Icon aria-hidden className="size-4" /><span className="flex-1">{label}</span>
      {mark && <span aria-hidden data-badge={mark.tone} className={cn("inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[11px] leading-none font-semibold tabular-nums", TONE[mark.tone])}>{mark.text}</span>}
    </button>
  );
  const label = panelsLabel(badges);
  return (
    <span className="sm:hidden">
      <Popover label="Panels" align="end" trigger={(t) => (
        <Tooltip side="bottom" content={label}>
          <button type="button" aria-label={label} className={cn(ICON_BTN, "relative")} {...t}>
            <LayoutList aria-hidden className="size-4" /><HeaderBadge mark={panelsMark(badges)} />
          </button>
        </Tooltip>
      )}>
        <div role="menu" aria-label="Panels" className="flex w-56 flex-col py-1">
          {item("notes", NotebookPen, "Notes", notesWords(badges.notes), notesMark(badges.notes))}
          {item("reminders", Bell, "Reminders", remindersWords(badges), remindersMark(badges))}
          {item("jobs", Timer, "Jobs", jobsWords(badges.jobs), jobsMark(badges.jobs))}
        </div>
      </Popover>
    </span>
  );
}

/** Notes, Reminders and Jobs in the Workspace header, each with its badge; read once here so the phone menu shares the counts. */
export function WorkspaceFloats() {
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const { badges, jobs, tick } = useFloatBadges(version);
  return (
    <>
      <NotesFloat badge={badges.notes} />
      <RemindersFloat due={badges.due} tick={tick} refresh={refresh} />
      <JobsFloat badge={badges.jobs} data={jobs} refresh={refresh} />
      <PanelsMenu badges={badges} />
    </>
  );
}
