import { ChevronRight } from "lucide-react";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { Face, TeamView, type TeamProps } from "@/components/workspace.team.tsx";
import { actOfTool } from "@/lib/act.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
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

/** Who could take a task now: neither at work nor paused. */
const freeOf = (bots: TeamProps["bots"]): number => bots.filter((b) => b.state !== "working" && b.state !== "paused").length;

/** "7 free", for the closed card; a team without members says nothing. */
export const freeMeta = (team: TeamProps | undefined): string => (team?.bots.length ? SAY().free(freeOf(team.bots)) : "");

/** Every member's face, the working ones first and ringed, and how many are free; it opens the whole team. */
export function TeamFaces(team: TeamProps) {
  if (!team.bots.length) return null;
  return (
    <details className="group/team min-w-0">
      <summary title={SAY().show} className={cn("flex min-h-8 cursor-pointer list-none flex-col gap-1.5 rounded-md p-1 hover:bg-accent/50 max-sm:min-h-11 [&::-webkit-details-marker]:hidden", FOCUS)}>
        <span aria-hidden className="flex min-w-0 flex-wrap gap-1.5">
          {workingFirst(team.bots).map((b) => <span key={b.name} data-face={b.name} title={b.nickname ?? b.name} className="inline-flex"><Face role={b.name} size={22} act={b.state === "working" ? actOfTool(b.worker?.lastTool) : undefined} /></span>)}
        </span>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">{SAY().line(freeOf(team.bots), team.bots.length)}<ChevronRight aria-hidden className="size-3 shrink-0 group-open/team:rotate-90 motion-safe:transition-transform" /></span>
      </summary>
      <TeamView {...team} pageSize={SHOW_MORE_WIDGET} className="mt-2 w-full rounded-md border" />
    </details>
  );
}
