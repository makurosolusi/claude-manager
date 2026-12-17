import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { ChangeEntry } from "../../host/shadow.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import { MoreChip, WorkerPopover } from "@/components/activity.chips.tsx";
import { TurnOutcome } from "@/components/activity.outcome.tsx";
import { CHIP_CLICKABLE } from "@/components/shell.chip.tsx";
import { SpeakerFace } from "@/components/workspace.speaker.tsx";
import { cn } from "@/lib/cn.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { allChips, inlineChips, outcomeLine, splitChips, toggleLabel, turnEntries } from "@/lib/activity.strip.ts";
import type { Speaker } from "@/lib/workspace.persona.ts";
import { personaFor } from "@/lib/workspace.persona.ts";
import { taskText } from "@/lib/workspace.team.ts";
import type { Mood, Outcome } from "@/lib/workspace.turn.ts";
import type { PoolAgent } from "../../server/divisions.types.ts";

export interface TeamStripProps {
  speaker: Speaker;
  live: boolean;
  mood: Mood;
  label: string;
  summary?: string;
  outcome?: Outcome | null;
  /** This manager's workers (all of them), the team's roster for nicknames, and the project's change entries. */
  workers: readonly WorkerView[] | null;
  pool: readonly PoolAgent[];
  entries: readonly ChangeEntry[];
  /** The owner message the last reply answers; its changes make the outcome line. */
  lastUserId?: string | null;
  hidePaths?: boolean;
  onOpenWorker?: (taskId: string) => void;
  onOpenChanges: (entryId: string) => void;
}

/**
 * Above the composer: worker chips (at most four, then "+N") with a labeled Team toggle that lists every worker;
 * once nothing runs, the turn's outcome and a "View changes" button. Nothing to say, nothing shown.
 */
export function TeamStrip(p: TeamStripProps) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const now = useNow(SECOND_TICK_MS);
  const nickOf = (type: string) => personaFor(type, p.pool).nickname;
  const chips = allChips(p.workers, nickOf).map((c) => ({ ...c, title: taskText(c.title, p.hidePaths) }));
  const working = chips.filter((c) => c.state === "running" || c.state === "blocked").length;
  const { shown, hidden } = splitChips(inlineChips(chips, now));
  const changes = outcomeLine(turnEntries(p.entries, p.lastUserId));
  const showOutcome = !p.live && !!p.outcome && !!(p.summary || changes);
  if (!p.live && !showOutcome && !shown.length) return null;
  return (
    <section aria-label="Team activity" className="flex min-w-0 flex-col gap-1.5 rounded-xl border bg-card/80 px-2.5 py-1.5 text-xs shadow-xs backdrop-blur">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
        {p.live && (
          <span className="flex min-w-0 max-w-full items-center gap-2">
            <SpeakerFace speaker={p.speaker} size={22} mood={p.mood} />
            <span className="truncate font-medium">{p.speaker.nickname}<span className="font-normal text-muted-foreground"> · {p.label}</span></span>
          </span>
        )}
        {shown.length > 0 && (
          <ul aria-label="Workers" className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {shown.map((c) => <li key={c.taskId} className="min-w-0 max-w-full"><WorkerPopover chip={c} onOpenWorker={p.onOpenWorker} /></li>)}
            {hidden.length > 0 && <li><MoreChip hidden={hidden} onOpenWorker={p.onOpenWorker} /></li>}
          </ul>
        )}
        {chips.length > 0 && (
          <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((o) => !o)}
            className={cn("ml-auto inline-flex min-h-8 shrink-0 items-center gap-1 rounded-full px-2.5 font-medium text-muted-foreground hover:text-foreground max-sm:min-h-11", CHIP_CLICKABLE)}>
            {toggleLabel(working, open)}
            <ChevronDown aria-hidden className={cn("size-3.5 motion-safe:transition-transform", open && "rotate-180")} />
          </button>
        )}
      </div>
      {open && (
        <ul id={listId} aria-label="Everyone on this team" className="flex max-h-60 flex-col gap-1.5 overflow-auto border-t pt-1.5">
          {chips.map((c) => <li key={c.taskId}><WorkerPopover chip={c} row onOpenWorker={p.onOpenWorker} /></li>)}
        </ul>
      )}
      {showOutcome && <TurnOutcome outcome={p.outcome!} summary={p.summary} changes={changes} onOpenChanges={p.onOpenChanges} />}
    </section>
  );
}
