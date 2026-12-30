import { useEffect } from "react";
import { DRIVE_PLAN_CONFIRM_MS } from "../../host/drive.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { inToaster } from "@/components/toaster.tsx";

// T-857: the one confirmation card of a drive plan. It lists the steps in plain words; Run starts them, Cancel, Esc (handled
// by the drive layer) or DRIVE_PLAN_CONFIRM_MS without an answer cancels. Marked for the owner only, so a drive op can never press Run.

export type PlanAsk = { by: string; steps: string[]; answer: (run: boolean) => void };

export function DrivePlanCard({ ask }: { ask: PlanAsk }) {
  useEffect(() => {
    const t = setTimeout(() => ask.answer(false), DRIVE_PLAN_CONFIRM_MS);
    return () => clearTimeout(t);
  }, [ask]);
  return inToaster("toasts", (
    <div role="alertdialog" aria-label={`${ask.by} wants to do ${ask.steps.length} steps`} data-drive="owner"
      className="pointer-events-auto w-full min-w-0 rounded-xl border bg-card p-3 text-sm text-card-foreground shadow-lg [overflow-wrap:anywhere] motion-safe:transition motion-safe:duration-200 motion-safe:starting:-translate-y-3 motion-safe:starting:opacity-0">
      <p className="font-medium">{ask.by} wants to do this for you:</p>
      <ol className="mt-2 list-decimal space-y-1 pl-5">
        {ask.steps.map((s, i) => <li key={i}>{s}</li>)}
      </ol>
      <div className="mt-3 flex gap-2">
        <Button size="xs" onClick={() => ask.answer(true)} autoFocus>Run</Button>
        <Button size="xs" variant="outline" onClick={() => ask.answer(false)}>Cancel</Button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Esc cancels; you can Undo or Stop while it runs.</p>
    </div>
  ));
}
