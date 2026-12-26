import { ChevronDown } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ActMark, NowLine, Since } from "@/components/act.mark.tsx";
import { CHIP_CLICKABLE } from "@/components/shell.chip.tsx";
import { Face } from "@/components/workspace.team.tsx";
import { ACT_TONE, actOfTool, actWords, type Now, type NowHelper } from "@/lib/act.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

/** Rows shown before the rest folds behind "Show 2 more". */
const MAX_ROWS = 6;

const SAY = words(
  { on: (who: string) => `Waiting on ${who}`, openLive: (who: string) => `${who}. Open its live view`, more: (n: number) => `Show ${fmtInt(n)} more`, less: "Show less" },
  { on: (who) => `Menunggu ${who}`, openLive: (who) => `${who}. Buka tampilan langsungnya`, more: (n) => `Tampilkan ${fmtInt(n)} lagi`, less: "Ringkas" },
);

type Open = ((taskId: string) => void) | undefined;

const Mark = () => <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-[7px]", TONE_CLASSES[ACT_TONE.helpers].badge)}><ActMark act="helpers" size={15} /></span>;

/** One helper's line: a button to its live view where the chat can open it, else plain text. */
function Line({ helper: h, onOpen, className, children }: { helper: NowHelper; onOpen: Open; className: string; children: ReactNode }) {
  const said = [h.name, h.task, h.step].filter(Boolean).join(", ");
  const tip = [h.task, h.step].filter(Boolean).join(" · ");
  const cls = cn("flex w-full min-w-0 items-center gap-2 rounded-md text-left text-sm max-sm:min-h-11", className);
  if (!onOpen) return <span role="img" aria-label={said} title={tip} className={cls}>{children}</span>;
  return <button type="button" onClick={() => onOpen(h.taskId)} aria-label={SAY().openLive(said)} title={tip} className={cn(cls, CHIP_CLICKABLE)}>{children}</button>;
}

/** "Waiting on Cody · task · step · 5m 59s"; where it is narrow the task and the step drop under the name. */
function Alone({ helper: h, onOpen }: { helper: NowHelper; onOpen: Open }) {
  return (
    <div className="@container min-w-0">
      <Line helper={h} onOpen={onOpen} className="py-0.5">
        <Mark />
        <span className="flex min-w-0 flex-col @xl:flex-row @xl:items-baseline @xl:gap-2">
          <span className="shrink-0 font-semibold">{SAY().on(h.name)}</span>
          {h.task && <><span aria-hidden className="text-muted-foreground @max-xl:hidden">·</span><span className="min-w-0 truncate">{h.task}</span></>}
          <span aria-hidden className="text-muted-foreground @max-xl:hidden">·</span>
          <span className="shrink-0 text-muted-foreground">{h.step}</span>
        </span>
        <span aria-hidden className="text-muted-foreground @max-xl:hidden">·</span>
        <Since at={Date.parse(h.since)} />
      </Line>
    </div>
  );
}

/** Face, the task (the name where none is known), then who and what step, then the time; narrow, who and step drop under the task. */
function Row({ helper: h, onOpen }: { helper: NowHelper; onOpen: Open }) {
  return (
    <Line helper={h} onOpen={onOpen} className="gap-2.5 px-1 py-1">
      <Face role={h.role} size={24} act={actOfTool(h.tool)} />
      <span className="flex min-w-0 flex-1 flex-col @xl:flex-row @xl:items-baseline @xl:gap-3">
        <span className="line-clamp-2 min-w-0 flex-1 break-words">{h.task || h.name}</span>
        <span className="min-w-0 shrink-0 truncate text-xs text-muted-foreground">{[h.task && h.name, h.step].filter(Boolean).join(" · ")}</span>
      </span>
      <span className="flex shrink-0 justify-end text-xs @xl:w-24"><Since at={Date.parse(h.since)} /></span>
    </Line>
  );
}

/** The helpers being waited for: a heading with the longest time, then a row for each, the longest running first. */
function Helpers({ helpers, since, onOpen }: { helpers: readonly NowHelper[]; since: number; onOpen: Open }) {
  const [all, setAll] = useState(false);
  const rest = helpers.length - MAX_ROWS;
  const heading = actWords("helpers", helpers.length);
  return (
    <div className="@container flex min-w-0 flex-col gap-1">
      <p className="flex min-w-0 items-center gap-2 text-sm">
        <Mark />
        <span className="shrink-0 font-semibold">{heading}</span>
        <Since at={since} />
      </p>
      <ul aria-label={heading} className="flex min-w-0 flex-col @xl:pl-7">
        {(all ? helpers : helpers.slice(0, MAX_ROWS)).map((h) => <li key={h.taskId} className="min-w-0"><Row helper={h} onOpen={onOpen} /></li>)}
      </ul>
      {rest > 0 && (
        <button type="button" aria-expanded={all} onClick={() => setAll((x) => !x)} className={cn("ml-[34px] flex min-h-7 items-center gap-1 self-start rounded-md px-1 text-xs text-muted-foreground max-sm:min-h-11 @xl:ml-[62px]", CHIP_CLICKABLE)}>
          {all ? SAY().less : SAY().more(rest)}
          <ChevronDown aria-hidden className={cn("size-3.5 motion-safe:transition-transform", all && "rotate-180")} />
        </button>
      )}
    </div>
  );
}

/** The now line of a chat: what it does itself, or what each helper it waits for is doing. */
export function NowRow({ onOpenWorker, helpers, ...now }: Now & { onOpenWorker?: (taskId: string) => void }) {
  if (!helpers?.length) return <NowLine {...now} />;
  if (helpers.length === 1) return <Alone helper={helpers[0]!} onOpen={onOpenWorker} />;
  return <Helpers helpers={helpers} since={now.since ?? Date.parse(helpers[0]!.since)} onOpen={onOpenWorker} />;
}
