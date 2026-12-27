import { Boxes, Brain, Coins, EyeOff, FolderOpen, History, MessageSquare, MessagesSquare, Timer, Users } from "lucide-react";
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
import { words } from "../../lang/lang.ts";
import { localDate } from "../../config/config.smart.ts";

/** Sessions listed in the panel, most expensive first. */
const TOP_SESSIONS = 5;
/** Models listed in the panel. */
const TOP_MODELS = 6;
const LINK_BTN = "inline-flex h-9 items-center gap-1.5 rounded-md border px-3 text-sm font-medium outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11";

const SAY = words(
  {
    copyPath: (name: string) => `Copy path of ${name}`, inWorkspace: "Open in Workspace", openChat: "Open manager chat", newChat: "Chat with a manager", allSessions: "All sessions", hide: "Hide",
    cost: "Cost (est.)", requests: "Requests", sessions: "Sessions", status: "Status", perDay: "Spend per day (est.)", loadSpend: "load this project's spend",
    inPeriod: (requests: string, sessions: string) => `${requests} requests · ${sessions} sessions in this period`,
    models: "Models", topSessions: "Top sessions", viewAll: "View all", loadSessions: "load the sessions", people: "Managers and agents", memory: "Memory", jobs: "Schedule", allJobs: "All jobs", loadJobs: "load the jobs",
    noFolder: "Sessions without a project folder: Claude Code recorded no working directory for them, so there is no project to open, chat in or show details for.",
    noFolderTotals: (sessions: string, requests: string) => `${sessions} sessions · ${requests} requests in this period`,
    belowCut: "This project is not in the loaded list: only the top projects by cost load, so it may sit below that cut. Try a shorter range.",
    gone: "This project has no activity in the selected range, or it is hidden. Try a longer range or the Hidden view.",
    notFound: "Project not found",
  },
  {
    copyPath: (name) => `Salin path ${name}`, inWorkspace: "Buka di Workspace", openChat: "Buka chat manager", newChat: "Chat dengan manager", allSessions: "Semua session", hide: "Sembunyikan",
    cost: "Biaya (perk.)", requests: "Panggilan AI", sessions: "Session", status: "Status", perDay: "Biaya per hari (perk.)", loadSpend: "memuat biaya proyek ini",
    inPeriod: (requests, sessions) => `${requests} panggilan AI ·${sessions} session di periode ini`,
    models: "Model", topSessions: "Session termahal", viewAll: "Lihat semua", loadSessions: "memuat session", people: "Manager dan agent", memory: "Memory", jobs: "Schedule", allJobs: "Semua job", loadJobs: "memuat job",
    noFolder: "Session tanpa folder proyek: Claude Code tidak mencatat folder kerjanya, jadi tidak ada proyek untuk dibuka, diajak chat, atau dilihat rinciannya.",
    noFolderTotals: (sessions, requests) => `${sessions} session · ${requests} panggilan AI di periode ini`,
    belowCut: "Proyek ini tidak ada di list: hanya proyek dengan biaya terbesar yang dimuat. Coba rentang waktu yang lebih pendek.",
    gone: "Proyek ini tidak ada kegiatan di rentang waktu ini, atau disembunyikan. Coba rentang lebih panjang atau tampilan Tersembunyi.",
    notFound: "Proyek tidak ditemukan",
  },
);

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
  const today = localDate(new Date(now));
  const startDay = ov.data ? ov.data.byDayModel.reduce((m, d) => (d.day < m ? d.day : m), Date.parse(since) > 0 ? localDate(new Date(since)) : today) : today;
  const chart = ov.data && pivotCostByDay(ov.data.byDayModel, startDay, today);
  const t = SAY();
  const fail = (what: string, e: Error) => <Note alert>{couldnt(what, e.message)}</Note>;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 py-4 sm:px-6">
      <div className="flex flex-col gap-2">
        <div className="flex min-w-0 items-center gap-2 rounded-md bg-foreground/[0.04] px-3 py-2">
          <span className="min-w-0 flex-1 truncate font-mono text-xs" title={r.path_display}>{r.path_display}</span>
          <CopyButton text={r.project} label={t.copyPath(r.name)} />
        </div>
        <div className="flex flex-wrap gap-2">
          <a href={links.workspace} className={LINK_BTN}><FolderOpen aria-hidden className="size-4" />{t.inWorkspace}</a>
          <a href={links.chat} className={LINK_BTN}><MessageSquare aria-hidden className="size-4" />{managers.length ? t.openChat : t.newChat}</a>
          <a href={links.sessions} className={LINK_BTN}><History aria-hidden className="size-4" />{t.allSessions}</a>
          {onHide && <Button variant="ghost" className="max-sm:min-h-11" onClick={onHide}><EyeOff aria-hidden />{t.hide}</Button>}
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[[t.cost, fmtUsd(r.cost_usd)], [t.requests, fmtInt(r.requests)], [t.sessions, fmtInt(r.sessions)]].map(([k, v]) => (
          <div key={k} className="flex flex-col gap-0.5 rounded-md bg-foreground/[0.04] p-2.5"><dt className="text-xs text-muted-foreground">{k}</dt><dd className="text-lg font-semibold tabular-nums">{v}</dd></div>
        ))}
        <div className="flex flex-col gap-1 rounded-md bg-foreground/[0.04] p-2.5"><dt className="text-xs text-muted-foreground">{t.status}</dt><dd className="flex flex-wrap items-center gap-2"><Activity lastTs={r.last_ts} now={now} /><CacheBadge ratio={cacheHitRate(r)} /></dd></div>
      </dl>

      <Section title={t.perDay} icon={Coins} action={chart && <CostLegend series={chart.series} />}>
        {ov.error ? fail(t.loadSpend, ov.error) : chart ? <CostChart series={chart.series} points={chart.points} models={chart.models} /> : <Lines n={1} />}
        {ov.data && <p className="text-xs text-muted-foreground tabular-nums">{t.inPeriod(fmtInt(ov.data.total.requests), fmtInt(ov.data.total.sessions))}</p>}
      </Section>

      <Section title={t.models} icon={Boxes}>{ov.error ? null : ov.data ? <ModelList models={ov.data.byModel.slice(0, TOP_MODELS)} /> : <Lines />}</Section>

      <Section title={t.topSessions} icon={MessagesSquare} action={<a href={links.sessions} className="text-xs text-muted-foreground underline-offset-2 hover:underline">{t.viewAll}</a>}>
        {ss.error ? fail(t.loadSessions, ss.error) : ss.data ? <SessionList sessions={ss.data.items} /> : <Lines />}
      </Section>

      <Section title={t.people} icon={Users}>{agents ? <PeopleList managers={managers} agents={agents} root={r.project} /> : <Lines n={2} />}</Section>

      <Section title={t.memory} icon={Brain}><MemoryLine notes={memory?.notes ?? null} href={links.memory} /></Section>

      <Section title={t.jobs} icon={Timer} action={<a href={hashHref("/jobs")} className="text-xs text-muted-foreground underline-offset-2 hover:underline">{t.allJobs}</a>}>
        {jobs.error ? fail(t.loadJobs, jobs.error) : jobs.data ?<JobList jobs={jobs.data.items.filter((j) => j.project === r.project)} /> : <Lines n={1} />}
      </Section>
    </div>
  );
}

/** What the panel says for sessions that ran without a working directory: there is no folder to query or act on. */
function NoFolder({ row: r }: { row: ProjectRow }) {
  return (
    <div className="flex flex-col gap-3 p-6">
      <Note>{SAY().noFolder}</Note>
      <p className="text-sm tabular-nums">{fmtUsd(r.cost_usd)} · {SAY().noFolderTotals(fmtInt(r.sessions), fmtInt(r.requests))}</p>
    </div>
  );
}

/** Side panel for one project (deep-linked as `#/projects?open=<path>`): spend chart, models, top sessions, people, memory, jobs and actions. */
export function ProjectDetailSheet({ row, missing, truncated, onClose, ...rest }: Props) {
  const gone = truncated ? SAY().belowCut : SAY().gone;
  return (
    <Sheet open={row !== null || missing} title={row ? projectName(row) : SAY().notFound}description={row?.parent} onClose={onClose}>
      {!row ? <div className="p-6"><Note>{gone}</Note></div> : row.project === UNKNOWN_PROJECT ? <NoFolder row={row} /> : <Body row={row} {...rest} />}
    </Sheet>
  );
}
