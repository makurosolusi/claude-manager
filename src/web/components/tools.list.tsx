import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { FaceStack } from "@/components/face.stack.tsx";
import { GroupIcon, NewMark, ReachChips, StateMark } from "@/components/tools.chips.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { toolKey, type ToolRow } from "../../tools/tools.types.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { groupFacts, isSkill, purposeOf, sectionOf, toolSections, toolTitle, useLine, whoName, type ToolSection, type UseMap } from "@/lib/tools.view.ts";
import { TOOLS_SAY } from "@/lib/tools.words.ts";

interface Props {
  rows: ToolRow[];
  use: UseMap;
  /** Use did not load: rows say so in place of a number. */
  useFailed: boolean;
  now: number;
  hrefOf: (name: string) => string;
}

/** Who really used it and how often. The room is reserved while use loads, so nothing moves when it arrives. */
function RowUse({ row, use, useFailed, now }: { row: ToolRow } & Pick<Props, "use" | "useFailed" | "now">) {
  const say = TOOLS_SAY();
  const agents = use?.get(toolKey(row))?.byAgent ?? [];
  return (
    <div className="flex min-h-14 flex-col justify-center gap-1 @3xl:items-end">
      <div className="flex h-6 items-center">
        {agents.length > 0 && <span className="relative z-10"><FaceStack label={say.usedBy} bots={agents.map((a) => ({ name: whoName(a.name) }))} /></span>}
      </div>
      <p className="min-h-4 text-xs text-muted-foreground @3xl:text-right">
        {isSkill(row) ? say.skillUse : use ? useLine(use, toolKey(row), now) : useFailed ? say.useUnknown : <SkeletonBar className="h-3 w-32" />}
      </p>
    </div>
  );
}

function Row({ row, hrefOf, ...use }: { row: ToolRow } & Omit<Props, "rows">) {
  const say = TOOLS_SAY();
  return (
    <li className="relative grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 px-3 py-3 hover:bg-muted/40 @3xl:grid-cols-[auto_minmax(0,1fr)_13rem_14rem] @3xl:items-center">
      <GroupIcon group={sectionOf(row)} />
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {/* The link's ::after covers the row, so the whole row opens the tool; the faces sit above it. */}
          <a href={hrefOf(toolKey(row))} aria-haspopup="dialog"
            className="min-w-0 rounded-sm text-xs font-semibold break-words text-muted-foreground outline-hidden after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-solid focus-visible:after:outline-ring">
            {toolTitle(row.name)}
          </a>
          {row.isNew && <NewMark />}
          {row.toolbox && <StateMark facts={row.toolbox} />}
          {row.server && <span className="text-xs text-muted-foreground">{say.fromServer(row.server)}</span>}
        </p>
        {/* A skill's own description can run long; the panel shows all of it. */}
        <p className={cn("text-sm text-pretty break-words text-foreground", isSkill(row) && "line-clamp-3")}>{purposeOf(row)}</p>
      </div>
      <ReachChips reach={row.reach} className="col-start-2 @3xl:col-start-auto" />
      <div className="col-start-2 @3xl:col-start-auto">
        <RowUse row={row} {...use} />
      </div>
    </li>
  );
}

function Section({ section, open, of, onToggle, ...rest }: { section: ToolSection; open: boolean; /** Tools in the group before the search and filters. */ of?: number; onToggle: () => void } & Omit<Props, "rows">) {
  const say = TOOLS_SAY();
  const [title, what] = section.id === "undescribed" ? [say.notDescribedTitle, say.notDescribedWhat] : say.groups[section.id];
  const facts = groupFacts(section.rows, rest.use);
  const id = `tools-${section.id}`;
  return (
    <section aria-labelledby={`${id}-h`} className="overflow-clip rounded-lg bg-card">
      <h2 id={`${id}-h`} className="text-sm font-semibold">
        <button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle}
          className="flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left outline-hidden hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring">
          <ChevronRight aria-hidden className={cn("size-4 shrink-0 text-muted-foreground motion-safe:transition-transform", open && "rotate-90")} />
          <span className="flex min-w-0 flex-1 flex-col @3xl:flex-row @3xl:items-center @3xl:gap-3">
            <span className="flex min-w-0 flex-col">
              <span className="flex items-center gap-1.5">
                <GroupIcon group={section.id} className="size-4 bg-transparent" />
                <span>{title} <span className="ml-1 rounded-full bg-muted px-2 text-xs font-medium text-muted-foreground tabular-nums">{of === undefined ? fmtInt(section.rows.length) : say.shownOf(section.rows.length, of)}</span></span>
              </span>
              <span className="text-xs font-normal text-muted-foreground">{what}</span>
            </span>
            {facts && <span data-facts className="text-xs font-normal text-muted-foreground tabular-nums @3xl:ml-auto @3xl:shrink-0">{facts}</span>}
          </span>
        </button>
      </h2>
      <ul id={id} hidden={!open} className="flex flex-col gap-1">
        {section.rows.map((r) => <Row key={toolKey(r)} row={r} {...rest} />)}
      </ul>
    </section>
  );
}

const flip = (set: ReadonlySet<string>, id: string): ReadonlySet<string> => {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
};

/**
 * The tools by what they are for. Sections start closed; while a search or filter narrows the list the rows are the matches, so
 * their sections start open. What is opened by hand is kept apart from what is closed during a search.
 */
export function ToolsList({ rows, filtering = false, all = rows, ...rest }: Props & { filtering?: boolean; /** Every tool, so a narrowed group says "8 of 12". */ all?: ToolRow[] }) {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  const totals = new Map(toolSections(all).map((s) => [s.id, s.rows.length]));
  return (
    <div className="@container flex min-w-0 flex-col gap-3">
      {toolSections(rows).map((s) => <Section key={s.id} section={s} of={filtering ? totals.get(s.id) : undefined} open={filtering ? !shut.has(s.id) : opened.has(s.id)}
        onToggle={() => (filtering ? setShut : setOpened)((set) => flip(set, s.id))} {...rest} />)}
    </div>
  );
}
