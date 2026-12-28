import { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { Timer } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import type { FloatAction, StartJob } from "@/components/jobs.float.list.tsx";
import { JobsLoadError, JobsLoading } from "@/components/jobs.float.parts.tsx";
import { ActMark } from "@/components/act.mark.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { FloatPanel, HeaderBadge } from "@/components/workspace.float.shell.tsx";
import type { JobDone } from "@/components/job.form.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { hashHref } from "@/lib/hash.route.ts";
import type { JobForm } from "@/lib/job.form.model.ts";
import { jobAction, jobTitle, runNowDone, runNowLabel, type JobView } from "@/lib/jobs.client.ts";
import { useNow } from "@/lib/now.ts";
import { altShiftLabel, FLOAT_LABEL, jobsMark, jobsWords } from "@/lib/workspace.floats.ts";
import { useFloatOpen, type FloatBadges, type JobsData } from "@/lib/workspace.floats.use.ts";

const JobsFloatList = lazyPage("JobsFloatList", () => import("@/components/jobs.float.list.tsx").then((m) => m.JobsFloatList), { fallback: (_, problem) => problem ?? <JobsLoading /> });
const JobSheet = lazyPage("JobSheet", () => import("@/components/job.form.tsx").then((m) => m.JobSheet), { quiet: true });
const JobToast = lazyPage("JobToast", () => import("@/components/job.toast.tsx").then((m) => m.JobToast), { quiet: true });
const TRIGGER_ID = "jobs-float-toggle";
const PANEL_ID = "jobs-float";
export const JOBS_SHORTCUT = altShiftLabel("J", typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform));

const SAY = words(
  { pause: (name: string) => `pause job ${name}`, resume: (name: string) => `resume job ${name}`, save: (name: string) => `save job ${name}`, run: (verb: string, name: string) => `${verb} job ${name}` },
  { pause: (name) => `menjeda jadwal ${name}`, resume: (name) => `melanjutkan jadwal ${name}`, save: (name) => `menyimpan jadwal ${name}`, run: (verb, name) => `${verb} jadwal ${name}` },
);

/** Header button plus the floating Jobs panel; the badge counts running jobs, or with none running shows a red "!" for a failed run since Jobs was last opened. */
export function JobsFloat({ badge, data, refresh }: { badge: FloatBadges["jobs"]; data: JobsData; refresh: () => void }) {
  const { open, toggle, close } = useFloatOpen("jobs", "J", TRIGGER_ID);
  const canWrite = useWriteStatus().status === "write";
  const [sheet, setSheet] = useState<Partial<JobForm> | null>(null);
  const [done, setDone] = useState<JobDone | null>(null);
  const closeToast = useCallback(() => setDone(null), []);
  const start: StartJob = (initial) => { close(); setSheet(initial); }; // the form takes the screen; the panel steps aside
  return (
    <>
      <IconButton id={TRIGGER_ID} label={jobsWords(badge)} kbd={JOBS_SHORTCUT} pressed={open} aria-expanded={open} aria-controls={PANEL_ID} onClick={toggle} className="relative max-sm:hidden">
        <Timer aria-hidden className="size-4" />{badge.running > 0 && <ActMark act="think" size={12} className="absolute top-0 left-0" />}<HeaderBadge mark={jobsMark(badge)} />
      </IconButton>
      {open && createPortal(<JobsPanel data={data} changed={refresh} close={close} onStart={canWrite ? start : undefined} />, document.body)}
      {sheet && <JobSheet open initial={sheet} usedProjects={data.jobs.map((j) => j.project)} onDone={(d) => { setSheet(null); setDone(d); refresh(); }} onClose={() => setSheet(null)} />}
      {done && <JobToast done={done} onClose={closeToast} />}
    </>
  );
}

function JobsPanel({ data, changed, close, onStart }: { data: JobsData; changed: () => void; close: () => void; onStart?: StartJob }) {
  const now = useNow();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [told, setTold] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const act = async (a: FloatAction, j: JobView) => {
    setBusy(j.id); setProblem(null); setTold(null);
    try {
      const res = await jobAction(a, j.id);
      if (a === "run" && res.ran && res.job.lastRun?.status === "failed") setProblem(runNowDone(res));
      else if (a === "run") setTold(runNowDone(res));
      setVersion((n) => n + 1); // the open histories read again: the new run shows without a reload
      changed();
    } catch (e) {
      const t = SAY();
      const ref = jobTitle(j);
      setProblem(COULDNT()(a === "run" ? t.run(runNowLabel(j).toLowerCase(), ref) : t[a](ref), e instanceof Error ? e.message : String(e)));
    } finally { setBusy(null); }
  };
  return (
    <FloatPanel id={PANEL_ID} icon={Timer} label={FLOAT_LABEL.jobs}fullHref={hashHref("/jobs")} close={close}>
      {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
      {told && <p role="status" className="break-words text-sm text-tone-success-fg">{told}</p>}
      {data.error && !data.jobs.length
        ? <JobsLoadError message={data.error.message} retry={changed} />
        : data.loading && !data.jobs.length
          ? <JobsLoading />
          : <JobsFloatList jobs={data.jobs} lastRun={data.lastRun} now={now} busy={busy} version={version} onAct={(a, j) => void act(a, j)} onStart={onStart} />}
    </FloatPanel>
  );
}
