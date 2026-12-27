import { CircleCheck, OctagonX, TriangleAlert } from "lucide-react";
import { useState } from "react";
import type { StepRow } from "../../server/browser.steps.ts";
import { BrowserLightbox } from "@/components/browser.lightbox.tsx";
import { clock, Thumb, thumbUrl } from "@/components/browser.history.timeline.tsx";
import { collapseRows, stepFacts } from "@/components/browser.steps.tsx";
import { stepLabel } from "@/lib/browser.labels.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { stillsOf } from "@/lib/use.browser.steps.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { none: "This session saved no steps.", steps: "Steps", openAfter: (label: string) => `Open the page after: ${label}` },
  { none: "Sesi ini tidak menyimpan langkah apa pun.", steps: "Langkah", openAfter: (label) => `Buka halaman setelah: ${label}` },
);

const OUTCOME = {
  ok: { icon: CircleCheck, tone: TONE_CLASSES.success.text },
  error: { icon: OctagonX, tone: TONE_CLASSES.danger.text },
  denied: { icon: TriangleAlert, tone: TONE_CLASSES.warning.text },
} as const;
const TINT = { ok: "", error: "bg-tone-danger-bg/50", denied: "bg-tone-warning-bg/50" } as const;

/** A closed session's steps, oldest first, as sentences on a time rail; repeats fold into one with a count, and a step with a picture shows it (click for large). */
export function HistorySteps({ rows }: { rows: readonly StepRow[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const stills = stillsOf(rows);
  const show = (r: StepRow) => { const i = stills.findIndex((s) => s.n === r.n); if (i >= 0) setOpen(i); };
  const t = SAY();
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">{t.none}</p>;
  return (
    <>
      <ol aria-label={t.steps} className="flex flex-col">
        {collapseRows(rows).map(({ row, count }) => {
          const label = stepLabel(row);
          const facts = stepFacts({ ms: row.ms, net: row.net, pageErr: row.pageErr });
          const { icon: Outcome, tone } = OUTCOME[row.result];
          return (
            <li key={row.n} data-result={row.result} className={cn("relative flex gap-3 rounded-md py-2 pr-2 pl-6", TINT[row.result])}>
              <span aria-hidden className="absolute top-0 bottom-0 left-2.5 w-px bg-border" />
              <Outcome aria-hidden className={cn("absolute top-3 left-1 size-3.5 shrink-0 rounded-full bg-background", tone)} />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <p className="text-sm text-foreground">{label}{count > 1 && <span className="ml-1.5 rounded bg-muted px-1 text-xs tabular-nums">×{count}</span>}</p>
                <p className="text-xs text-muted-foreground tabular-nums"><time dateTime={new Date(row.ts).toISOString()}>{clock(row.ts)}</time>{facts && ` · ${facts}`}</p>
              </div>
              {row.thumb && (
                <button type="button" onClick={() => show(row)} aria-label={t.openAfter(label)} className="flex-none rounded focus-ring">
                  <Thumb url={thumbUrl(row.session, row.thumb)} alt="" />
                </button>
              )}
            </li>
          );
        })}
      </ol>
      {open !== null && <BrowserLightbox stills={stills} at={open} onStep={setOpen} onClose={() => setOpen(null)} />}
    </>
  );
}
