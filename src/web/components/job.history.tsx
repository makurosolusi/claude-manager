import { useState } from "react";
import { CircleCheck, CircleMinus, CircleX, Loader, MonitorSmartphone, Send, type LucideIcon } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { ProjectName } from "@/components/name.mark.tsx";
import { CENTRAL_NAME } from "@/lib/central.ts";
import { fmtProject } from "@/lib/format.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { useApi } from "@/lib/api.client.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { words } from "../../lang/lang.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { fetchJobRuns, JOBS_PATH, jobTitle, moreLabel, RUN_WORD, runSummary, runTook, runWhenAge, type JobRun, type JobView } from "@/lib/jobs.client.ts";
import { useNow } from "@/lib/now.ts";
import type { JobRunRow, JobRunsResponse } from "../../server/jobs.types.ts";

/** Runs the panel lists per page. */
export const HISTORY_SHOWN = 5;
/** While open, the history is read again this often, so a run started by Send now shows up. */
const HISTORY_POLL_MS = 15_000;
const SAY = words(
  {
    none: "No runs yet.", more: "load more runs", loading: "Loading…", load: "load the runs", loadingRuns: "Loading runs…", runsOf: (name: string) => `Runs of ${name}`, all: "All runs and details",
    telegram: "to your Telegram", app: "in this app",
  },
  {
    none: "Belum pernah berjalan.", more: "memuat riwayat berikutnya", loading: "Memuat…", load: "memuat riwayat", loadingRuns: "Memuat riwayat…", runsOf: (name) => `Riwayat ${name}`, all: "Semua riwayat dan rincian",
    telegram: "ke Telegram Anda", app: "di aplikasi ini",
  },
);

const ICON: Record<JobRun["status"], { icon: LucideIcon; tone: ToneKey }> = {
  running: { icon: Loader, tone: "info" }, ok: { icon: CircleCheck, tone: "success" }, failed: { icon: CircleX, tone: "danger" },
  timeout: { icon: CircleX, tone: "danger" }, skipped: { icon: CircleMinus, tone: "neutral" },
};

/** A job's runs, newest first, `limit` per page: the first page follows `tick`, `loadMore` appends the next older page. */
export function useRunPages(id: string, limit: number, tick: number) {
  const first = useApi<JobRunsResponse>(`${JOBS_PATH}/${id}/runs`, { limit }, tick);
  const [more, setMore] = useState<{ items: JobRunRow[]; left: number; next?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // A re-read first page can overlap a loaded older page once new runs arrive: each run is listed once.
  const rows = first.data ? [...first.data.items, ...(more?.items ?? [])].filter((r, i, all) => all.findIndex((x) => x.id === r.id) === i) : undefined;
  const next = more ? more.next : first.data?.next;
  const left = more ? more.left : first.data?.left ?? 0;
  const loadMore = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const page = await fetchJobRuns(id, next, limit);
      setMore({ items: [...(more?.items ?? []), ...page.items], left: page.left, next: page.next });
    } catch (e) {
      setProblem(COULDNT()(SAY().more, e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };
  return { rows, next, left, busy, problem, loadMore, loading: first.loading, error: first.data ? undefined : first.error };
}

/** "Show more (N left)" under a run list, with the error of the last try; a 44px target on phones. */
export function ShowMore({ pages }: { pages: Pick<ReturnType<typeof useRunPages>, "rows" | "next" | "left" | "busy" | "problem" | "loadMore"> }) {
  return (
    <>
      {pages.problem && <p role="alert" className="text-sm text-tone-danger-fg">{pages.problem}</p>}
      {pages.rows && pages.next !== undefined && (
        <div><Button size="sm" variant="outline" className="max-sm:min-h-11" busy={pages.busy && "look"} disabled={pages.busy} onClick={() => void pages.loadMore()}>{pages.busy ? SAY().loading : moreLabel(pages.left)}</Button></div>
      )}
    </>
  );
}

/** A run's full answer and whether it was sent; until its code is here, the summary stands in. */
export const RunResult = lazyPage("RunResult", () => import("@/components/job.answer.tsx").then((m) => m.RunResultView), {
  fallback: (p) => <span className="line-clamp-3 break-words">{p.summary}</span>,
});

/** Where a job runs: its project, or Central with its mark. */
export function JobPlace({ project }: { project: string }) {
  if (project) return <ProjectName name={fmtProject(project)} title={project} />;
  return <span className="inline-flex min-w-0 items-center gap-1"><AgentAvatar role="main" manager size={20} decorative />{CENTRAL_NAME}</span>;
}

/** Where an ask job's answer goes. */
export function JobDelivery({ deliver }: { deliver: JobView["deliver"] }) {
  if (!deliver) return null;
  const Icon = deliver === "telegram" ? Send : MonitorSmartphone;
  return <span className="inline-flex items-center gap-1 text-muted-foreground"><Icon aria-hidden className="size-3 shrink-0" />{SAY()[deliver]}</span>;
}

/** One run: status icon, local start time, how long it took and what it did (wraps; never wider than the panel). */
export function HistoryRow({ j, r, now }: { j: Pick<JobView, "type">; r: JobRunRow; now: number }) {
  const { icon: Icon, tone } = ICON[r.status];
  const summary = runSummary(j, r);
  return (
    <li data-run={r.id} className="flex min-w-0 items-start gap-2 py-1.5 text-xs">
      <Icon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", TONE_CLASSES[tone].text)} />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="text-muted-foreground tabular-nums"><span className="sr-only">{RUN_WORD[r.status]}, </span><time dateTime={r.startedAt}>{runWhenAge(r.startedAt, now)}</time> · {runTook(r)}</span>
        {r.text || r.sent ? <RunResult text={r.text} sent={r.sent} summary={summary} /> : <span title={summary} className="line-clamp-3 break-words">{summary}</span>}
      </div>
    </li>
  );
}

/** The newest runs of one job, shown under its row, `pageSize` at a time with Show more; a link opens the job's page. */
export function JobHistory({ j, pageSize = HISTORY_SHOWN, version = 0 }: { j: Pick<JobView, "id" | "type" | "agent" | "brief" | "title">; pageSize?: number; version?: number }) {
  const pages = useRunPages(j.id, pageSize, useNow(HISTORY_POLL_MS) + version);
  const now = useNow();
  const t = SAY();
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-md bg-foreground/[0.04] px-2 py-1">
      {pages.error ? <p role="alert" className="text-xs text-tone-danger-fg">{COULDNT()(t.load, pages.error.message)}</p>
        : !pages.rows ? <p className="text-xs text-muted-foreground">{t.loadingRuns}</p>
          : !pages.rows.length ? <p className="text-xs text-muted-foreground">{t.none}</p>
            : <ul aria-label={t.runsOf(jobTitle(j))} className="flex flex-col">{pages.rows.map((r) => <HistoryRow key={r.id} j={j} r={r} now={now} />)}</ul>}
      <ShowMore pages={pages} />
      <a href={hashHref(`/jobs/${j.id}`)} className="inline-flex min-h-11 items-center text-xs underline underline-offset-2 sm:min-h-6">{t.all}</a>
    </div>
  );
}
