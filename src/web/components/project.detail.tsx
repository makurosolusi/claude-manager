import { EyeOff, FolderOpen, History, MessageSquare } from "lucide-react";
import type { Overview, Page, ProjectRow, SessionRow } from "../../server/dashboard.types.ts";
import type { JobListResponse } from "../../server/jobs.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { CopyButton } from "@/components/agent.copy.tsx";
import { CostChart, CostLegend, pivotCostByDay } from "@/components/cost.chart.tsx";
import { JobList, Lines, MemoryLine, ModelList, Note, PeopleList, Section, SessionList } from "@/components/project.detail.sections.tsx";
import { Activity, CacheBadge } from "@/components/project.card.tsx";
import { Sheet } from "@/components/job.sheet.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { cacheHitRate, fmtInt, fmtUsd } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { JOBS_PATH } from "@/lib/jobs.client.ts";
import { projectLinks, projectName, UNKNOWN_PROJECT } from "@/lib/projects.view.ts";

/** Sessions listed in the panel, most expensive first. */
const TOP_SESSIONS = 5;
/** Models listed in the panel. */
const TOP_MODELS = 6;
const LINK_BTN = "inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-sm font-medium outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11";

interface Props {
  /** The project to show; null closes the panel. */
  row: ProjectRow | null;
  /** True while the URL names a project the loaded list does not have. */
  missing: boolean;
  /** The list holds only the top projects by cost, so a missing one may simply be below the cut. */
  truncated: boolean;
  /** Named agents that worked here; undefined while they load. */
  agents: string[] | undefined;
  since: string;
  range?: string;
  now: number;
  managers: ManagerRow[];
  memory: { key: string; notes: number } | undefined;
  tick: number;
  /** Hide this project; absent in read-only mode. */
  onHide?: () => void;
  onClose: () => void;
}

function Body({ row: r, since, range, now, managers, memory, agents, tick, onHide }: Omit<Props, "row" | "missing" | "truncated" | "onClose"> & { row: ProjectRow }) {
  const scope = { since, project: r.project };
  const ov = useApi<Overview>("/api/overview", scope, tick);
  const ss = useApi<Page<SessionRow>>("/api/sessions", { ...scope, sort: "cost", dir: "desc", pageSize: TOP_SESSIONS }, tick);
  const jobs = useApi<JobListResponse>(JOBS_PATH, { project: r.project }, tick);
  const links = projectLinks(r.project, managers, range, memory?.key);
  const today = new Date(now).toISOString().slice(0, 10);
  const startDay = ov.data ? ov.data.byDayModel.reduce((m, d) => (d.day < m ? d.day : m), Date.parse(since) > 0 ? since.slice(0, 10) : today) : today;
  const chart = ov.data && pivotCostByDay(ov.data.byDayModel, startDay, today);
  const fail = (what: string, e: Error) => <Note alert>{couldnt(what, e.message)}</Note>;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 py-4 sm:px-6">
      <div className="flex flex-col gap-2">
        <div className="flex min-w-0 items-center gap-2 rounded-md border bg-muted/30 px-3 py-2">
          <span className="min-w-0 flex-1 truncate font-mono text-xs" title={r.path_display}>{r.path_display}</span>
          <CopyButton text={r.project} label={`Copy path of ${r.name}`} />
        </div>
        <div className="flex flex-wrap gap-2">
          <a href={links.workspace} className={LINK_BTN}><FolderOpen aria-hidden className="size-4" />Open in Workspace</a>
          <a href={links.chat} className={LINK_BTN}><MessageSquare aria-hidden className="size-4" />{managers.length ? "Open manager chat" : "Chat with a manager"}</a>
          <a href={links.sessions} className={LINK_BTN}><History aria-hidden className="size-4" />All sessions</a>
          {onHide && <Button variant="ghost" className="max-sm:min-h-11" onClick={onHide}><EyeOff aria-hidden />Hide</Button>}
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[["Cost (est.)", fmtUsd(r.cost_usd)], ["Requests", fmtInt(r.requests)], ["Sessions", fmtInt(r.sessions)]].map(([k, v]) => (
          <div key={k} className="flex flex-col gap-0.5 rounded-md border p-2.5"><dt className="text-xs text-muted-foreground">{k}</dt><dd className="text-lg font-semibold tabular-nums">{v}</dd></div>
        ))}
        <div className="flex flex-col gap-1 rounded-md border p-2.5"><dt className="text-xs text-muted-foreground">Status</dt><dd className="flex flex-wrap items-center gap-2"><Activity lastTs={r.last_ts} now={now} /><CacheBadge ratio={cacheHitRate(r)} /></dd></div>
      </dl>

      <Section title="Spend per day (est.)" action={chart && <CostLegend series={chart.series} />}>
        {ov.error ? fail("load this project's spend", ov.error) : chart ? <CostChart series={chart.series} points={chart.points} models={chart.models} /> : <Lines n={1} />}
        {ov.data && <p className="text-xs text-muted-foreground tabular-nums">{fmtInt(ov.data.total.requests)} requests · {fmtInt(ov.data.total.sessions)} sessions in this period</p>}
      </Section>

      <Section title="Models">{ov.error ? null : ov.data ? <ModelList models={ov.data.byModel.slice(0, TOP_MODELS)} /> : <Lines />}</Section>

      <Section title="Top sessions" action={<a href={links.sessions} className="text-xs text-muted-foreground underline-offset-2 hover:underline">View all</a>}>
        {ss.error ? fail("load the sessions", ss.error) : ss.data ? <SessionList sessions={ss.data.items} /> : <Lines />}
      </Section>

      <Section title="Managers and agents">{agents ? <PeopleList managers={managers} agents={agents} root={r.project} /> : <Lines n={2} />}</Section>

      <Section title="Memory"><MemoryLine notes={memory?.notes ?? null} href={links.memory} /></Section>

      <Section title="Jobs" action={<a href={hashHref("/jobs")} className="text-xs text-muted-foreground underline-offset-2 hover:underline">All jobs</a>}>
        {jobs.error ? fail("load the jobs", jobs.error) : jobs.data ? <JobList jobs={jobs.data.items.filter((j) => j.project === r.project)} /> : <Lines n={1} />}
      </Section>
    </div>
  );
}

/** What the panel says for sessions that ran without a working directory: there is no folder to query or act on. */
function NoFolder({ row: r }: { row: ProjectRow }) {
  return (
    <div className="flex flex-col gap-3 p-6">
      <Note>Sessions without a project folder: Claude Code recorded no working directory for them, so there is no project to open, chat in or show details for.</Note>
      <p className="text-sm tabular-nums">{fmtUsd(r.cost_usd)} · {fmtInt(r.sessions)} sessions · {fmtInt(r.requests)} requests in this period</p>
    </div>
  );
}

/** Side panel for one project (deep-linked as `#/projects?open=<path>`): spend chart, models, top sessions, people, memory, jobs and actions. */
export function ProjectDetailSheet({ row, missing, truncated, onClose, ...rest }: Props) {
  const gone = truncated
    ? "This project is not in the loaded list: only the top projects by cost load, so it may sit below that cut. Try a shorter range."
    : "This project has no activity in the selected range, or it is hidden. Try a longer range or the Hidden view.";
  return (
    <Sheet open={row !== null || missing} title={row ? projectName(row) : "Project not found"} description={row?.parent} onClose={onClose}>
      {!row ? <div className="p-6"><Note>{gone}</Note></div> : row.project === UNKNOWN_PROJECT ? <NoFolder row={row} /> : <Body row={row} {...rest} />}
    </Sheet>
  );
}
