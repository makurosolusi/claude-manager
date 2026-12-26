import { useState } from "react";
import { ChevronDown } from "lucide-react";
import type { Topic } from "../../board/board.types.ts";
import { toggleLabel } from "@/lib/activity.strip.ts";
import { CHIP_CLICKABLE } from "@/components/shell.chip.tsx";
import { TopicTag, topicAbout } from "@/components/topic.tag.tsx";
import { ENDED } from "@/components/activity.outcome.tsx";
import { TeamStrip, type TeamStripProps } from "@/components/activity.team.tsx";
import { Elapsed, Face } from "@/components/workspace.team.tsx";
import { SpeakerFace } from "@/components/workspace.speaker.tsx";
import { actOfTool } from "@/lib/act.ts";
import { speakerName, type Speaker } from "@/lib/workspace.persona.ts";
import { plainTaskTitle } from "@/lib/worker.title.ts";
import type { ActiveBot, Mood, Outcome } from "@/lib/workspace.turn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    working: (task: string) => `Working on ${task}`, openLive: (who: string) => `${who}. Open its live view`, showCard: (who: string) => `${who}. Show its card`,
    bots: "Bots working", team: "Team activity",
  },
  {
    working: (task) => `Mengerjakan ${task}`, openLive: (who) => `${who}. Buka tampilan langsungnya`, showCard: (who) => `${who}. Tampilkan kartunya`,
    bots: "Bot yang bekerja", team: "Aktivitas tim",
  },
);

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
const CHIP_ROW = "flex min-h-8 max-sm:min-h-11 w-full min-w-0 items-center gap-2 rounded-md border bg-background py-1 pr-2 pl-1.5 text-left text-sm"; // pl-1.5: the face's badge is drawn outside its box and must stay inside the card
const who = (b: ActiveBot) => `${b.nickname}${b.task ? `, ${plainTaskTitle(b.task)}` : ""}, ${b.step}`;
const tip = (b: ActiveBot) => (b.task ? `${b.task} · ${b.step}` : b.step);
/** A working bot's face, name, task (else step) and time. A strip chip folds to its face on a phone; a dock row has the width and keeps its text. */
const BotChip = ({ bot: b, row, topic, hidePaths }: { bot: ActiveBot; row?: boolean; topic?: Topic; hidePaths?: boolean }) => {
  if (row) {
    // "Rita (coder)" and the time; in a narrow row the role, then the time, drop to the next line. Then what it works on, two lines at most (the full text is the tooltip).
    return (
      <>
        <Face role={b.name} size={22} act={actOfTool(b.tool)} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className="max-w-full min-w-0 font-medium break-words">{b.nickname} <span className="font-normal text-muted-foreground">({b.name})</span></span>
            <span className="ml-auto whitespace-nowrap text-xs text-muted-foreground"><Elapsed since={b.since} /></span>
          </span>
          {topic && <TopicTag topic={topic} hidePaths={hidePaths} className="text-xs" />}
          <span className="line-clamp-2 break-words text-xs text-muted-foreground">{b.task ? SAY().working(plainTaskTitle(b.task)) : b.step}</span>
        </span>
      </>
    );
  }
  return (
    <>
      <Face role={b.name} size={22} act={actOfTool(b.tool)} />
      <span className="shrink-0 font-medium max-sm:hidden">{b.nickname}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground max-sm:hidden">{b.task ? plainTaskTitle(b.task) : b.step}</span>
      <span className="shrink-0 text-muted-foreground max-sm:hidden"><Elapsed since={b.since} /></span>
    </>
  );
};

/**
 * One working bot as a chip (a strip) or a full-width row (the dock): a click opens its live view, else jumps to its card, else it is
 * plain text. `topic` (rows): the request it works on.
 */
