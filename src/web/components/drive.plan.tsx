import { useEffect } from "react";
import { Info, X } from "lucide-react";
import { DRIVE_PLAN_CONFIRM_MS } from "../../host/drive.types.ts";
import { CARD, CLOSE, COLUMN, LEAD, QUIET_CLOSE, SAY as CLOSE_SAY } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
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
      className={cn("pointer-events-auto flex w-full min-w-0 items-start gap-3 text-sm", CARD, "motion-safe:transition motion-safe:duration-200 motion-safe:starting:-translate-y-3 motion-safe:starting:opacity-0")}>
      <span aria-hidden className={LEAD}><Info className={cn("size-4", TONE_CLASSES.info.text)} /></span>
      <div className={COLUMN}>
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
      <button type="button" aria-label={CLOSE_SAY().dismiss} onClick={() => ask.answer(false)} className={cn(CLOSE, QUIET_CLOSE)}><X aria-hidden className="size-4" /></button>
    </div>
  ));
}
