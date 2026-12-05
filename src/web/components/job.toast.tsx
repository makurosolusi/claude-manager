import { CircleCheck } from "lucide-react";
import type { JobDone } from "@/components/job.form.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { hostState } from "@/components/shell.status.tsx";
import { useApi } from "@/lib/api.client.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { browserTimeZone, fmtRun } from "@/lib/job.schedule.ts";
import { kindLabel } from "@/lib/jobs.client.ts";
import { useInbox } from "@/lib/use.managers.ts";
import type { BudgetLevel } from "../../host/host.smart.types.ts";
import type { BudgetView } from "../../server/smart.budget.api.ts";

/** Why a Run now cannot start yet: the host is not running, or a budget (the global one, or the job's own day cap) holds it. */
export type RunWait = "host" | "budget" | "cap" | null;

/** The wait of a Run now; null when the host's next tick can start it, "pending" until the host and the budget are known. */
export function runWait(host: ReturnType<typeof hostState>, level: BudgetLevel | undefined, job: Pick<JobDone["job"], "spentToday" | "caps">, budgetKnown = true): RunWait | "pending" {
  if (host === "checking" || !budgetKnown) return "pending"; // neutral first, so the toast never flips from "starts" to "waiting"
  if (host === "down" || host === "stopped") return "host";
  if (level === "paused" || level === "runaway") return "budget";
  if (job.spentToday >= job.caps.usdPerDay) return "cap";
  return null;
}

const TITLE: Record<JobDone["how"], string> = { created: "created", edited: "saved", started: "starts within a minute" };
const WAIT_TITLE = { host: "will start when the host is running", budget: "is waiting for budget", cap: "can't run today: its daily limit is spent" } as const;

/** The toast line under the title: what the job does and when it next runs. */
export function doneText({ job, how }: JobDone, wait: RunWait = null): string {
  if (how === "started") {
    return wait === "host" ? `${job.agent} runs once the host is back; start it from Managers.`
      : wait === "budget" ? `${job.agent} runs once the budget pause lifts; no job starts while it holds.`
      : wait === "cap" ? `Today's $${job.caps.usdPerDay} limit for this job is spent: the host pauses it (budget) instead of running it.`
      : `${job.agent} runs on the host's next tick, within the job's limits.`;
  }
  const when = job.nextDueAt ? ` ${how === "edited" ? "Next" : "First"} run ${fmtRun(new Date(job.nextDueAt), browserTimeZone())}.` : "";
  return `${job.agent}: ${kindLabel(job)}.${when}`;
}

/** Floating toast after a create, an edit or a Run now; says plainly when a Run now has to wait, and a warning keeps it open. */
export function JobToast({ done, onClose, link = true }: { done: JobDone | null; onClose: () => void; link?: boolean }) {
  const { error, loaded } = useInbox();
  const budget = useApi<BudgetView>(done?.how === "started" ? "/api/budget" : null);
  if (!done) return null;
  const state = done.how === "started" ? runWait(hostState(error, loaded), budget.data?.state.level, done.job, !!(budget.data || budget.error)) : null;
  const pending = state === "pending";
  const wait = pending ? null : state;
  return (
    <div className="fixed inset-x-4 bottom-4 z-50 sm:left-auto sm:w-96 [&>div]:bg-card [&>div]:shadow-lg">
      <NoticeBar tone={done.warning || wait ? "warning" : pending ? "info" : "success"} onClose={onClose}>
        <p className="flex items-center gap-1.5 font-medium"><CircleCheck aria-hidden className="size-4" />{pending ? `Run requested for job ${done.job.id}` : `Job ${done.job.id} ${wait ? WAIT_TITLE[wait] : TITLE[done.how]}`}</p>
        <p className="text-xs">{pending ? "Checking the host and the budget…" : doneText(done, wait)}</p>
        {done.warning && <p className="mt-1 text-xs">{done.warning}</p>}
        {link && <a className="mt-1 inline-flex min-h-9 items-center underline underline-offset-2 max-sm:min-h-11" href={hashHref(`/jobs/${done.job.id}`)}>Open job</a>}
      </NoticeBar>
    </div>
  );
}
