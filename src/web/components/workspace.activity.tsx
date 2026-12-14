import { useRef } from "react";
import { ChevronRight, CircleAlert, CircleCheck, CircleStop } from "lucide-react";
import { CHIP_CLICKABLE, ShellChip } from "@/components/shell.chip.tsx";
import { Elapsed, Face } from "@/components/workspace.team.tsx";
import { SpeakerFace } from "@/components/workspace.speaker.tsx";
import type { Speaker } from "@/lib/workspace.persona.ts";
import { DOCK_ID } from "@/lib/workspace.layout.ts";
import { CHIP_GAP, CHIP_W, FACE_W, useFitCount, usePhone } from "@/lib/workspace.strip.ts";
import type { ShellRun } from "@/lib/workspace.background.ts";
import type { ShellInfo } from "../../host/shells.types.ts";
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
const CHIP_ROW = "flex h-8 w-full min-w-0 items-center gap-1.5 rounded-md border bg-background py-0.5 pr-2 pl-0.5";
const who = (b: ActiveBot) => `${b.nickname}${b.task ? `, ${b.task}` : ""}, ${b.step}`;
const tip = (b: ActiveBot) => (b.task ? `${b.task} · ${b.step}` : b.step);
/** A working bot's face, name, task (else step) and time. */
const BotChip = ({ bot: b }: { bot: ActiveBot }) => (
  <>
    <Face role={b.name} size={22} working />
    <span className="font-medium max-sm:hidden">{b.nickname}</span>
    <span className="min-w-0 flex-1 truncate text-muted-foreground max-sm:hidden">{b.task ?? b.step}</span>
    <span className="shrink-0 text-muted-foreground max-sm:hidden"><Elapsed since={b.since} /></span>
  </>
);

/** One working bot as a chip (a strip) or a full-width row (the dock): a click opens its live view, else jumps to its card, else it is plain text. */
export function WorkerChip({ bot: b, onOpenWorker, layout = "chip" }: { bot: ActiveBot; onOpenWorker?: (taskId: string) => void; layout?: "chip" | "row" }) {
  const cls = `${layout === "row" ? CHIP_ROW : CHIP} `;
  if (onOpenWorker) return <button type="button" onClick={() => onOpenWorker(b.taskId)} aria-label={`${who(b)}. Open its live view`} title={tip(b)} className={`${cls}${CHIP_CLICKABLE}`}><BotChip bot={b} /></button>;
  if (b.toolUseId) return <button type="button" onClick={() => jumpToDelegation(b.toolUseId!)} aria-label={`${who(b)}. Show its card`} title={tip(b)} className={`${cls}${CHIP_CLICKABLE}`}><BotChip bot={b} /></button>;
  // No card to jump to: plain text, not a dead button.
  return <span role="img" aria-label={who(b)} title={tip(b)} className={cls}><BotChip bot={b} /></span>;
}

interface Props {
  speaker: Speaker;
  /** A turn runs or a bot still works. */
  live: boolean;
  mood: Mood;
  label: string;
  /** The working bots as chips; none (the status button) leaves them to the dock. */
  bots?: ActiveBot[];
  /** Background commands running (a full test run): listed next to the bots. */
  shells?: readonly ShellRun[];
  /** What the host knows of those shells (progress, expected time, state); a chip without an entry shows its plain clock. */
  shellInfos?: readonly ShellInfo[];
  /** Opens a shell's drawer; without it a shell chip is plain text. */
  onOpenShell?: (taskId: string) => void;
  /** The last turn in one line ("3 bots · 4m 12s · $0.38"), shown once nothing runs, with how it ended. */
  summary?: string;
  outcome?: Outcome | null;
  /** Opens a working bot's live panel; without it a chip jumps to the bot's card. */
  onOpenWorker?: (taskId: string) => void;
  /** Opens the Work board; the "+N more" chip shows only with it. */
  onShowAll?: () => void;
  /** Makes the whole strip one calm status button (no chips) that focuses the dock, or opens its drawer when narrow. */
  onOpen?: () => void;
}

type ChipsProps = Pick<Props, "onOpenShell" | "onOpenWorker" | "onShowAll"> & { bots: ActiveBot[]; shells: readonly ShellRun[]; shellInfos: readonly ShellInfo[]; limit?: number };

/** The "+N more" chip: a real button that opens the Work board. */
export const MoreChip = ({ count, onShowAll }: { count: number; onShowAll: () => void }) => (
  <button type="button" onClick={onShowAll} aria-label={`Show ${count} more in the Work board`} title="Open the Work board" className={`flex h-7 shrink-0 items-center rounded-full border bg-background px-3 text-muted-foreground max-sm:h-11 ${CHIP_CLICKABLE}`}>+{count} more</button>
);

/**
 * Shells, then bots, on one line: each chip a fixed size, the ones that do not fit (measured, or `limit` when given) folded into a "+N more" chip.
 * Before measuring every chip shows.
 */
export function StripChips({ bots, shells, shellInfos, onOpenShell, onOpenWorker, onShowAll, limit }: ChipsProps) {
  const box = useRef<HTMLDivElement>(null);
  const phone = usePhone();
  const widths = [...shells.map(() => CHIP_W), ...bots.map(() => (phone ? FACE_W : CHIP_W))];
  const measured = useFitCount(box, widths);
  const fit = Math.min(limit ?? measured, widths.length);
  const shownShells = shells.slice(0, fit);
  const shownBots = bots.slice(0, Math.max(0, fit - shells.length));
  const hidden = widths.length - fit;
  return (
    <div ref={box} className="flex min-w-0 flex-1 items-center overflow-hidden" style={{ gap: CHIP_GAP }}>
      {shownShells.length > 0 && (
        <ul aria-label="Background commands" className="flex shrink-0 items-center gap-2">
          {shownShells.map((s) => <li key={s.taskId}><ShellChip shell={s} info={shellInfos.find((i) => i.taskId === s.taskId)} onOpen={onOpenShell} /></li>)}
        </ul>
      )}
      {shownBots.length > 0 && (
        <ul aria-label="Bots working" className="flex shrink-0 items-center gap-2 max-sm:-space-x-1.5 max-sm:gap-0">
          {shownBots.map((b) => (
            <li key={b.taskId} className="shrink-0">
              <WorkerChip bot={b} onOpenWorker={onOpenWorker} />
            </li>
          ))}
        </ul>
      )}
      {hidden > 0 && onShowAll && <MoreChip count={hidden} onShowAll={onShowAll} />}
    </div>
  );
}

/**
 * Above the composer: while the team works, the manager's state and each working bot (face, step, time; a click jumps to its
 * card); after, the turn in one line and how it ended. On phones the bots fold into their faces. The page's one announcer speaks for it.
 */
export function ActivityStrip({ speaker, live, mood, label, bots = [], shells = [], shellInfos = [], onOpenShell, summary, outcome, onOpenWorker, onShowAll, onOpen }: Props) {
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
          <StripChips bots={bots} shells={shells} shellInfos={shellInfos} onOpenShell={onOpenShell} onOpenWorker={onOpenWorker} onShowAll={onShowAll} />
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
