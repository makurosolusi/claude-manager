import { useCallback, useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { DataTable } from "@/components/data.table.tsx";
import { SignInNow } from "@/components/job.ask.card.tsx";
import { JobsEmpty } from "@/components/job.empty.tsx";
import { doneOfRun, JobSheet, type JobDone } from "@/components/job.form.tsx";
import { jobColumns, jobRowClass, ServiceOffStrip, useServiceOff, type JobAction, type JobMark } from "@/components/job.row.tsx";
import { JobToast } from "@/components/job.toast.tsx";
import { useJobUndo } from "@/components/job.undo.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import { VerdictLine } from "@/components/verdict.line.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { couldnt, COULDNT } from "@/lib/error.copy.ts";
import { words } from "../../lang/lang.ts";
import { hashHref, useHashRoute } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import type { AskStart } from "@/lib/job.ask.ts";
import type { JobForm } from "@/lib/job.form.model.ts";
import { jobOrder, jobsVerdict } from "@/lib/job.sentence.ts";
import { savedText } from "@/lib/job.when.words.ts";
import { fetchJobs, jobAction, JOBS_PATH, jobTitle, type JobView } from "@/lib/jobs.client.ts";
import { useNow } from "@/lib/now.ts";
import type { JobListResponse } from "../../server/jobs.types.ts";

const SAY = words(
  {
    none: "No jobs. Schedule an agent here, or from its page, and it runs on its own within the limits you set.",
    title: "Scheduled jobs", what: "Agents that run on a schedule or in a loop, each run on its own, within the limits you set.", newJob: "New job",
    loading: "Loading…", loadMore: "Load more", del: "Delete", delTitle: "Delete this job?",
    delBody: (name: string) => `The ${name} job stops and leaves the list. Its run history stays.`,
    couldnt: (what: "run" | "save" | "pause" | "resume" | "extend" | "more" | "load" | "delete", why: string, name: string) =>
      couldnt({ run: `start the ${name} job now`, save: `save ${name}`, pause: "pause the job", resume: "resume the job", extend: "extend the job", more: "load more jobs", load: "load jobs", delete: "delete the job" }[what], why),
  },
  {
    none: "Belum ada tugas terjadwal. Jadwalkan agent di sini atau dari halamannya, lalu ia jalan sendiri dalam batas yang Anda tetapkan.",
    title: "Scheduled jobs", what: "Agent yang jalan sesuai jadwal atau berulang, setiap kali jalan berdiri sendiri, dalam batas yang Anda tetapkan.", newJob: "Tugas terjadwal baru",
    loading: "Memuat…", loadMore: "Muat lagi", del: "Hapus", delTitle: "Hapus tugas terjadwal ini?",
    delBody: (name) => `Tugas terjadwal ${name} berhenti dan hilang dari list. Riwayat jalannya tetap ada.`,
    couldnt: (what, why, name) =>
      COULDNT("id")({ run: `menjalankan tugas terjadwal ${name} sekarang`, save: `menyimpan ${name}`, pause: "menjeda tugas terjadwal", resume: "melanjutkan tugas terjadwal", extend: "memperpanjang tugas terjadwal", more: "memuat tugas terjadwal lainnya", load: "memuat tugas terjadwal", delete: "menghapus tugas terjadwal" }[what], why),
  },
);
export const noJobs = (): string => SAY().none;
/** How long a new job's row stays highlighted. */
const HIGHLIGHT_MS = 6000;
/** `#/jobs?new=<agent>` opens the sheet with that agent picked (the agent page's "Schedule a job" link). */
const NEW_PARAM = "new";

/** `#/jobs`: agents on a schedule or in a loop; add, edit, run now, pause, resume, extend and delete. */
export function JobsPage({ dataVersion }: { dataVersion: number }) {
  const canWrite = useWriteStatus().status === "write";
  const route = useHashRoute();
  const [version, setVersion] = useState(0);
  const { data, error, loading } = useApi<JobListResponse>(JOBS_PATH, {}, dataVersion + version);
  const [more, setMore] = useState<{ version: number; items: JobView[]; next?: number }>({ version: -1, items: [] });
  const [sheet, setSheet] = useState<{ initial?: Partial<JobForm>; start?: AskStart; editing?: JobView } | null>(null);
  const [done, setDone] = useState<JobDone | null>(null);
  const [mark, setMark] = useState<JobMark | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [deleting, setDeleting] = useState<JobView | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const extra = more.version === version ? more : { version, items: [] as JobView[], next: undefined };
  const rows = data ? [...data.items, ...extra.items] : undefined;
  const next = extra.items.length ? extra.next : data?.next;
  const fromAgent = route.params.get(NEW_PARAM);

  useEffect(() => {
    if (!fromAgent || !canWrite) return;
    setSheet({ initial: { agent: fromAgent } });
    history.replaceState(history.state, "", hashHref("/jobs")); // a reload or Back must not reopen it
  }, [fromAgent, canWrite]);
  useEffect(() => {
    if (!mark?.on) return;
    const t = setTimeout(() => setMark({ ...mark, on: false }), HIGHLIGHT_MS);
    return () => clearTimeout(t);
  }, [mark]);

  const refresh = () => setVersion((n) => n + 1);
  const undo = useJobUndo(refresh);
  const now = useNow();
  const off = useServiceOff();
  const t = SAY();
  const acting = useRef(false); // a second press can land before `busy` disables the button
  const run = async (what: Parameters<typeof t.couldnt>[0], fn: () => Promise<unknown>, reload = true, name = "") => {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await fn();
      if (reload) refresh();
    } catch (e) {
      setProblem(SAY().couldnt(what, e instanceof Error ? e.message : String(e), name));
    } finally {
      acting.current = false;
      setBusy(false);
    }
  };
  const save = (j: JobView) => run("save", async () => {
    const { job } = await jobAction("save", j.id);
    setDone({ job, how: "created", said: savedText(job), name: job.title ?? jobTitle(job) });
    setMark({ id: job.id, how: "new", on: true });
  }, true, jobTitle(j));
  const onAct = (a: JobAction, j: JobView) => {
    if (a === "delete") setDeleting(j);
    else if (a === "signin") setSigningIn(true);
    else if (a === "save") void save(j);
    else if (a === "edit") setSheet({ editing: j });
    else if (a === "run") void run("run", async () => setDone(doneOfRun(await jobAction("run", j.id))), true, jobTitle(j));
    else void run(a, async () => {
      await jobAction(a, j.id);
      if (a === "pause" || a === "resume") undo.answer(a, j);
    });
  };
  const loadMore = () => run("more", async () => {
    const page = await fetchJobs(next);
    setMore({ version, items: [...extra.items, ...page.items], next: page.next });
  }, false);
  const onDone = (d: JobDone) => {
    setSheet(null);
    setDone(d);
    setMark({ id: d.job.id, how: d.how === "edited" ? "changed" : "new", on: true });
    refresh();
  };
  const closeToast = useCallback(() => setDone(null), []);
  const empty = rows?.length === 0 && next === undefined;

  return (
    <div className="flex flex-col gap-4">
      <ServiceOffStrip canStart={canWrite} onStarted={refresh} />
      <PageHeader icon={NAV_ICON.jobs} title={t.title} description={empty ? undefined : rows?.length ? <VerdictLine {...jobsVerdict(rows, next !== undefined, now, off)} /> : t.what}
        actions={canWrite && !empty && <Button className="max-sm:min-h-11" onClick={() => setSheet({})}><Plus aria-hidden />{t.newJob}</Button>} />
      {empty ? <JobsEmpty canWrite={canWrite} onRead={(read) => setSheet({ start: { read } })} /> : (
        // One named column: a header row would only repeat the page title, so it is left to screen readers.
        <div className="flex flex-col gap-3 [&_thead]:sr-only">
          <DataTable label={t.title} rows={rows && jobOrder(rows)} columns={jobColumns(canWrite, onAct, mark, busy)} rowKey={(j) => j.id} rowClass={jobRowClass(mark)} loading={loading && !data}
            error={error && !data ? new Error(t.couldnt("load", error.message, "")) : undefined} onRetry={refresh} empty={noJobs()} />
          {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
          {data && next !== undefined && <div><Button size="sm" variant="outline" className="max-sm:min-h-11" busy={busy && "look"} disabled={busy} onClick={() => void loadMore()}>{busy ? t.loading : t.loadMore}</Button></div>}
        </div>
      )}
      <JobSheet open={sheet !== null} initial={sheet?.initial} start={sheet?.start} editing={sheet?.editing} usedProjects={rows?.map((j) => j.project) ?? []} onDone={onDone} onClose={() => setSheet(null)} />
      {signingIn && <SignInNow onClose={() => setSigningIn(false)} onDone={refresh} />}
      <JobToast done={done} onClose={closeToast} />
      {undo.toast}
      <ConfirmDialog open={deleting !== null} title={t.delTitle} destructive busy={busy} confirmLabel={t.del} body={t.delBody(deleting ? jobTitle(deleting) : "")}
        onConfirm={() => void run("delete",() => jobAction("delete", deleting!.id)).then(() => setDeleting(null))} onCancel={() => setDeleting(null)} />
    </div>
  );
}
