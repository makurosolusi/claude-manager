import { useEffect, useRef, useState } from "react";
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
import { trapTab } from "@/lib/dialog.focus.ts";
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

/** Below Tailwind's `lg` the detail is a full-screen sheet over the list. */
const SHEET_QUERY = "not all and (min-width: 64rem)";

/**
 * On a phone the detail is a modal dialog: focus moves into it when it opens, Tab stays inside it, Esc closes it, and
 * focus returns to the row that opened it. Beside the list (desktop) it is a plain region and leaves focus alone.
 */
function useSheet(onClose: () => void) {
  const ref = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [sheet] = useState(() => typeof matchMedia === "function" && matchMedia(SHEET_QUERY).matches);
  useEffect(() => {
    if (!sheet) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
      else if (ref.current) trapTab(ref.current, e);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (opener?.isConnected) opener.focus();
    };
  }, [sheet]);
  return { ref, props: sheet ? { role: "dialog", "aria-modal": true, tabIndex: -1 } : {} };
}

interface DetailProps { session: Listed; managers: readonly HistoryManager[]; onBack: () => void }

/** One session opened from the list: who, how it ended and why, and its steps. On a phone it is a full-screen sheet with Back to the list. */
export function HistoryDetail({ session: s, managers, onBack }: DetailProps) {
  const { data, error, loading } = useApi<{ rows: StepRow[] }>(historyUrl(s.id));
  const bad = problems(s);
  const sheet = useSheet(onBack);
  return (
    <section ref={sheet.ref} aria-label="Session detail" {...sheet.props} className={cn("flex min-w-0 flex-col gap-3", "max-lg:fixed max-lg:inset-0 max-lg:overflow-y-auto max-lg:bg-background max-lg:p-4", "max-lg:z-(--z-overlay)", "lg:rounded-lg lg:border lg:bg-card lg:p-4")}>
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
