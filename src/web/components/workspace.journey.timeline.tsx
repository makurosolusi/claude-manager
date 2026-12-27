import { Activity, CircleAlert, CircleCheck, TriangleAlert, type LucideIcon } from "lucide-react";
import type { JourneyEvent } from "../../board/journey.types.ts";
import { Pager, useCardPager } from "@/components/pager.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { sayText } from "@/lib/requests.words.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { agoText } from "@/lib/workspace.journey.ts";
import { words } from "../../lang/lang.ts";

/** Events shown before "Show all". */
export const TIMELINE_SHOWN = 5;

const SAY = words(
  { title: "What happened so far", fewer: "Show fewer", all: (n: number) => `Show all (${n})` },
  { title: "Yang sudah terjadi", fewer: "Tampilkan lebih sedikit", all: (n) => `Tampilkan semua (${n})` },
);

/** What an event came to, by its tone. */
const OUTCOME: Record<JourneyEvent["tone"], LucideIcon> = { info: Activity, success: CircleCheck, warning: TriangleAlert, danger: CircleAlert };

/** "What happened so far", newest first: its outcome, the sentence and how long ago. Text is masked in privacy mode. */
export function JourneyTimeline({ events, now, hidePaths, all, onToggleAll }: { events: readonly JourneyEvent[]; now: number; hidePaths: boolean | undefined; all: boolean; onToggleAll: () => void }) {
  const { visible, pager } = useCardPager(all ? events : events.slice(0, TIMELINE_SHOWN));
  if (events.length === 0) return null;
  const t = SAY();
  return (
    <section aria-label={t.title} className="flex flex-col gap-1.5">
      <h4 className="text-xs font-medium text-muted-foreground">{t.title}</h4>
      <ol className="flex flex-col gap-1.5 border-l pl-3">
        {visible.map((e, i) => {
          const Icon = OUTCOME[e.tone];
          return (
            <li key={`${e.at}:${i}`} className="relative flex min-w-0 items-baseline gap-2 text-xs">
              {/* Centred on the line; its own ground keeps the line from crossing it. */}
              <Icon aria-hidden className={cn("absolute top-0.5 -left-[18.5px] size-3 rounded-full bg-card", TONE_CLASSES[e.tone === "info" ? "neutral" : e.tone].text)} />
              <span className="min-w-0 flex-1 break-words">{taskText(sayText(e), hidePaths)}</span>
              <span className="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">{agoText(e.at, now)}</span>
            </li>
          );
        })}
      </ol>
      <Pager {...pager} label={t.title} />
      {events.length > TIMELINE_SHOWN && (
        <button type="button" onClick={onToggleAll} className="inline-flex min-h-8 items-center self-start rounded-md px-1 text-xs font-medium text-muted-foreground underline-offset-2 outline-hidden hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">
          {all ? t.fewer : t.all(events.length)}
        </button>
      )}
    </section>
  );
}
