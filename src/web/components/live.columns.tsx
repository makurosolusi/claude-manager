import type { LiveSession } from "../../server/dashboard.types.ts";
import { ContextBar } from "@/components/context.bar.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { LIVE_SAY } from "@/components/live.page.words.ts";
import type { Column } from "@/components/data.table.tsx";
import { ModelBadge } from "@/components/model.badge.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { SessionCell } from "@/components/session.cell.tsx";
import { SessionStatusBadge } from "@/components/status.badge.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { LEVEL_ICON } from "@/lib/icon.map.ts";
import { levelOf, usedPct } from "@/lib/live.table.ts";
import { LEVEL_TONE } from "@/lib/status.level.ts";

/** Columns the View menu may hide (the Session column always stays). */
export function liveHideable(): { id: string; label: string }[] {
  const t = LIVE_SAY();
  return [{ id: "status", label: t.statusLabel }, { id: "model", label: t.model }, { id: "context", label: t.context }, { id: "last", label: t.lastActive }];
}

/** Context cell: the full bar from sm up; below sm only the % with its level icon and tone. */
function ContextCell({ s }: { s: LiveSession }) {
  const level = levelOf(s);
  const tone = TONE_CLASSES[LEVEL_TONE[level]];
  const Icon = LEVEL_ICON[level];
  return (
    <>
      <span className="ml-auto block w-36 max-sm:hidden"><ContextBar used={s.context_used} window={s.context_window} size="sm" stacked /></span>
      <span className={"inline-flex items-center justify-end gap-1 font-medium text-foreground sm:hidden"}>
        <Icon aria-hidden className={cn("size-3.5", tone.text)} />
        {usedPct(s)}%
      </span>
    </>
  );
}

/** Live sessions table columns; `now` drives the status badge, `hidden` are the columns the View menu turned off, `line` is a row's second line. */
export function liveColumns(now: number, hidden: readonly string[] = [], line?: (s: LiveSession) => string | undefined): Column<LiveSession>[] {
  const t = LIVE_SAY();
  const session = (s: LiveSession) => (
    // One box: below sm the row link is a flex row, which would set these lines side by side.
    <span className="block w-full min-w-0">
      <SessionCell id={s.id} title={s.title} projectCwd={s.project_cwd} lastTs={s.last_ts} now={now} />
      {/* From sm to 2xl the model column would squeeze the title: it sits under it. */}
      {!hidden.includes("model") && <span className="flex text-xs max-sm:hidden 2xl:hidden"><ModelBadge model={s.model} /></span>}
      {line?.(s) && <span className="block text-xs break-words whitespace-normal text-muted-foreground max-sm:pb-2">{line(s)}</span>}
    </span>
  );
  return [
    { id: "session", header: t.session, primary: true, cell: session },
    { id: "status", header: t.statusLabel, cell: (s) => <SessionStatusBadge lastTs={s.last_ts} now={now} />, width: "w-24", hideBelow: "sm" },
    { id: "model", header: t.model, cell: (s) => <ModelBadge model={s.model} />, width: "w-40", hideBelow: "2xl" },
    { id: "context", header: <><span className="max-sm:hidden">{t.contextUsed}</span><span className="sm:hidden">{t.used}</span></>, cell: (s) => <ContextCell s={s} />, align: "right", sortKey: "context", width: "sm:w-44" },
    { id: "cost", header: <><span className="max-sm:hidden">{t.costEst}</span><span className="sm:hidden">{t.cost}</span></>, cell: (s) => <CostCell usd={s.cost_usd} />, align: "right", sortKey: "cost", width: "w-20 sm:w-24" },
    { id: "last", header: t.lastActive, cell: (s) => <RelativeTime iso={s.last_ts} />, align: "right", sortKey: "last", width: "w-24", hideBelow: "sm" },
  ];
}
