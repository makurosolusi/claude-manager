import { useCallback, useState } from "react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { doneOfRun, JobSheet, type JobDone } from "@/components/job.form.tsx";
import { JobRuns } from "@/components/job.runs.tsx";
import { JobToast } from "@/components/job.toast.tsx";
import { JobStatus, type JobAction } from "@/components/job.row.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { isNotFound, useApi } from "@/lib/api.client.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { fmtProject } from "@/lib/format.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { fmtNext, fmtTime, jobAction, JOBS_PATH, jobSubject, kindLabel, lastRunText, runNowBusy, runNowLabel, runSummary, spendText, type JobView } from "@/lib/jobs.client.ts";
import { useNow } from "@/lib/now.ts";

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="flex flex-col gap-0.5"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words text-sm">{children}</dd></div>
);

/** `#/jobs/<id>`: one job, its limits and its run history; edit it in the job sheet, or run it now. */
export function JobDetailPage({ id, dataVersion }: { id: string; dataVersion: number }) {
  const canWrite = useWriteStatus().status === "write";
  const [version, setVersion] = useState(0);
  const tick = dataVersion + version;
  const { data, error } = useApi<{ job: JobView }>(`${JOBS_PATH}/${id}`, {}, tick);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false); // Run now / Send now is out: its button says Sending…
  const [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [done, setDone] = useState<JobDone | null>(null);
  const closeToast = useCallback(() => setDone(null), []);
  const now = useNow();
  const j = data?.job;

  const act = async (a: JobAction, job: JobView) => {
    if (a === "edit") return setEditing(true);
    setBusy(true);
    setRunning(a === "run");
    setProblem(null);
    try {
      const res = await jobAction(a, job.id);
      if (a === "run") setDone(doneOfRun(res));
      if (a === "delete") location.hash = "#/jobs";
      else setVersion((n) => n + 1);
    } catch (e) {
      setProblem(couldnt(`${a} the job`, e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
      setRunning(false);
    }
  };
  if (error && !j) return <p role="alert" className="text-sm">{isNotFound(error) ? `No job ${id}. It may have been deleted.` : couldnt("load the job", error.message)}</p>;
  if (!j) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const btn = (a: JobAction, label: string) => <Button size="sm" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={() => void act(a, j)}>{label}</Button>;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={NAV_ICON.jobs} title={`Job ${j.id}`} description={<span className="inline-flex items-center gap-2"><AgentAvatar role={j.agent || j.type} size={20} decorative />{jobSubject(j)}. {kindLabel(j)}</span>}
        actions={canWrite && <div className="flex flex-wrap gap-2">
          {j.status !== "done" && j.type !== "telegram" && btn("edit", "Edit")}
          {j.status === "active" && btn("run", busy && running ? runNowBusy(j) : runNowLabel(j))}
          {j.status === "active" && btn("pause", "Pause")}
          {j.status === "paused" && btn("resume", "Resume")}
          {(j.status === "active" || j.status === "paused" || j.status === "expired") && btn("extend", "Extend 7 days")}
          {btn("delete", "Delete")}
        </div>} />
      {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
      <Panel title="Details">
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Fact label="Status"><JobStatus j={j} canWrite={canWrite} onAct={(a, x) => void act(a, x)} /></Fact>
          <Fact label="Next run">{j.status === "active" ? fmtNext(j.nextDueAt, now) : "—"}</Fact>
          <Fact label="Last run">{j.lastRun ? `${lastRunText(j.lastRun, now).replace(/^Last run: /, "")}. ${runSummary(j, j.lastRun)}` : "No runs yet"}</Fact>
          <Fact label="Project"><span title={j.project}>{fmtProject(j.project)}</span></Fact>
          <Fact label="Runs">{j.runs} of {j.caps.maxRuns}; {j.failStreak} failed in a row (pauses at {j.caps.failPause})</Fact>
          <Fact label="Spend today">{spendText(j)}</Fact>
          <Fact label="Time limit per run">{j.caps.maxRuntimeMin} min</Fact>
          <Fact label="Expires">{fmtTime(j.expiresAt)}</Fact>
          <Fact label="Added by">{j.createdBy === "owner" ? "You" : j.createdBy}</Fact>
          {j.loop?.checkCmd && <Fact label="Check command"><code className="font-mono">{j.loop.checkCmd}</code></Fact>}
          <div className="sm:col-span-2 lg:col-span-3"><Fact label="Brief"><span className="whitespace-pre-wrap">{j.brief}</span></Fact></div>
          {j.lastResult && <div className="sm:col-span-2 lg:col-span-3"><Fact label="Last result">{j.lastResult}</Fact></div>}
        </dl>
      </Panel>
      <Panel title="Runs"><JobRuns id={j.id} tick={tick} /></Panel>
      <JobSheet open={editing} editing={j} usedProjects={[j.project]} onClose={() => setEditing(false)}
        onDone={(d) => { setEditing(false); setDone(d); setVersion((n) => n + 1); }} />
      <JobToast done={done} onClose={closeToast} link={false} />
    </div>
  );
}
