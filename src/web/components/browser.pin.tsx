import { Radio } from "lucide-react";
import type { StepRow } from "../../server/browser.steps.ts";
import { stepFacts } from "@/components/browser.steps.tsx";
import { clock, thumbUrl, useThumbSrc } from "@/components/browser.history.timeline.tsx";
import { Button } from "@/components/ui/button.tsx";

function Picture({ row }: { row: StepRow }) {
  const src = useThumbSrc(thumbUrl(row.session, row.thumb!));
  return src
    ? <img src={src} alt={`The page after ${row.verb}`} className="max-h-full max-w-full object-contain object-top" />
    : <p className="text-sm text-muted-foreground">Loading the picture…</p>;
}

/** One past step laid over the live view: its picture (when the step took one) and what it did, until "Back to live". */
export function PinnedStep({ row, onLive }: { row: StepRow; onLive: () => void }) {
  const facts = stepFacts(row);
  return (
    <section aria-label="Pinned step" className="absolute inset-0 z-10 flex flex-col bg-background">
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-muted p-1">
        {row.thumb ? <Picture row={row} /> : <p className="text-sm text-muted-foreground">This step took no picture.</p>}
      </div>
      <div className="flex flex-none flex-wrap items-center gap-x-2 gap-y-1 border-t px-3 py-1.5 text-xs">
        <span className="rounded bg-muted px-1.5 py-0.5 font-medium">Pinned</span>
        <time dateTime={new Date(row.ts).toISOString()} className="font-mono text-muted-foreground">{clock(row.ts)}</time>
        <span className="font-mono font-medium">{row.verb}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground" title={row.target}>{row.target}</span>
        <span className="text-muted-foreground">{row.result === "denied" ? `refused${row.reason ? ` · ${row.reason}` : ""}` : facts}</span>
        <Button size="sm" onClick={onLive}><Radio aria-hidden />Back to live</Button>
      </div>
    </section>
  );
}
