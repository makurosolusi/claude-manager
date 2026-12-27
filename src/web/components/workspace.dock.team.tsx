import { useLayoutEffect, useRef, useState } from "react";
import { Bot, ChevronRight } from "lucide-react";
import { Mark, uncheckedIcon } from "@/components/workspace.dock.marks.tsx";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { Face, notChecked, TeamView, type TeamProps } from "@/components/workspace.team.tsx";
import { actOfTool } from "@/lib/act.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { watchWidth } from "@/lib/workspace.layout.ts";
import { workingFirst } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    show: "Show the whole team", free: (n: number) => `${n} free`,
    line: (free: number, all: number) => (free === 0 ? "Nobody is free" : free === 1 ? "1 is free" : free === all ? `All ${all} are free` : `${free} of ${all} are free`),
  },
  {
    show: "Tampilkan seluruh tim", free: (n) => `${fmtInt(n)} luang`,
    line: (free, all) => (free === 0 ? "Tidak ada yang luang" : free === 1 ? "1 sedang luang" : free === all ? `Semua ${fmtInt(all)} sedang luang` : `${fmtInt(free)} dari ${fmtInt(all)} sedang luang`),
  },
);

/** A face, the gap after it, and the room "+N" takes, in px. */
const FACE_PX = 22;
const FACE_GAP_PX = 6;
const MORE_PX = 28;

/** How many of `all` faces one row of `width` px shows; the rest are "+N". An unmeasured row (0) shows all. */
export function facesShown(width: number, all: number): number {
  const fit = (room: number) => Math.floor((room + FACE_GAP_PX) / (FACE_PX + FACE_GAP_PX));
  if (!width || fit(width) >= all) return all;
  return Math.max(1, fit(width - MORE_PX - FACE_GAP_PX));
}

/** Who could take a task now: neither at work nor paused. */
const freeOf = (bots: TeamProps["bots"]): number => bots.filter((b) => b.state !== "working" && b.state !== "paused").length;

/** "7 free", for the closed card; a team without members says nothing, one whose helpers were not read yet says that. */
export const freeMeta = (team: TeamProps | undefined): string => (!team?.bots.length ? "" : team.workers === null ? notChecked(team.readFailed) : SAY().free(freeOf(team.bots)));

/**
 * The card's footer: the members' faces in one row, the working ones first and ringed, then how many are free (it opens the whole
 * team) with the link to the team's page on the same line.
 */
export function TeamFaces({ seeAll, ...team }: TeamProps & { seeAll?: { href: string; label: string } }) {
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useState(0);
  const row = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => (row.current ? watchWidth(row.current, setWidth) : undefined), []);
  const members = workingFirst(team.bots);
  const shown = facesShown(width, members.length);
  const link = seeAll && <a href={seeAll.href} className="ml-auto inline-flex min-h-8 shrink-0 items-center rounded-sm text-xs text-primary hover:underline focus-ring max-sm:min-h-11">{seeAll.label}</a>;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {members.length > 0 && (
        <span ref={row} aria-hidden className="flex min-w-0 items-center gap-1.5 overflow-hidden p-1">
          {members.slice(0, shown).map((b) => <span key={b.name} data-face={b.name} title={b.nickname ?? b.name} className="inline-flex shrink-0"><Face role={b.name} size={FACE_PX} act={b.state === "working" ? actOfTool(b.worker?.lastTool) : undefined} /></span>)}
          {shown < members.length && <span className="shrink-0 text-xs text-muted-foreground">+{members.length - shown}</span>}
        </span>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 px-1">
        {members.length > 0 && (
          <button type="button" title={SAY().show} aria-expanded={open} onClick={() => setOpen((o) => !o)} className={cn("flex min-h-8 min-w-0 cursor-pointer items-center gap-1 rounded-md text-left text-xs text-muted-foreground hover:text-foreground max-sm:min-h-11", FOCUS)}>
            <Mark icon={team.workers === null ? uncheckedIcon(team.readFailed) : Bot} className="mr-0" />{team.workers === null ? notChecked(team.readFailed) : SAY().line(freeOf(team.bots), team.bots.length)}<ChevronRight aria-hidden className={cn("size-3 shrink-0 motion-safe:transition-transform", open && "rotate-90")} />
          </button>
        )}
        {link}
      </div>
      {members.length > 0 && <div hidden={!open}><TeamView {...team} pageSize={SHOW_MORE_WIDGET} className="mt-1 w-full rounded-md bg-foreground/[0.04]" /></div>}
    </div>
  );
}
