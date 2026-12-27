import { SquareTerminal, Timer } from "lucide-react";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { Elapsed } from "@/components/workspace.team.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { useNow } from "@/lib/now.ts";
import { chipText, chipTone, cmdSummary, helperName } from "@/lib/shells.view.ts";
import type { ShellRun } from "@/lib/workspace.background.ts";
import type { ShellInfo } from "../../host/shells.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    late: ", running late", veryLate: ", very late",
    label: (helper: string | undefined, state: string, full: string) => `Background command${helper ? ` of ${helper}` : ""}${state}: ${full}. Open details`,
  },
  {
    late: ", berjalan lebih lama", veryLate: ", berjalan jauh lebih lama",
    label: (helper, state, full) => `Perintah latar belakang${helper ? ` milik ${helper}` : ""}${state}: ${full}. Buka rinciannya`,
  },
);

/** A background command keeps its text on a phone (no icon-only square): the label is the only thing that says what runs. Same shape and hover as a worker chip: a fixed 256px so a strip never squeezes it. */
const SHELL_CHIP = "flex h-7 w-64 shrink-0 items-center gap-1.5 rounded-full bg-foreground/[0.06] py-0.5 pr-2.5 pl-0.5 max-sm:h-11";

/** What every clickable chip (a worker's, a shell's) looks like under the pointer and the keyboard. */
export const CHIP_CLICKABLE = `cursor-pointer hover:bg-accent ${FOCUS}`;
/** A command can be 4000 characters: the accessible name keeps the start of it. */
const LABEL_MAX = 300;
/** The row form (in the chat dock): the whole width, two lines, so nothing needs cutting short. */
const SHELL_ROW = "flex w-full min-w-0 items-center gap-2 rounded-md bg-foreground/[0.04] px-2 py-1 text-left";
const cut = (text: string) => (text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX)}…` : text);

/** The progress text ("7/40 · ~18m left", "4m / ~20m"), else the plain clock; a component of its own because ShellChip itself is called as a plain function (no hooks in it). */
const Meta = ({ info, since, className }: { info?: ShellInfo; since: number | null; className: string }) => {
  const text = chipText(info, useNow());
  if (text) return <span className={cn(className, "tabular-nums")}><Mark icon={Timer} />{text}</span>;
  return since === null ? null : <span className={cn(className, "text-muted-foreground")}><Mark icon={Timer} /><Elapsed since={new Date(since).toISOString()} /></span>;
};

/** The one line a shell is named by: its command summary ("git push"), falling back to the label of a shell the host has not described. */
const nameOf = (s: ShellRun, info?: ShellInfo) => (info && cmdSummary(info.cmd)) || s.label;

/**
 * A background command still running: its command summary, the helper that started it, the task it serves and its progress or time against the expected time, amber when late and red when very late.
 * `layout="row"` is the dock's full-width form: summary and task on top, progress below.
 * With `onOpen` the whole chip is one button (Enter and Space work as on any button) that opens the shell's drawer.
 */
export function ShellChip({ shell: s, info, onOpen, layout = "chip" }: { shell: ShellRun; info?: ShellInfo; onOpen?: (taskId: string) => void; layout?: "chip" | "row" }) {
  const tone = chipTone(info?.state);
  const row = layout === "row";
  const cls = cn(row ? SHELL_ROW : SHELL_CHIP, tone && TONE_CLASSES[tone].badge, onOpen && CHIP_CLICKABLE);
  const title = info?.task?.title;
  const helper = helperName(info);
  const icon = <SquareTerminal aria-hidden className={cn("size-4 shrink-0", !row && "mx-1", !tone && "text-tone-info-fg")} />;
  const body = row ? (
    <>
      {icon}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-2 text-sm">
          <span className={cn("truncate font-medium text-foreground", title ? "max-w-[60%] shrink-0" : "min-w-0")}>{nameOf(s, info)}{helper && ` · ${helper}`}</span>
          {title && <span className="min-w-0 truncate text-foreground">{title}</span>}
        </span>
        <Meta info={info} since={s.since} className="text-xs text-muted-foreground" />
      </span>
    </>
  ) : (
    <>
      {icon}
      <span className="min-w-0 flex-1 truncate text-sm"><span className="font-medium">{nameOf(s, info)}{helper && ` · ${helper}`}</span>{title && <span className="text-muted-foreground"> · {title}</span>}</span>
      <Meta info={info} since={s.since} className="shrink-0 text-xs" />
    </>
  );
  const full = cut(info?.cmd ?? s.label);
  if (!onOpen) return <span className={cls} title={full}>{body}</span>;
  const t = SAY();
  const state = info?.state === "very-late" ? t.veryLate : info?.state === "late" ? t.late : "";
  return <button type="button" onClick={() => onOpen(s.taskId)} aria-label={t.label(helper, state, full)} title={full} className={cls}>{body}</button>;
}
