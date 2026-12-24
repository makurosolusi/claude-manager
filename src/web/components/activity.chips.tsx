import { CircleCheck, CircleStop, CircleX, CirclePause, type LucideIcon } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { actOfTool } from "@/lib/act.ts";
import { Popover } from "@/components/ui/popover.tsx";
import { CHIP_CLICKABLE } from "@/components/shell.chip.tsx";
import { Elapsed } from "@/components/workspace.team.tsx";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";
import { fmtInt, fmtTime } from "@/lib/format.ts";
import { plainTaskTitle } from "@/lib/worker.title.ts";
import { fmtSpan, stepWords } from "@/lib/workspace.turn.ts";
import type { Chip, ChipState } from "@/lib/activity.strip.ts";

const SAY = words(
  {
    state: { running: "Working", done: "Done", failed: "Failed", blocked: "Blocked", stopped: "Stopped" },
    who: "Who", stateLabel: "State", lastStep: "Last step", started: "Started", live: "Open live view", more: (n: number) => `+${n} more`,
    moreHelpers: (n: number) => `${n} more helpers`,
  },
  {
    state: { running: "Bekerja", done: "Selesai", failed: "Gagal", blocked: "Terblokir", stopped: "Dihentikan" },
    who: "Siapa", stateLabel: "Status", lastStep: "Langkah terakhir", started: "Mulai", live: "Buka tampilan langsung", more: (n) => `+${fmtInt(n)} lagi`,
    moreHelpers: (n) => `${fmtInt(n)} pembantu lagi`,
  },
);

/** Icon and tone per state; the word (in `SAY`) and icon carry the meaning, the colour only backs them up. */
const VIEW: Record<Exclude<ChipState, "running">, { icon: LucideIcon; tone: string }> = {
  done: { icon: CircleCheck, tone: "text-tone-success-fg" },
  failed: { icon: CircleX, tone: "text-tone-danger-fg" },
  blocked: { icon: CirclePause, tone: "text-tone-warning-fg" },
  stopped: { icon: CircleStop, tone: "text-muted-foreground" },
};

/** A running worker shows the picture of what it does now, an ended or blocked one its state icon. */
function StateIcon({ chip: { state, lastTool } }: { chip: Chip }) {
  if (state === "running") return <ActMark act={actOfTool(lastTool)} />;
  const v = VIEW[state];
  return <v.icon aria-hidden className={cn("size-3.5 shrink-0", v.tone)} />;
}

/** Longest report summary the popover shows before it scrolls. */
const RESULT_MAX_H = "max-h-40";
/** The chip shows its time only when nick, a ~24ch title and the time all fit (a 220px grid cell holds just nick and title). */
const CHIP_TIME_ROOM = "hidden @[20rem]/chip:inline";

/** Elapsed or run time; nothing when a start or end time is missing or unreadable (never "NaNh NaNm"). */
export function Time({ chip: c }: { chip: Chip }) {
  if (Number.isNaN(Date.parse(c.startedAt))) return null;
  if (c.state === "running" || c.state === "blocked" || !c.endedAt) return <Elapsed since={c.startedAt} />;
  const ms = Date.parse(c.endedAt) - Date.parse(c.startedAt);
  return Number.isNaN(ms) ? null : <span className="tabular-nums">{fmtSpan(ms)}</span>;
}

function Details({ chip: c, onOpenWorker }: { chip: Chip; onOpenWorker?: (taskId: string) => void }) {
  const t = SAY();
  return (
    <div className="flex w-72max-w-full flex-col gap-2 p-3 text-sm">
      <p className="font-medium break-words">{plainTaskTitle(c.title)}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-foreground">{t.who}</dt><dd className="truncate">{c.nick}{c.nick !== c.role && ` · ${c.role}`}</dd>
        <dt className="text-muted-foreground">{t.stateLabel}</dt><dd className="flex items-center gap-1"><StateIcon chip={c} />{t.state[c.state]}</dd>
        <dt className="text-muted-foreground">{t.lastStep}</dt><dd>{stepWords(c.lastTool)}</dd>
        <dt className="text-muted-foreground">{t.started}</dt><dd>{fmtTime(c.startedAt)}</dd>
      </dl>
      {c.result && <p className={cn("overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap", RESULT_MAX_H)}>{c.result}</p>}
      {onOpenWorker && <button type="button" onClick={() => onOpenWorker(c.taskId)} className={cn("self-start rounded-md border px-2 py-1 text-xs max-sm:min-h-11", CHIP_CLICKABLE)}>{t.live}</button>}
    </div>
  );
}

/** One worker: a chip (inline) or a full-width row (the expanded list); a click opens its details in a popover. */
export function WorkerPopover({ chip: c, row, onOpenWorker }: { chip: Chip; row?: boolean; onOpenWorker?: (taskId: string) => void }) {
  const word = SAY().state[c.state];
  return (
    <Popover label={`${c.nick}: ${plainTaskTitle(c.title)}`} trigger={(p) => (
      <button type="button" aria-haspopup="dialog" aria-label={`${c.nick}, ${plainTaskTitle(c.title)}, ${word}`}{...p} title={c.title}
        className={cn("@container/chip flex min-h-8 min-w-0 items-center gap-1.5 rounded-full border bg-background px-2 py-0.5 text-xs aria-expanded:bg-accent max-sm:min-h-11", row ? "w-full rounded-md" : "w-full", CHIP_CLICKABLE)}>
        <StateIcon chip={c} />
        <span className="shrink-0 font-medium">{c.nick}</span>
        <span className="min-w-0 flex-1 truncate text-left text-muted-foreground">{plainTaskTitle(c.title)}</span>
        {row && <span className="shrink-0 text-muted-foreground">{word}</span>}
        {/* A narrow chip gives the title its room (about 24ch) first; the time is in the popover then. */}
        <span className={cn("shrink-0 text-muted-foreground", !row && CHIP_TIME_ROOM)}><Time chip={c} /></span>
      </button>
    )}>
      <Details chip={c} onOpenWorker={onOpenWorker} />
    </Popover>
  );
}

/** The "+N more" chip: opens the full team list (the strip's Team list) with the workers that did not fit. */
export function MoreChip({ count, expanded, controls, onClick }: { count: number; expanded: boolean; controls: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={SAY().moreHelpers(count)} aria-expanded={expanded} aria-controls={controls} onClick={onClick}
      className={cn("flex min-h-8 w-full items-center justify-center rounded-full border bg-background px-2.5 text-xs font-medium aria-expanded:bg-accent max-sm:min-h-11", CHIP_CLICKABLE)}>{SAY().more(count)}</button>
  );
}
