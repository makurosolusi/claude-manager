import { SquareTerminal } from "lucide-react";
import { Elapsed } from "@/components/workspace.team.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { useNow } from "@/lib/now.ts";
import { chipText, chipTone } from "@/lib/shells.view.ts";
import type { ShellRun } from "@/lib/workspace.background.ts";
import type { ShellInfo } from "../../host/shells.types.ts";

/** A background command keeps its text on a phone (no icon-only square): the label is the only thing that says what runs. Same shape and hover as a worker chip: a fixed 192px so a strip never squeezes it. */
const SHELL_CHIP = "flex h-7 w-48 shrink-0 items-center gap-1.5 rounded-full border bg-background py-0.5 pr-2.5 pl-0.5 max-sm:h-11";

/** What every clickable chip (a worker's, a shell's) looks like under the pointer and the keyboard. */
export const CHIP_CLICKABLE = `cursor-pointer hover:bg-accent ${FOCUS}`;
/** A command can be 4000 characters: the accessible name keeps the start of it. */
const LABEL_MAX = 300;
const cut = (text: string) => (text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX)}…` : text);

const Progress = ({ info }: { info: ShellInfo }) => {
  const text = chipText(info, useNow());
  return text ? <span className="shrink-0 tabular-nums">{text}</span> : null;
};

/**
 * A background command still running: what it is, its progress or time against the expected time, amber when late and red when very late.
 * With `onOpen` the whole chip is one button (Enter and Space work as on any button) that opens the shell's drawer.
 */
export function ShellChip({ shell: s, info, onOpen }: { shell: ShellRun; info?: ShellInfo; onOpen?: (taskId: string) => void }) {
  const tone = chipTone(info?.state);
  const cls = cn(SHELL_CHIP, tone && TONE_CLASSES[tone].badge, onOpen && CHIP_CLICKABLE);
  const body = (
    <>
      <SquareTerminal aria-hidden className={cn("mx-1 size-4 shrink-0", !tone && "text-tone-info-fg")} />
      <span className="min-w-0 flex-1 truncate font-medium">{s.label}</span>
      {info && (info.progress || info.expectedMs) ?<Progress info={info} />
        : s.since !== null && <span className="shrink-0 text-muted-foreground"><Elapsed since={new Date(s.since).toISOString()} /></span>}
    </>
  );
  if (!onOpen) return <span className={cls} title={s.label}>{body}</span>;
  const state = info?.state === "very-late" ? ", very late" : info?.state === "late" ? ", running late" : "";
  return <button type="button" onClick={() => onOpen(s.taskId)} aria-label={`Background command${state}: ${cut(info?.cmd ?? s.label)}. Open details`} title={cut(info?.cmd ?? s.label)} className={cls}>{body}</button>;
}
