import { ArrowLeft, CircleAlert } from "lucide-react";
import type { StepRow } from "../../server/browser.steps.ts";
import type { HistoryFailure } from "../../browser/browser.history.ts";
import { DriverName, OutcomePill, problems, whenText, type HistoryManager, type Listed } from "@/components/browser.history.list.tsx";
import { HistorySteps } from "@/components/browser.history.steps.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { useApi } from "@/lib/api.client.ts";
import { failureText, placeLabel, stepLabel } from "@/lib/browser.labels.ts";
import { driverOf } from "@/lib/browser.who.ts";
import { cn } from "@/lib/cn.ts";
import { fmtDuration, plural } from "@/lib/format.ts";

/** Where one session's saved steps are read (src/server/browser.history.api.ts). */
export const historyUrl = (id: string) => `/api/browser/history/${encodeURIComponent(id)}`;

type FailedStep = Pick<StepRow, "verb" | "result" | "reason" | "arg" | "target" | "to" | "timeoutMs">;

/** The step a failed session ended on: the saved row once the steps are loaded (it knows a refusal from an error), else the summary's copy. */
export function failedStep(failure: HistoryFailure, rows: readonly StepRow[] | undefined): FailedStep {
  const row = rows?.findLast((r) => r.verb !== "close" && r.result !== "ok");
  return row ?? { ...failure, result: "error" };
}

/** The callout at the top of a failed session: why, the step in words, and the page it was on. */
export function FailureCallout({ step }: { step: FailedStep }) {
  const place = placeLabel(step.to || step.target);
  return (
    <div role="note" aria-label="Why it failed" className="flex gap-2.5 rounded-lg border border-tone-danger-border bg-tone-danger-bg px-3 py-2.5">
      <CircleAlert aria-hidden className="mt-0.5 size-4 flex-none text-tone-danger-fg" />
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="text-sm font-semibold text-tone-danger-fg">Failed: {failureText(step)}</p>
        <p className="text-sm text-foreground">{stepLabel(step)}{place && <span className="text-muted-foreground"> on {place}</span>}</p>
      </div>
    </div>
  );
}

interface DetailProps { session: Listed; managers: readonly HistoryManager[]; onBack: () => void }

/** One session opened from the list: who, how it ended and why, and its steps. On a phone it is a full-screen sheet with Back to the list. */
export function HistoryDetail({ session: s, managers, onBack }: DetailProps) {
  const { data, error, loading } = useApi<{ rows: StepRow[] }>(historyUrl(s.id));
  const bad = problems(s);
  return (
    <section aria-label="Session detail" className={cn("flex min-w-0 flex-col gap-3", "max-lg:fixed max-lg:inset-0 max-lg:overflow-y-auto max-lg:bg-background max-lg:p-4", "max-lg:z-(--z-overlay)", "lg:rounded-lg lg:border lg:bg-card lg:p-4")}>
      <Button size="sm" variant="outline" onClick={onBack} className="min-h-11 w-fit lg:hidden"><ArrowLeft aria-hidden />Back to sessions</Button>
      <header className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2 text-sm"><DriverName driver={driverOf(s.by, managers, s.agent)} /><OutcomePill outcome={s.outcome} /></div>
        <p className="text-xs text-muted-foreground tabular-nums">{whenText(s.firstTs)} · {fmtDuration(s.durationMs)} · {plural(s.actions, "step")} · profile {s.profile}</p>
        {bad.length > 0 && <p className="text-xs font-medium text-tone-danger-fg">{bad.join(" · ")}</p>}
      </header>
      {s.failure && <FailureCallout step={failedStep(s.failure, data?.rows)} />}
      {error && !data ? <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load the steps. {error.message}</p>
        : loading || !data ? <Skeleton label="Loading the steps" rows={5} />
        : <HistorySteps rows={data.rows} />}
    </section>
  );
}
