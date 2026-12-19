import { useState } from "react";
import { createPortal } from "react-dom";
import { Timer } from "lucide-react";
import { JobsFloatList, type FloatAction } from "@/components/jobs.float.list.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { FloatPanel, HeaderBadge } from "@/components/workspace.float.shell.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { jobAction, runNowDone, runNowLabel, type JobView } from "@/lib/jobs.client.ts";
import { useNow } from "@/lib/now.ts";
import { altShiftLabel, jobsMark, jobsWords } from "@/lib/workspace.floats.ts";
import { useFloatOpen, type FloatBadges, type JobsData } from "@/lib/workspace.floats.use.ts";

const TRIGGER_ID = "jobs-float-toggle";
const PANEL_ID = "jobs-float";
export const JOBS_SHORTCUT = altShiftLabel("J", typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform));

/** Header button plus the floating Jobs panel; the badge counts running jobs, or with none running shows a red "!" for a failed run since Jobs was last opened. */
export function JobsFloat({ badge, data, refresh }: { badge: FloatBadges["jobs"]; data: JobsData; refresh: () => void }) {
  const { open, toggle, close } = useFloatOpen("jobs", "J", TRIGGER_ID);
  return (
    <>
      <IconButton id={TRIGGER_ID} label={jobsWords(badge)} kbd={JOBS_SHORTCUT} pressed={open} aria-expanded={open} aria-controls={PANEL_ID} onClick={toggle} className="relative max-sm:hidden">
        <Timer aria-hidden className="size-4" /><HeaderBadge mark={jobsMark(badge)} />
      </IconButton>
      {open && createPortal(<JobsPanel data={data} changed={refresh} close={close} />, document.body)}
    </>
  );
}

function JobsPanel({ data, changed, close }: { data: JobsData; changed: () => void; close: () => void }) {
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
      setProblem(couldnt(`${a === "run" ? runNowLabel(j).toLowerCase() : a} job ${j.id}`, e instanceof Error ? e.message : String(e)));
    } finally { setBusy(null); }
  };
  return (
    <FloatPanel id={PANEL_ID} label="Jobs" fullHref={hashHref("/jobs")} close={close}>
      {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
      {told && <p role="status" className="break-words text-sm text-tone-success-fg">{told}</p>}
      {data.error && !data.jobs.length
        ? <p role="alert" className="text-sm text-tone-danger-fg">{couldnt("load the jobs", data.error.message)}</p>
        : data.loading && !data.jobs.length
          ? <p className="px-1 text-sm text-muted-foreground">Loading jobs…</p>
          : <JobsFloatList jobs={data.jobs} lastRun={data.lastRun} now={now} busy={busy} version={version} onAct={(a, j) => void act(a, j)} />}
    </FloatPanel>
  );
}
