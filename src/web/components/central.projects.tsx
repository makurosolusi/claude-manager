import { CircleHelp, FolderGit2 } from "lucide-react";
import { ProjectName } from "@/components/name.mark.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { notChecked } from "@/components/workspace.team.tsx";
import { PROJECT_STATES, projectState, type ProjectState } from "@/lib/central.overview.ts";
import { fmtInt } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { useManagersUnread } from "@/lib/managers.list.store.ts";
import type { RowStatus } from "@/lib/managers.status.ts";
import type { CentralProject } from "../../host/host.types.ts";
import type { NeedItem } from "../../needs/needs.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { words } from "../../lang/lang.ts";

// Projects at a glance on Central's page (#490): what needs him first, a row opens that project's manager.

const SAY = words(
  {
    projects: "Projects", noManager: "No manager yet",
    tasks: (n: number) => (n === 1 ? "1 open task" : `${n} open tasks`), more: (n: number) => (n === 1 ? "1 more project not shown" : `${n} more projects not shown`),
    state: { stuck: "Stuck", needs_you: "Needs you", working: "Working", idle: "Idle", off: "Off" },
  },
  {
    projects: "Projects", noManager: "Belum ada manager",
    tasks: (n) => `${fmtInt(n)} tugas terbuka`, more: (n) => `${fmtInt(n)} proyek lain tidak ditampilkan`,
    state: { stuck: "Macet", needs_you: "Menunggu Anda", working: "Bekerja", idle: "Menganggur", off: "Mati" },
  },
);

const LOOK: Record<ProjectState, Pick<RowStatus, "key" | "tone">> = {
  stuck: { key: "stuck", tone: "danger" }, needs_you: { key: "needs_you", tone: "warning" }, working: { key: "working", tone: "info" },
  idle: { key: "idle", tone: "success" }, off: { key: "stopped", tone: "neutral" },
};

const ROW = "flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left sm:min-h-10";

interface Props {
  projects: readonly CentralProject[];
  /** Projects the answer left out. */
  more: number;
  rows: readonly ManagerRow[];
  needs: readonly NeedItem[];
  now: number;
  /** The answer is from an earlier visit: a state only it knows is not said as if it were so now. */
  unchecked?: boolean;
  onNavigate: () => void;
}

export function CentralProjects({ projects, more, rows, needs, now, unchecked, onNavigate }: Props) {
  const t = SAY();
  // Rows that were not read on this visit (held, or their read failed) say nothing about how a manager is now.
  const read = useManagersUnread() ? [] : rows;
  const list = projects
    .map((p) => ({ p, state: projectState(p, read, needs, now) }))
    .sort((a, b) => PROJECT_STATES.indexOf(a.state) - PROJECT_STATES.indexOf(b.state));
  const { visible, pager } = usePager(list, SHOW_MORE_WIDGET);
  if (!list.length && !more) return null;
  return (
    <section aria-label={t.projects} className="flex min-w-0 flex-col gap-1">
      <h2 className="flex items-center gap-1.5 px-2 text-sm font-semibold"><FolderGit2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />{t.projects}</h2>
      <ul className="flex min-w-0 flex-col">
        {visible.map(({ p, state }) => {
          const old = unchecked && state !== "off" && !read.some((r) => r.id === p.manager?.id);
          const body = (
            <>
              <span className="flex min-w-0 flex-1 flex-col">
                <ProjectName name={p.project} className="text-sm font-medium" />
                <span className="flex min-w-0 items-baseline gap-1 text-xs text-muted-foreground"><span className="truncate">{p.manager ? t.tasks(p.openTasks) : t.noManager}</span>{p.manager?.lastActivity && <span className="shrink-0">· <RelativeTime iso={p.manager.lastActivity} /></span>}</span>
              </span>
              <StatusPill status={old ? { ...LOOK.off, label: notChecked(), icon: CircleHelp } : { ...LOOK[state], label: t.state[state] }} />
            </>
          );
          return (
            <li key={p.cwd} className="min-w-0">
              {p.manager
                ? <a href={hashHref("/workspace", { chat: p.manager.id })} onClick={onNavigate} className={`${ROW} focus-ring hover:bg-surface-hover`}>{body}</a>
                : <div className={ROW}>{body}</div>}
            </li>
          );
        })}
      </ul>
      <Pager {...pager} label={t.projects} className="px-2" />
      {more > 0 && <p className="px-2 text-xs text-muted-foreground">{t.more(more)}</p>}
    </section>
  );
}
