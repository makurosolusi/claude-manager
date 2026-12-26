// The Overview's headline: the verdict in one fixed slot; while something waits for him it takes him there.
import { Activity, ChevronRight, CircleAlert, CircleCheck, CircleDashed, OctagonAlert, type LucideIcon } from "lucide-react";
import { dockCardDomId } from "@/components/workspace.dock.cards.tsx";
import { WORK_STATUSES } from "@/components/workspace.dock.work.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { NEEDS_HREF } from "@/lib/managers.attention.ts";
import { tasksHref } from "@/lib/tasks.route.ts";
import type { Verdict } from "@/lib/workspace.dock.verdict.ts";

const ICONS: Record<ToneKey, LucideIcon> = { warning: CircleAlert, info: Activity, success: CircleCheck, neutral: CircleDashed, danger: OctagonAlert };

const CARD_OF = { needs: "needs", reminders: "coming", work: "work" } as const;

const stuckTasksHref = () => {
  const { path, params } = parseHash(window.location.hash);
  return tasksHref(params, { status: WORK_STATUSES.stuck }, path);
};

/**
 * To the card the sentence is about (Needs you unless `to` says otherwise), opened; when the column has none (he hid it), to its
 * page. `onLeave`: the drawer steps aside.
 */
export function goToNeeds(onLeave?: () => void, to?: Verdict["to"]): void {
  const found = document.getElementById(dockCardDomId(CARD_OF[to ?? "needs"]));
  // My work drawn inside Your requests has only a marker in that card.
  const card = (found?.closest?.("details") ?? found) as HTMLDetailsElement | null;
  if (!card) {
    onLeave?.();
    window.location.hash = to === "work" ? stuckTasksHref() : to ? hashHref("/reminders") : NEEDS_HREF;
    return;
  }
  card.open = true;
  card.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  card.querySelector("summary")?.focus({ preventScroll: true });
}

export function Headline({ tone, text, hint, to, onLeave }: Verdict & { onLeave?: () => void }) {
  const Icon = ICONS[tone];
  const line = (
    <>
      <Icon aria-hidden className={cn("mt-0.5 size-6 shrink-0", TONE_CLASSES[tone].text)} />
      <span className="min-w-0 flex-1 text-lg leading-snug font-semibold text-foreground [overflow-wrap:anywhere]">{text}</span>
    </>
  );
  // -mx-1 px-1: the icon lines up with the title and the cost line, the hover ground still has room around it.
  const box = "-mx-1 flex min-h-11 min-w-0 items-start gap-2 rounded-md px-1 py-2 text-left";
  return (
    <div role="status" className="flex min-w-0 flex-col">
      {tone === "warning" ? (
        <button type="button" onClick={() => goToNeeds(onLeave, to)} className={cn(box, "cursor-pointer hover:bg-muted/50 active:bg-muted focus-ring")}>
          {line}
          <ChevronRight aria-hidden className="mt-1 size-4 shrink-0 text-muted-foreground" />
        </button>
      ) : <p className={box}>{line}</p>}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
