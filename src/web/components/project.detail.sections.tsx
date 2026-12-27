import { CircleCheck, type LucideIcon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import type { SessionRow, UsageRow } from "../../server/dashboard.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import type { Act } from "@/lib/act.ts";
import { jobStatusIcon } from "@/lib/icon.map.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ShareBar } from "@/components/share.bar.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { fmtModel, fmtUsd, plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { jobTitle, statusOf, type JobView } from "@/lib/jobs.client.ts";
import { chatName } from "@/lib/plain.names.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    noRequests: "No requests in this period.", noSessions: "No sessions in this period.", noPeople: "No named agents worked here in this period.", noJobs: "No jobs run here.",
    noNotes: "No notes for this project yet", notes: (n: number) => plural(n, "note"), openMemory: "Open Memory",
    working: "working", needs_you: "needs you", done: "done", stuck: "stuck", exited: "exited", starting: "starting", waiting: "waiting", suspended: "suspended",
  },
  {
    noRequests: "Belum ada panggilan AI di periode ini.", noSessions: "Belum ada session di periode ini.", noPeople: "Belum ada agent bernama yang bekerja di sini pada periode ini.", noJobs: "Belum ada job yang berjalan di sini.",
    noNotes: "Belum ada catatan untuk proyek ini", notes: (n) => `${n} catatan`, openMemory: "Buka Memory",
    working: "bekerja", needs_you: "menunggu Anda", done: "selesai", stuck: "macet", exited: "berhenti", starting: "memulai", waiting: "menunggu", suspended: "dijeda",
  },
);
/** `exited` is over, not an activity: it wears the check of an ended chat. */
const MANAGER_ACT: Record<Exclude<ManagerRow["status"], "exited">, Act> = { working: "think", needs_you: "you", stuck: "failed", starting: "think", waiting: "helpers", suspended: "asleep" };
const managerMark = (status: ManagerRow["status"]): { icon: LucideIcon } | { lead: ReactElement } =>
  status === "exited" ? { icon: CircleCheck } : { lead: <ActMark act={MANAGER_ACT[status]} size={12} className="text-current" /> };
const ROW ="flex min-h-11 min-w-0 items-center gap-3 px-3 py-2 text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-10";
const LIST = "flex flex-col gap-1 overflow-hidden rounded-md";

/** Titled block of the panel; `action` sits on the right of the title. */
export function Section({ title, icon: Icon, action, children }: { title: string; icon: LucideIcon; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <header className="flex items-center justify-between gap-2"><h3 className="flex items-center gap-1.5 text-sm font-semibold"><Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />{title}</h3>{action}</header>
      {children}
    </section>
  );
}

/** Grey line for an empty section or a load problem (`alert` for errors). */
export const Note = ({ children, alert }: { children: ReactNode; alert?: boolean }) => (
  <p role={alert ? "alert" : undefined} className={alert ? "text-sm text-tone-danger-fg" : "text-sm text-muted-foreground"}>{children}</p>
);

/** Placeholder lines while a section loads. */
export const Lines = ({ n = 3 }: { n?: number }) => (
  <div aria-hidden className="flex flex-col gap-2">{Array.from({ length: n }, (_, i) => <div key={i} className="h-8 animate-pulse rounded-sm bg-muted" />)}</div>
);

/** Models by cost with each one's share of the project's spend. */
export function ModelList({ models }: { models: UsageRow[] }) {
  const total = models.reduce((a, m) => a + m.cost_usd, 0);
  if (!models.length) return <Note>{SAY().noRequests}</Note>;
  return (
    <ul className={LIST}>
      {models.map((m) => (
        <li key={m.key} className={ROW}>
          <span className="min-w-0 flex-1 truncate font-mono text-xs">{fmtModel(m.key)}</span>
          <span className="w-24 max-sm:hidden"><ShareBar share={total > 0 ? m.cost_usd / total : 0} /></span>
          <span className="w-20 text-right tabular-nums">{fmtUsd(m.cost_usd)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Most expensive sessions, each linking to its page. */
export function SessionList({ sessions }: { sessions: SessionRow[] }) {
  if (!sessions.length) return <Note>{SAY().noSessions}</Note>;
  return (
    <ul className={LIST}>
      {sessions.map((s) => (
        <li key={s.id}>
          <a href={hashHref(`/sessions/${encodeURIComponent(s.id)}`)} className={ROW}>
            <span className="min-w-0 flex-1 truncate" title={s.id}>{chatName(s.title, s.last_ts)}</span>
            <span className="shrink-0 text-xs text-muted-foreground"><RelativeTime iso={s.last_ts} /></span>
            <span className="w-20 shrink-0 text-right tabular-nums">{fmtUsd(s.cost_usd)}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** Running managers (each opens its chat) and the other agents that worked here. */
export function PeopleList({ managers, agents, root }: { managers: ManagerRow[]; agents: string[]; root: string }) {
  const others = agents.filter((a) => !managers.some((m) => m.agent === a));
  if (!managers.length && !others.length) return <Note>{SAY().noPeople}</Note>;
  return (
    <ul className={LIST}>
      {managers.map((m) => (
        <li key={m.id}>
          <a href={hashHref("/workspace", { root, chat: m.id })} className={ROW}>
            <AgentAvatar role={m.agent} manager size={24} decorative />
            <span className="min-w-0 flex-1 truncate">{m.name ?? m.agent}</span>
            <ToneBadge tone={m.status === "needs_you" ? "warning" : m.status === "stuck" ? "danger" : "success"} {...managerMark(m.status)}>{SAY()[m.status]}</ToneBadge>
          </a>
        </li>
      ))}
      {others.map((a) => (
        <li key={a}>
          <a href={hashHref(`/agents/${encodeURIComponent(a)}`)} className={ROW}>
            <AgentAvatar role={a} size={24} decorative />
            <span className="min-w-0 flex-1 truncate">{a}</span>
            <span className="text-xs text-muted-foreground">agent</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** Jobs that run in this project. */
export function JobList({ jobs }: { jobs: JobView[] }) {
  if (!jobs.length) return <Note>{SAY().noJobs}</Note>;
  return (
    <ul className={LIST}>
      {jobs.map((j) => {
        const s = statusOf(j);
        return (
          <li key={j.id}>
            <a href={hashHref(`/jobs/${encodeURIComponent(j.id)}`)} className={ROW}>
              <span className="min-w-0 flex-1 truncate" title={j.id}>{jobTitle(j)}</span>
              <ToneBadge tone={s.tone} icon={s.icon ?? jobStatusIcon(j)}>{s.text}</ToneBadge>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/** Memory note count and a link to the notes. */
export function MemoryLine({ notes, href }: { notes: number | null; href: string }) {
  return (
    <a href={href} className={`${ROW} rounded-md bg-foreground/[0.04]`}>
      <span className="min-w-0 flex-1">{notes === null ? SAY().noNotes : SAY().notes(notes)}</span>
      <span className="text-xs text-muted-foreground">{SAY().openMemory}</span>
    </a>
  );
}
