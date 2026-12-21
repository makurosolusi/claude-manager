import { useEffect } from "react";
import { DRIVE_PLAN_CONFIRM_MS } from "../../host/drive.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { Z } from "@/lib/layers.ts";

// T-857: the one confirmation card of a drive plan. It lists the steps in plain words; Run starts them, Cancel, Esc (handled
// by the drive layer) or DRIVE_PLAN_CONFIRM_MS without an answer cancels. Marked for the owner only, so a drive op can never press Run.

export type PlanAsk = { by: string; steps: string[]; answer: (run: boolean) => void };

export function DrivePlanCard({ ask }: { ask: PlanAsk }) {
  useEffect(() => {
    const t = setTimeout(() => ask.answer(false), DRIVE_PLAN_CONFIRM_MS);
    return () => clearTimeout(t);
  }, [ask]);
  return (
    <div role="alertdialog" aria-label={`${ask.by} wants to do ${ask.steps.length} steps`} data-drive="owner"
      className={`fixed bottom-24 right-4 w-[min(24rem,calc(100vw-2rem))] rounded-lg border bg-popover p-4 text-sm text-popover-foreground shadow-lg ${Z.toast}`}>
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
  );
}
