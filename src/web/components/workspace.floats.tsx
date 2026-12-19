import { useCallback, useState } from "react";
import { Bell, LayoutList, NotebookPen, Timer } from "lucide-react";
import { JobsFloat, jobsLabel } from "@/components/jobs.float.tsx";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { NotesFloat, notesLabel } from "@/components/notes.float.tsx";
import { RemindersFloat, remindersLabel } from "@/components/reminders.float.tsx";
import { MENU_ITEM } from "@/components/reminder.snooze.menu.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { TriggerBadge } from "@/components/workspace.float.shell.tsx";
import { badgeText, type FloatName } from "@/lib/workspace.floats.ts";
import { toggleFloat, useFloatBadges, type FloatBadges } from "@/lib/workspace.floats.use.ts";

const TRIGGER = "relative inline-flex size-touch flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-ring aria-expanded:bg-accent aria-expanded:text-foreground";

/** The phone menu's name: everything its badge stands for, in words. */
export function panelsLabel(b: FloatBadges): string {
  const parts = [b.notes ? `${b.notes} notes changed` : "", b.due ? `${b.due} reminders due` : "", b.jobs.running ? `${b.jobs.running} jobs running` : "", b.jobs.failed ? "a job run failed" : ""].filter(Boolean);
  return parts.length ? `Notes, reminders and jobs: ${parts.join(", ")}` : "Notes, reminders and jobs";
}

/** Below 640 px the three triggers do not fit the header: one button opens a menu of the panels, its badge the sum. */
export function PanelsMenu({ badges }: { badges: FloatBadges }) {
  const total = badges.notes + badges.due + badges.jobs.running;
  const item = (name: FloatName, Icon: typeof Bell, label: string, count: number, failed = false) => (
    <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, () => toggleFloat(name))}>
      <Icon aria-hidden className="size-4" /><span className="flex-1">{label}</span>
      {failed && <span className="text-xs text-tone-danger-fg">Failed run</span>}
      {count > 0 && <span className="text-xs text-muted-foreground tabular-nums">{badgeText(count)}</span>}
    </button>
  );
  return (
    <span className="sm:hidden">
      <Popover label="Panels" align="end" trigger={(t) => (
        <button type="button" aria-label={panelsLabel(badges)} className={TRIGGER} {...t}>
          <LayoutList aria-hidden className="size-4" /><TriggerBadge count={total} tone={badges.due ? "warning" : "neutral"} danger={badges.jobs.failed} />
        </button>
      )}>
        <div role="menu" aria-label="Panels" className="flex w-56 flex-col py-1">
          {item("notes", NotebookPen, notesLabel(0), badges.notes)}
          {item("reminders", Bell, remindersLabel(0), badges.due)}
          {item("jobs", Timer, jobsLabel({ running: 0, failed: false }), badges.jobs.running, badges.jobs.failed)}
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
