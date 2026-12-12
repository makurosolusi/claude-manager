import { CircleAlert, CircleCheck, CircleStop, SquareTerminal } from "lucide-react";
import { Elapsed, Face } from "@/components/workspace.team.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { SpeakerFace } from "@/components/workspace.speaker.tsx";
import type { Speaker } from "@/lib/workspace.persona.ts";
import type { ShellRun } from "@/lib/workspace.background.ts";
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

const CHIP = "flex h-7 items-center gap-1.5 rounded-full border bg-background py-0.5 pr-2.5 pl-0.5 max-sm:size-11 max-sm:justify-center max-sm:border-0 max-sm:bg-transparent max-sm:p-0";
/** A background command keeps its text on a phone (no icon-only square): the label is the only thing that says what runs. */
const SHELL_CHIP = "flex h-7 items-center gap-1.5 rounded-full border bg-background py-0.5 pr-2.5 pl-0.5 max-sm:h-11 max-sm:min-w-0 max-sm:max-w-full";
const who = (b: ActiveBot) => `${b.nickname}${b.task ? `, ${b.task}` : ""}, ${b.step}`;
const tip = (b: ActiveBot) => (b.task ? `${b.task} · ${b.step}` : b.step);
/** A working bot's face, name, task (else step) and time. */
const BotChip = ({ bot: b }: { bot: ActiveBot }) => (
  <>
    <Face role={b.name} size={22} working />
    <span className="font-medium max-sm:hidden">{b.nickname}</span>
    <span className="max-w-40 truncate text-muted-foreground max-sm:hidden">{b.task ?? b.step}</span>
    <span className="text-muted-foreground max-sm:hidden"><Elapsed since={b.since} /></span>
  </>
);

/** A background command still running: what it is and how long, so a spinning chat always says why. */
const ShellChip = ({ shell: s }: { shell: ShellRun }) => (
  <span className={SHELL_CHIP} title={s.label}>
    <SquareTerminal aria-hidden className="mx-1 size-4 shrink-0 text-tone-info-fg" />
    <span className="min-w-0 max-w-48 truncate font-medium">{s.label}</span>
    {s.since !== null && <span className="shrink-0 text-muted-foreground"><Elapsed since={new Date(s.since).toISOString()} /></span>}
  </span>
);

interface Props {
  speaker: Speaker;
  /** A turn runs or a bot still works. */
  live: boolean;
  mood: Mood;
  label: string;
  bots: ActiveBot[];
  /** Background commands running (a full test run): listed next to the bots. */
  shells?: readonly ShellRun[];
  /** The last turn in one line ("3 bots · 4m 12s · $0.38"), shown once nothing runs, with how it ended. */
  summary?: string;
  outcome?: Outcome | null;
  /** Opens a working bot's live panel; without it a chip jumps to the bot's card. */
  onOpenWorker?: (taskId: string) => void;
}

/**
 * Above the composer: while the team works, the manager's state and each working bot (face, step, time; a click jumps to its
 * card); after, the turn in one line and how it ended. On phones the bots fold into their faces. The page's one announcer speaks for it.
 */
export function ActivityStrip({ speaker, live, mood, label, bots, shells = [], summary, outcome, onOpenWorker }: Props) {
  if (!live && (!summary || !outcome)) return null;
  const end = ENDED[outcome ?? "done"];
  return (
    <section aria-label="Team activity" className="flex min-w-0 items-center gap-2 rounded-xl border bg-card/80 px-2.5 py-1.5 text-xs shadow-xs backdrop-blur">
      {live ? (
        <>
          <SpeakerFace speaker={speaker} size={22} mood={mood} />
          <span className="shrink-0 font-medium max-sm:max-w-[40%] max-sm:shrink max-sm:truncate">{speaker.nickname}<span className="font-normal text-muted-foreground"> · {label}</span></span>
          {shells.length > 0 && (
            <ul aria-label="Background commands" className="flex min-w-0 shrink items-center gap-1">
              {shells.map((s) => <li key={s.taskId} className="min-w-0"><ShellChip shell={s} /></li>)}
            </ul>
          )}
          {bots.length > 0 && (
            <ul aria-label="Bots working" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto max-sm:-space-x-1.5 max-sm:gap-0">
              {bots.map((b) => (
                <li key={b.taskId} className="shrink-0">
                  {onOpenWorker ? (
                    <button type="button" onClick={() => onOpenWorker(b.taskId)} aria-label={`${who(b)}. Open its live view`} title={tip(b)} className={`${CHIP} hover:bg-accent ${FOCUS}`}><BotChip bot={b} /></button>
                  ) : b.toolUseId ? (
                    <button type="button" onClick={() => jumpToDelegation(b.toolUseId!)} aria-label={`${who(b)}. Show its card`} title={tip(b)} className={`${CHIP} hover:bg-accent ${FOCUS}`}><BotChip bot={b} /></button>
                  ) : (
                    // No card to jump to: plain text, not a dead button.
                    <span role="img" aria-label={who(b)} title={tip(b)} className={CHIP}><BotChip bot={b} /></span>
                  )}
                </li>
              ))}
            </ul>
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
