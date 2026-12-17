import { CircleCheck, CircleStop, CircleX, CirclePause, LoaderCircle, type LucideIcon } from "lucide-react";
import { Popover } from "@/components/ui/popover.tsx";
import { CHIP_CLICKABLE } from "@/components/shell.chip.tsx";
import { Elapsed } from "@/components/workspace.team.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtTime } from "@/lib/format.ts";
import { fmtSpan, stepWords } from "@/lib/workspace.turn.ts";
import type { Chip, ChipState } from "@/lib/activity.strip.ts";

/** Icon, tone and plain word per state; the word and icon carry the meaning, the colour only backs them up. */
const VIEW: Record<ChipState, { icon: LucideIcon; tone: string; word: string }> = {
  running: { icon: LoaderCircle, tone: "text-tone-info-fg motion-safe:animate-spin", word: "Working" },
  done: { icon: CircleCheck, tone: "text-tone-success-fg", word: "Done" },
  failed: { icon: CircleX, tone: "text-tone-danger-fg", word: "Failed" },
  blocked: { icon: CirclePause, tone: "text-tone-warning-fg", word: "Blocked" },
  stopped: { icon: CircleStop, tone: "text-muted-foreground", word: "Stopped" },
};

/** Longest report summary the popover shows before it scrolls. */
const RESULT_MAX_H = "max-h-40";

const Time = ({ chip: c }: { chip: Chip }) =>
  c.state === "running" || c.state === "blocked" || !c.endedAt ? <Elapsed since={c.startedAt} /> : <span className="tabular-nums">{fmtSpan(Date.parse(c.endedAt) - Date.parse(c.startedAt))}</span>;

function Details({ chip: c, onOpenWorker }: { chip: Chip; onOpenWorker?: (taskId: string) => void }) {
  const v = VIEW[c.state];
  return (
    <div className="flex w-72 max-w-full flex-col gap-2 p-3 text-sm">
      <p className="font-medium break-words">{c.title}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">Who</dt><dd className="truncate">{c.nick}{c.nick !== c.role && ` · ${c.role}`}</dd>
        <dt className="text-muted-foreground">State</dt><dd className="flex items-center gap-1"><v.icon aria-hidden className={cn("size-3.5", v.tone)} />{v.word}</dd>
        <dt className="text-muted-foreground">Last step</dt><dd>{stepWords(c.lastTool)}</dd>
        <dt className="text-muted-foreground">Started</dt><dd>{fmtTime(c.startedAt)}</dd>
      </dl>
      {c.result && <p className={cn("overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap", RESULT_MAX_H)}>{c.result}</p>}
      {onOpenWorker && <button type="button" onClick={() => onOpenWorker(c.taskId)} className={cn("self-start rounded-md border px-2 py-1 text-xs max-sm:min-h-11", CHIP_CLICKABLE)}>Open live view</button>}
    </div>
  );
}

/** One worker: a chip (inline) or a full-width row (the expanded list); a click opens its details in a popover. */
export function WorkerPopover({ chip: c, row, onOpenWorker }: { chip: Chip; row?: boolean; onOpenWorker?: (taskId: string) => void }) {
  const v = VIEW[c.state];
  return (
    <Popover label={`${c.nick}: ${c.title}`} trigger={(p) => (
      <button type="button" aria-haspopup="dialog" aria-label={`${c.nick}, ${c.title}, ${v.word}`} {...p}
        className={cn("flex min-h-8 min-w-0 items-center gap-1.5 rounded-full border bg-background px-2 py-0.5 text-xs aria-expanded:bg-accent max-sm:min-h-11", row ? "w-full rounded-md" : "max-w-full sm:max-w-60", CHIP_CLICKABLE)}>
        <v.icon aria-hidden className={cn("size-3.5 shrink-0", v.tone)} />
        <span className="shrink-0 font-medium">{c.nick}</span>
        <span className="min-w-0 flex-1 truncate text-left text-muted-foreground">{c.title}</span>
        {row && <span className="shrink-0 text-muted-foreground">{v.word}</span>}
        <span className="shrink-0 text-muted-foreground"><Time chip={c} /></span>
      </button>
    )}>
      <Details chip={c} onOpenWorker={onOpenWorker} />
    </Popover>
  );
}

/** The "+N" chip: opens the workers that did not fit inline. */
export function MoreChip({ hidden, onOpenWorker }: { hidden: readonly Chip[]; onOpenWorker?: (taskId: string) => void }) {
  return (
    <Popover label={`${hidden.length} more workers`} trigger={(p) => (
      <button type="button" aria-haspopup="dialog" aria-label={`${hidden.length} more workers`} {...p}
        className={cn("flex min-h-8 items-center rounded-full border bg-background px-2.5 text-xs font-medium aria-expanded:bg-accent max-sm:min-h-11", CHIP_CLICKABLE)}>+{hidden.length}</button>
    )}>
      <ul className="flex w-72 max-w-full flex-col gap-1.5 p-2">
        {hidden.map((c) => <li key={c.taskId}><WorkerPopover chip={c} row onOpenWorker={onOpenWorker} /></li>)}
      </ul>
    </Popover>
  );
}
