import { useState } from "react";
import { Plus } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { DataTable } from "@/components/data.table.tsx";
import { JobDialog } from "@/components/job.form.tsx";
import { jobColumns, type JobAction } from "@/components/job.row.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { fetchJobs, jobAction, JOBS_PATH, writeJob, type JobView } from "@/lib/jobs.client.ts";
import type { JobListResponse } from "../../server/jobs.types.ts";

export const NO_JOBS = "No jobs. Schedule an agent here, or from its page, and it runs on its own within the limits you set.";

/** `#/jobs`: agents on a schedule or in a loop; add, pause, resume, extend and delete. */
export function JobsPage({ dataVersion }: { dataVersion: number }) {
  const canWrite = useWriteStatus().status === "write";
  const [version, setVersion] = useState(0);
  const { data, error, loading } = useApi<JobListResponse>(JOBS_PATH, {}, dataVersion + version);
  const [more, setMore] = useState<{ version: number; items: JobView[]; next?: number }>({ version: -1, items: [] });
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<JobView | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const extra = more.version === version ? more : { version, items: [] as JobView[], next: undefined };
  const rows = data ? [...data.items, ...extra.items] : undefined;
  const next = extra.items.length ? extra.next : data?.next;

  const refresh = () => setVersion((n) => n + 1);
  const run = async (what: string, fn: () => Promise<unknown>, reload = true) => {
    setBusy(true);
    setProblem(null);
    try {
      await fn();
      if (reload) refresh();
    } catch (e) {
      setProblem(couldnt(what, e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };
  const onAct = (a: JobAction, j: JobView) => {
    if (a === "delete") setDeleting(j);
    else void run(`${a} the job`, () => jobAction(a, j.id));
  };
  const loadMore = () => run("load more jobs", async () => {
    const page = await fetchJobs(next);
    setMore({ version, items: [...extra.items, ...page.items], next: page.next });
  }, false);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={NAV_ICON.jobs} title="Jobs" description="Agents that run on a schedule or in a loop, each run on its own, within the limits you set."
        actions={canWrite && <Button className="max-sm:min-h-11" onClick={() => setAdding(true)}><Plus aria-hidden />New job</Button>} />
      <Panel title="Jobs">
        <p className="text-sm text-muted-foreground tabular-nums">{rows ? `${plural(rows.length, "job")}${next !== undefined ? ", more available" : ""}` : "Loading…"}</p>
        <DataTable label="Jobs" rows={rows} columns={jobColumns(canWrite, onAct)} rowKey={(j) => j.id} rowHref={(j) => hashHref(`/jobs/${j.id}`)} loading={loading && !data}
          error={error && !data ? new Error(couldnt("load jobs", error.message)) : undefined} onRetry={refresh} empty={NO_JOBS} />
        {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
        {data && next !== undefined && <div><Button size="sm" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={() => void loadMore()}>{busy ? "Loading…" : "Load more"}</Button></div>}
      </Panel>
      <JobDialog open={adding} onSubmit={async (body) => { await writeJob("POST", JOBS_PATH, body); refresh(); }} onClose={() => setAdding(false)} />
      <ConfirmDialog open={deleting !== null} title="Delete this job?" destructive busy={busy} confirmLabel="Delete" body={<>The {deleting?.agent} job {deleting?.id} stops and leaves the list. Its run history stays.</>}
        onConfirm={() => void run("delete the job", () => jobAction("delete", deleting!.id)).then(() => setDeleting(null))} onCancel={() => setDeleting(null)} />
    </div>
  );
}
