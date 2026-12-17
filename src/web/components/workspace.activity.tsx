import { ChevronRight, CircleAlert, CircleCheck, CircleStop } from "lucide-react";
import { CHIP_CLICKABLE } from "@/components/shell.chip.tsx";
import { Elapsed, Face } from "@/components/workspace.team.tsx";
import { SpeakerFace } from "@/components/workspace.speaker.tsx";
import type { Speaker } from "@/lib/workspace.persona.ts";
import { DOCK_ID } from "@/lib/workspace.layout.ts";
import type { ActiveBot, Mood, Outcome } from "@/lib/workspace.turn.ts";

/** The ended turn's line: a green check only when it really finished. */
const ENDED: Record<Outcome, { icon: typeof CircleCheck; tone: string; word?: string }> = {
  done: { icon: CircleCheck, tone: "text-tone-success-fg" },
  stopped: { icon: CircleStop, tone: "text-muted-foreground", word: "Stopped" },
  failed: { icon: CircleAlert, tone: "text-tone-danger-fg", word: "Ended with an error" },
};

/** DOM id of a delegation card, so the strip can jump to it. */
export const delegationAnchor = (toolUseId: string): string => `delegation-${toolUseId}`;

/** Scrolls to a bot's delegation card and opens it. */
export function jumpToDelegation(toolUseId: string): void {
  const card = document.getElementById(delegationAnchor(toolUseId));
  if (!card) return;
  if (card instanceof HTMLDetailsElement) card.open = true;
  card.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  card.querySelector("summary")?.focus({ preventScroll: true });
}

const CHIP = "flex h-7 w-48 shrink-0 items-center gap-1.5 rounded-full border bg-background py-0.5 pr-2.5 pl-0.5 max-sm:size-11 max-sm:justify-center max-sm:border-0 max-sm:bg-transparent max-sm:p-0";
const CHIP_ROW = "flex h-8 max-sm:h-11 w-full min-w-0 items-center gap-1.5 rounded-md border bg-background py-0.5 pr-2 pl-1.5"; // pl-1.5: the working face's ring is drawn outside its box and must stay inside the card
const who = (b: ActiveBot) => `${b.nickname}${b.task ? `, ${b.task}` : ""}, ${b.step}`;
const tip = (b: ActiveBot) => (b.task ? `${b.task} · ${b.step}` : b.step);
/** A working bot's face, name, task (else step) and time. A strip chip folds to its face on a phone; a dock row has the width and keeps its text. */
const BotChip = ({ bot: b, row }: { bot: ActiveBot; row?: boolean }) => {
  const hide = row ? "" : " max-sm:hidden";
  return (
    <>
      <Face role={b.name} size={22} working />
      <span className={`shrink-0 font-medium${hide}`}>{b.nickname}</span>
      <span className={`min-w-0 flex-1 truncate text-muted-foreground${hide}`}>{b.task ?? b.step}</span>
      <span className={`shrink-0 text-muted-foreground${hide}`}><Elapsed since={b.since} /></span>
    </>
  );
};

/** One working bot as a chip (a strip) or a full-width row (the dock): a click opens its live view, else jumps to its card, else it is plain text. */
export function WorkerChip({ bot: b, onOpenWorker, layout = "chip" }: { bot: ActiveBot; onOpenWorker?: (taskId: string) => void; layout?: "chip" | "row" }) {
  const row = layout === "row";
  const cls = `${row ? CHIP_ROW : CHIP} `;
  if (onOpenWorker) return <button type="button" onClick={() => onOpenWorker(b.taskId)} aria-label={`${who(b)}. Open its live view`} title={tip(b)} className={`${cls}${CHIP_CLICKABLE}`}><BotChip bot={b} row={row} /></button>;
  if (b.toolUseId) return <button type="button" onClick={() => jumpToDelegation(b.toolUseId!)} aria-label={`${who(b)}. Show its card`} title={tip(b)} className={`${cls}${CHIP_CLICKABLE}`}><BotChip bot={b} row={row} /></button>;
  // No card to jump to: plain text, not a dead button.
  return <span role="img" aria-label={who(b)} title={tip(b)} className={cls}><BotChip bot={b} row={row} /></span>;
}

