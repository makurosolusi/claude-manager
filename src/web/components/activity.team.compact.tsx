import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, CirclePause } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";
import { WorkerPopover } from "@/components/activity.chips.tsx";
import { TurnOutcome } from "@/components/activity.outcome.tsx";
import type { TeamStripProps } from "@/components/activity.team.tsx";
import { CHIP_CLICKABLE } from "@/components/shell.chip.tsx";
import { SpeakerFace } from "@/components/workspace.speaker.tsx";
import { cn } from "@/lib/cn.ts";
import { takeEscape } from "@/lib/escape.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { allChips, chipState, type Chip, inlineChips, outcomeLine, turnEntries } from "@/lib/activity.strip.ts";
import { speakerName } from "@/lib/workspace.persona.ts";
import { roleName } from "@/lib/roles.words.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { plainTaskTitle } from "@/lib/worker.title.ts";

const SAY = words(
  {
    slim: (working: number, live: boolean) => (working > 0 ? `${working} working` : live ? "Working" : "Last turn"),
    waiting: "is waiting for you", stuck: "seems stuck", needs: "Team needs you", more: (n: number) => ` · +${n} more`, open: "Open", region: "Team activity", everyone: "Everyone on this team",
  },
  {
    slim: (working, live) => (working > 0 ? `${fmtInt(working)} bekerja` : live ? "Bekerja" : "Giliran terakhir"),
    waiting: "menunggu Anda", stuck: "sepertinya macet", needs: "Tim menunggu Anda", more: (n) => ` · +${fmtInt(n)} lagi`, open: "Buka", region: "Kegiatan tim", everyone: "Semua anggota tim ini",
  },
);

/** The slim chip's words: how many work, else that the manager is busy, else the last turn. */
export const slimLabel = (working: number, live: boolean): string => SAY().slim(working, live);

/** Esc, or a press outside the strip, collapses the detail. */
export const dismisses = (key: string | null, inside: boolean): boolean => key === "Escape" || (key === null && !inside);

/** Closes `open` on Esc or a click outside `ref`. */
function useDismiss(open: boolean, ref: React.RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (dismisses(e.key, true) && takeEscape(e)) close(); };
    const down = (e: PointerEvent) => { if (ref.current && dismisses(null, ref.current.contains(e.target as Node))) close(); };
    addEventListener("keydown", key);
    addEventListener("pointerdown", down);
    return () => { removeEventListener("keydown", key); removeEventListener("pointerdown", down); };
  }, [open, ref, close]);
}

/** The compact strip: `alert` shows only a worker that is stuck or waiting on the owner; `slim` is one small chip that opens the detail. */
export function CompactTeamStrip(p: TeamStripProps & { compact: "slim" | "alert" }) {
  const now = useNow(SECOND_TICK_MS);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLElement>(null);
  const listId = useId();
  useDismiss(open, box, () => setOpen(false));
  const nickOf = (type: string) => roleName(type, p.pool);
  const chips = allChips(p.workers, nickOf).map((c) => ({ ...c, title: taskText(c.title, p.hidePaths) }));

  if (p.compact === "alert") {
    const stuck = (p.workers ?? []).filter((w) => chipState(w) === "blocked");
    const first = stuck[0];
    if (!first) return null;
    const who = nickOf(first.type);
    const t = SAY();
    const why = first.status === "paused" ? t.waiting : t.stuck;
    const title = plainTaskTitle(taskText(first.description.trim() || who, p.hidePaths));
    return (
      <section aria-label={t.needs} className="flex min-w-0 items-center gap-2 rounded-xl border border-tone-warning-fg/40 bg-card/80 px-2.5 py-1 text-xs">
        <CirclePause aria-hidden className="size-4 shrink-0 text-tone-warning-fg" />
        <span className="min-w-0 flex-1 truncate"><span className="font-medium">{who}</span> {why}<span className="text-muted-foreground"> · {title}{stuck.length > 1 && t.more(stuck.length - 1)}</span></span>
        {p.onOpenWorker && <button type="button" onClick={() => p.onOpenWorker!(first.taskId)} className={cn("inline-flex min-h-7 shrink-0 items-center rounded-full border bg-background px-2.5 font-medium max-sm:min-h-11", CHIP_CLICKABLE)}>{t.open}</button>}
      </section>
    );
  }

  const inline = inlineChips(chips, now);
  const working = chips.filter((c) => c.state === "running" || c.state === "blocked").length;
  const changes = outcomeLine(turnEntries(p.entries, p.lastUserId));
  const showOutcome = !p.live && !!p.outcome && !!(p.summary || changes);
  if (!p.live && !showOutcome && !inline.length) return null;
  // Only the manager itself works: the conversation says so already, so no second sign here.
  if (p.live && working === 0 && p.mood !== "waiting") return null;
  return (
    <section ref={box} aria-label={SAY().region} className="flex min-w-0 flex-col items-start gap-1.5">
      <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((o) => !o)}
        className={cn("inline-flex h-7 shrink-0 items-center gap-1 rounded-full border bg-background px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground max-sm:h-11", CHIP_CLICKABLE)}>
        {p.live && working === 0 ? p.label : slimLabel(working, p.live)}
        <ChevronDown aria-hidden className={cn("size-3.5 motion-safe:transition-transform", open && "rotate-180")} />
      </button>
      {open && <SlimDetail id={listId} p={p} chips={chips} changes={changes} showOutcome={showOutcome} />}
    </section>
  );
}

/** What the slim chip opens: the manager's state, every worker, and how the last turn ended with its changes. */
export function SlimDetail({ id, p, chips, changes, showOutcome }: { id: string; p: TeamStripProps; chips: Chip[]; changes: ReturnType<typeof outcomeLine>; showOutcome: boolean }) {
  return (
    <div id={id} className="flex w-full min-w-0 flex-col gap-1.5 rounded-xl border bg-card/80 px-2.5 py-1.5 text-xs shadow-xs backdrop-blur">
      {p.live && <span className="flex min-w-0 items-center gap-2"><SpeakerFace speaker={p.speaker} size={22} mood={p.mood} /><span className="truncate font-medium">{speakerName(p.speaker)}<span className="font-normal text-muted-foreground"> · {p.label}</span></span></span>}
      {chips.length > 0 && (
        <ul aria-label={SAY().everyone} className="flex max-h-60 flex-col gap-1.5 overflow-auto">
          {chips.map((c) => <li key={c.taskId}><WorkerPopover chip={c} row onOpenWorker={p.onOpenWorker} /></li>)}
        </ul>
      )}
      {showOutcome && <TurnOutcome outcome={p.outcome!} summary={p.summary} changes={changes} onOpenChanges={p.onOpenChanges} />}
    </div>
  );
}
