import { CircleCheck } from "lucide-react";
import type { JobDone } from "@/components/job.form.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { browserTimeZone, fmtRun } from "@/lib/job.schedule.ts";
import { kindLabel } from "@/lib/jobs.client.ts";

const TITLE: Record<JobDone["how"], string> = { created: "created", edited: "saved", started: "starts within a minute" };

/** The toast line under the title: what the job does and when it next runs. */
export function doneText({ job, how }: JobDone): string {
  const when = job.nextDueAt ? ` ${how === "edited" ? "Next" : "First"} run ${fmtRun(new Date(job.nextDueAt), browserTimeZone())}.` : "";
  return how === "started" ? `${job.agent} runs on the host's next tick, within the job's limits.` : `${job.agent}: ${kindLabel(job)}.${when}`;
}

/** Floating toast after a create, an edit or a Run now; a warning (run-now refused after a create) keeps it open. */
export function JobToast({ done, onClose, link = true }: { done: JobDone | null; onClose: () => void; link?: boolean }) {
  if (!done) return null;
  return (
    <div className="fixed inset-x-4 bottom-4 z-50 sm:left-auto sm:w-96 [&>div]:bg-card [&>div]:shadow-lg">
      <NoticeBar tone={done.warning ? "warning" : "success"} onClose={onClose}>
        <p className="flex items-center gap-1.5 font-medium"><CircleCheck aria-hidden className="size-4" />Job {done.job.id} {TITLE[done.how]}</p>
        <p className="text-xs">{doneText(done)}</p>
        {done.warning && <p className="mt-1 text-xs">{done.warning}</p>}
        {link && <a className="mt-1 inline-flex min-h-9 items-center underline underline-offset-2 max-sm:min-h-11" href={hashHref(`/jobs/${done.job.id}`)}>Open job</a>}
      </NoticeBar>
    </div>
  );
}
