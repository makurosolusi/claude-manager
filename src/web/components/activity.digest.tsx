import { Fragment, type ReactNode, useState } from "react";
import { Bell, Cpu, TriangleAlert } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { ActivityRow } from "@/components/activity.row.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { AnswerDetails } from "@/components/answers.log.tsx";
import { useManagerLabel } from "@/components/notes.author.tsx";
import { NoticeDetails } from "@/components/notice.row.tsx";
import { DecisionDetails } from "@/components/policy.decisions.tsx";
import { ReminderDetails } from "@/components/reminder.history.tsx";
import { WindowRow } from "@/components/windows.row.tsx";
import { WorkPanel } from "@/components/work.panel.tsx";
import { WorkDetails } from "@/components/work.row.tsx";
import type { FeedItem, FeedRow } from "@/lib/activity.feed.ts";
import { plainSession, rowText } from "@/lib/activity.sentence.ts";
import { botIcon } from "@/lib/bot.persona.ts";
import { fmtTime } from "@/lib/format.ts";
import { whoOf } from "@/lib/notice.detail.ts";
import type { WorkRowItem } from "@/lib/work.client.ts";

const SAY = words({ earlier: "Earlier" }, { earlier: "Sebelumnya" });

function icon(item: FeedItem): ReactNode {
  const face = (role: string, manager = false, chosen?: string | null) => <AgentAvatar role={role} manager={manager} icon={chosen ?? botIcon(role)} size={20} decorative />;
  switch (item.source) {
    case "work": {
      const w = item.item;
      if (w.kind === "problem") return <TriangleAlert aria-hidden className="size-4 text-muted-foreground" />;
      if (w.kind === "model") return <Cpu aria-hidden className="size-4 text-muted-foreground" />;
      return face(plainSession(w) ? "main" : w.who, !w.agentId && !!w.managerId);
    }
    case "notices": {
      if ("gap" in item) return null;
      const who = whoOf(item.group.row);
      return face(who.face, who.face === "manager");
    }
    case "decisions": return face(item.record.worker);
    case "answers": return face(item.answer.who.face);
    case "reminders": return <Bell aria-hidden className="size-4 text-muted-foreground" />;
  }
}

/** Everything recorded about one event. */
function Details({ item, onSteps }: { item: FeedItem; onSteps: (row: WorkRowItem) => void }) {
  switch (item.source) {
    case "work": return <WorkDetails item={item.item} onOpen={onSteps} />;
    case "notices": return "gap" in item ? null : <NoticeDetails group={item.group} full />;
    case "decisions": return <DecisionDetails r={item.record} />;
    case "answers": return <AnswerDetails r={item.answer} full />;
    case "reminders": return <ReminderDetails h={item.line} />;
  }
}

/**
 * The rows of Activity under their days, newest first. `since` draws the "Earlier" line above the first row already seen;
 * `card` puts each day in its own card. Which rows are open is kept by the row's fold key, so a refresh leaves them open.
 */
export function ActivityDigest({ rows, since, tick = 0, card = false }: { rows: readonly FeedRow[]; since?: string | null; tick?: number; card?: boolean }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [steps, setSteps] = useState<WorkRowItem>();
  const manager = useManagerLabel();
  const toggle = (key: string) => setOpen((old) => { const next = new Set(old); if (!next.delete(key)) next.add(key); return next; });
  const seen = (r: FeedRow) => !!since && Date.parse(r.at) <= Date.parse(since);
  const earlier = rows.find((r, i) => i > 0 && seen(r) && !seen(rows[i - 1]!))?.key;
  const days: FeedRow[][] = [];
  for (const r of rows) {
    if (days.at(-1)?.[0]?.day !== r.day) days.push([]);
    days.at(-1)!.push(r);
  }
  return (
    <>
      {days.map((day) => (
        <section key={day[0]!.day} aria-label={day[0]!.dayLabel} className={card ? "rounded-lg border bg-card px-3 py-2 sm:px-4" : undefined}>
          <h3 className="text-sm font-semibold">{day[0]!.dayLabel}</h3>
          <ul className="flex flex-col divide-y">
            {day.map((row) => {
              const first = row.items[0]!;
              return (
                <Fragment key={row.key}>
                  {row.key === earlier && (
                    <li role="separator" className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
                      <span aria-hidden className="h-px flex-1 bg-border" />{SAY().earlier}<span aria-hidden className="h-px flex-1 bg-border" />
                    </li>
                  )}
                  {first.source === "notices" && "gap" in first ? <WindowRow gap={first.gap} /> : (
                    <ActivityRow {...rowText(row, manager)} icon={icon(first)} at={row.at} open={open.has(row.key)} onToggle={() => toggle(row.key)}>
                      {row.items.map((item) => (
                        <div key={item.key} className="flex flex-col gap-1">
                          {row.items.length > 1 && item.at && <time dateTime={item.at} className="text-xs font-medium tabular-nums">{fmtTime(item.at)}</time>}
                          <Details item={item} onSteps={setSteps} />
                        </div>
                      ))}
                    </ActivityRow>
                  )}
                </Fragment>
              );
            })}
          </ul>
        </section>
      ))}
      <WorkPanel row={steps} tick={tick} onClose={() => setSteps(undefined)} />
    </>
  );
}
