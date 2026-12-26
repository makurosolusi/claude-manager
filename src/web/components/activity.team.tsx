import { useEffect, useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { words } from "../../lang/lang.ts";
import type { ChangeEntry } from "../../host/shadow.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import { MoreChip, WorkerPopover } from "@/components/activity.chips.tsx";
import { TurnOutcome } from "@/components/activity.outcome.tsx";
import { CHIP_CLICKABLE } from "@/components/shell.chip.tsx";
import { SpeakerFace } from "@/components/workspace.speaker.tsx";
import { cn } from "@/lib/cn.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { allChips, chipCapacity, CHIP_COLUMNS_GUESS, CHIP_GAP_PX, CHIP_MIN_PX, gridColumns, inlineChips, outcomeLine, splitChips, toggleLabel, turnEntries } from "@/lib/activity.strip.ts";
import { CompactTeamStrip } from "@/components/activity.team.compact.tsx";
import { watchWidth } from "@/lib/workspace.layout.ts";
import type { Speaker } from "@/lib/workspace.persona.ts";
import { speakerName } from "@/lib/workspace.persona.ts";
import { roleName } from "@/lib/roles.words.ts";
import { taskText } from "@/lib/workspace.team.ts";
import type { Mood, Outcome } from "@/lib/workspace.turn.ts";
import type { PoolAgent } from "../../server/divisions.types.ts";

const SAY = words({ region: "Team activity", everyone: "Everyone on this team", helpers: "Helpers" }, { region: "Kegiatan tim", everyone: "Semua anggota tim ini", helpers: "Helper" });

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
  /** `slim`: one small "N working" chip that opens the detail; `alert`: only a line for a worker that needs the owner. */
  compact?: "slim" | "alert";
}

/**
 * Above the composer: the manager and a labeled Team toggle on top, the worker chips in a full-width grid under them (two rows,
 * then "+N more", which opens the Team list of every worker);
 * once nothing runs, the turn's outcome and a "View changes" button. Nothing to say, nothing shown.
 * With `compact` (the Overview's Running widget already shows the team, or the dock is closed) it is one slim line instead.
 */
export function TeamStrip(p: TeamStripProps) {
  return p.compact ? <CompactTeamStrip {...p} compact={p.compact} /> : <FullTeamStrip {...p} />;
}

function FullTeamStrip(p: TeamStripProps) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const [grid, setGrid] = useState<HTMLElement | null>(null);
  const [columns, setColumns] = useState(CHIP_COLUMNS_GUESS);
  useEffect(() => (grid ? watchWidth(grid, (px) => setColumns(gridColumns(px))) : undefined), [grid]);
  const now = useNow(SECOND_TICK_MS);
  const nickOf = (type: string) => roleName(type, p.pool);
  const chips = allChips(p.workers, nickOf).map((c) => ({ ...c, title: taskText(c.title, p.hidePaths) }));
  const working = chips.filter((c) => c.state === "running" || c.state === "blocked").length;
  const inline = inlineChips(chips, now);
  const { shown, hidden } = splitChips(inline, chipCapacity(inline.length, columns));
  const changes = outcomeLine(turnEntries(p.entries, p.lastUserId));
  const showOutcome = !p.live && !!p.outcome && !!(p.summary || changes);
  if (!p.live && !showOutcome && !shown.length) return null;
  return (
    <section aria-label={SAY().region} className="flex min-w-0 flex-col gap-1.5 rounded-xl border bg-card/80 px-2.5 py-1.5 text-xs shadow-xs backdrop-blur">
      <div className="flex min-w-0 items-center justify-between gap-x-2">
        {p.live && (
          <span className="flex min-w-0 items-center gap-2">
            <SpeakerFace speaker={p.speaker} size={22} mood={p.mood} />
            <span className="truncate font-medium">{speakerName(p.speaker)}<span className="font-normal text-muted-foreground"> · {p.label}</span></span>
          </span>
        )}
        {chips.length > 0 && (
          <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((o) => !o)}
            className={cn("ml-auto inline-flex min-h-8 shrink-0 items-center gap-1 rounded-full px-2.5 font-medium text-muted-foreground hover:text-foreground max-sm:min-h-11", CHIP_CLICKABLE)}>
            {toggleLabel(working, open)}
            <ChevronDown aria-hidden className={cn("size-3.5 motion-safe:transition-transform", open && "rotate-180")} />
          </button>
        )}
      </div>
      {shown.length > 0 && (
        <ul ref={setGrid} aria-label={SAY().helpers} style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${CHIP_MIN_PX}px), 1fr))`, gap: CHIP_GAP_PX }} className="grid min-w-0 items-center">
          {shown.map((c) => <li key={c.taskId} className="min-w-0"><WorkerPopover chip={c} onOpenWorker={p.onOpenWorker} /></li>)}
          {hidden.length > 0 && <li className="min-w-0"><MoreChip count={hidden.length} expanded={open} controls={listId} onClick={() => setOpen(true)} /></li>}
        </ul>
      )}
      {open && (
        <ul id={listId} aria-label={SAY().everyone} className="flex max-h-60 flex-col gap-1.5 overflow-auto border-t pt-1.5">
          {chips.map((c) => <li key={c.taskId}><WorkerPopover chip={c} row onOpenWorker={p.onOpenWorker} /></li>)}
        </ul>
      )}
      {showOutcome && <TurnOutcome outcome={p.outcome!} summary={p.summary} changes={changes} onOpenChanges={p.onOpenChanges} />}
    </section>
  );
}