export function WorkerChip({ bot: b, onOpenWorker, layout = "chip", topic, hidePaths }: { bot: ActiveBot; onOpenWorker?: (taskId: string) => void; layout?: "chip" | "row"; topic?: Topic; hidePaths?: boolean }) {
  const row = layout === "row";
  const cls = `${row ? CHIP_ROW : CHIP} `;
  const face = <BotChip bot={b} row={row} topic={topic} hidePaths={hidePaths} />;
  // The label replaces the row's own text for screen readers, so it names the request too.
  const said = topic ? `${who(b)}. ${topicAbout(topic, hidePaths)}` : who(b);
  if (onOpenWorker) return <button type="button" onClick={() => onOpenWorker(b.taskId)} aria-label={SAY().openLive(said)} title={tip(b)} className={`${cls}${CHIP_CLICKABLE}`}>{face}</button>;
  if (b.toolUseId) return <button type="button" onClick={() => jumpToDelegation(b.toolUseId!)} aria-label={SAY().showCard(said)} title={tip(b)} className={`${cls}${CHIP_CLICKABLE}`}>{face}</button>;
  // No card to jump to: plain text, not a dead button.
  return <span role="img" aria-label={said} title={tip(b)} className={cls}>{face}</span>;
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
  /** The manager chat's strip: worker chips, a Team toggle and the turn's outcome (see `TeamStrip`); replaces the plain strip. */
  team?: Pick<TeamStripProps, "workers" | "pool" | "entries" | "lastUserId" | "hidePaths" | "onOpenChanges" | "compact">;
  /** The chat right above lists these bots already: the chips wait behind a toggle. */
  listed?: boolean;
}

/** The working bots as chips; they wrap onto more lines rather than hide. */
function StripChips({ bots, onOpenWorker }: { bots: ActiveBot[]; onOpenWorker?: (taskId: string) => void }) {
  return (
    <ul aria-label={SAY().bots} className="flex min-w-0 flex-1 flex-wrap items-center gap-2 max-sm:-space-x-1.5 max-sm:gap-0">
      {bots.map((b) => <li key={b.taskId} className="shrink-0"><WorkerChip bot={b} onOpenWorker={onOpenWorker} /></li>)}
    </ul>
  );
}

/**
 * Above the composer: while the team works, the manager's state and each working bot (face, step, time; a click jumps to its
 * card); after, the turn in one line and how it ended. On phones the bots fold into their faces. The page's one announcer speaks for it.
 */
export function ActivityStrip({ speaker, live, mood, label, bots = [], summary, outcome, onOpenWorker, team, listed }: Props) {
  /** What he chose with the toggle; until then the chips follow `listed`. */
  const [chosen, setChosen] = useState<boolean>();
  const folds = !!listed && bots.length > 0;
  const open = chosen ?? !folds;
  if (team) return <TeamStrip {...team} speaker={speaker} live={live} mood={mood} label={label} summary={summary} outcome={outcome} onOpenWorker={onOpenWorker} />;
  if (!live && (!summary || !outcome)) return null;
  const end = ENDED[outcome ?? "done"];
  return (
    <section aria-label={SAY().team} className="flex min-w-0 items-center gap-2 rounded-xl border bg-card/80 px-2.5 py-1.5 text-xs shadow-xs backdrop-blur">
      {live ? (
        <>
          <SpeakerFace speaker={speaker} size={22} mood={mood} />
          <span className="shrink-0 font-medium max-sm:max-w-[40%] max-sm:shrink max-sm:truncate">{speakerName(speaker)}{!folds && <span className="font-normal text-muted-foreground"> · {label}</span>}</span>
          {open && <StripChips bots={bots} onOpenWorker={onOpenWorker} />}
          {folds && (
            <button type="button" aria-expanded={open} onClick={() => setChosen(!open)}
              className={`ml-auto inline-flex min-h-8 shrink-0 items-center gap-1 rounded-full px-2.5 font-medium text-muted-foreground hover:text-foreground max-sm:min-h-11 ${CHIP_CLICKABLE}`}>
              {toggleLabel(bots.length, open)}
              <ChevronDown aria-hidden className={`size-3.5 motion-safe:transition-transform ${open ? "rotate-180" : ""}`} />
            </button>
          )}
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