interface Props {
  speaker: Speaker;
  /** A turn runs or a bot still works. */
  live: boolean;
  mood: Mood;
  label: string;
  /** The working bots as chips; none (the status button) leaves them to the dock. */
  bots?: ActiveBot[];
  /** The last turn in one line ("3 bots · 4m 12s · $0.38"), shown once nothing runs, with how it ended. */
  summary?: string;
  outcome?: Outcome | null;
  /** Opens a working bot's live panel; without it a chip jumps to the bot's card. */
  onOpenWorker?: (taskId: string) => void;
  /** Makes the whole strip one calm status button (no chips) that focuses the dock, or opens its drawer when narrow. */
  onOpen?: () => void;
}

/** The working bots as chips; they wrap onto more lines rather than hide. */
function StripChips({ bots, onOpenWorker }: { bots: ActiveBot[]; onOpenWorker?: (taskId: string) => void }) {
  return (
    <ul aria-label="Bots working" className="flex min-w-0 flex-1 flex-wrap items-center gap-2 max-sm:-space-x-1.5 max-sm:gap-0">
      {bots.map((b) => <li key={b.taskId} className="shrink-0"><WorkerChip bot={b} onOpenWorker={onOpenWorker} /></li>)}
    </ul>
  );
}

/**
 * Above the composer: while the team works, the manager's state and each working bot (face, step, time; a click jumps to its
 * card); after, the turn in one line and how it ended. On phones the bots fold into their faces. The page's one announcer speaks for it.
 */
export function ActivityStrip({ speaker, live, mood, label, bots = [], summary, outcome, onOpenWorker, onOpen }: Props) {
  if (!live && (!summary || !outcome)) return null;
  const end = ENDED[outcome ?? "done"];
  if (onOpen) {
    return (
      <button type="button" onClick={onOpen} aria-controls={DOCK_ID} className={`flex min-h-8 w-full min-w-0 items-center gap-2 rounded-xl border bg-card/80 px-3 py-1.5 text-left text-xs text-muted-foreground max-sm:min-h-11 motion-safe:transition-colors ${CHIP_CLICKABLE}`}>
        {live ? <SpeakerFace speaker={speaker} size={22} mood={mood} /> : <end.icon aria-hidden className={`size-4 shrink-0 ${end.tone}`} />}
        <span className="min-w-0 flex-1 truncate tabular-nums">
          {live ? <><span className="font-medium text-foreground">{speaker.nickname}</span> · {label}</> : <>{end.word && <span className={`font-medium ${end.tone}`}>{end.word} · </span>}{summary}</>}
        </span>
        <ChevronRight aria-hidden className="size-3.5 shrink-0" />
      </button>
    );
  }
  return (
    <section aria-label="Team activity" className="flex min-w-0 items-center gap-2 rounded-xl border bg-card/80 px-2.5 py-1.5 text-xs shadow-xs backdrop-blur">
      {live ? (
        <>
          <SpeakerFace speaker={speaker} size={22} mood={mood} />
          <span className="shrink-0 font-medium max-sm:max-w-[40%] max-sm:shrink max-sm:truncate">{speaker.nickname}<span className="font-normal text-muted-foreground"> · {label}</span></span>
          <StripChips bots={bots} onOpenWorker={onOpenWorker} />
        </>
      ) : (
        <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground tabular-nums">
          <end.icon aria-hidden className={`size-4 shrink-0 ${end.tone}`} />
          <span className="truncate">{end.word && <span className={`font-medium ${end.tone}`}>{end.word} · </span>}{summary}</span>
        </span>
      )}
    </section>
  );
}
