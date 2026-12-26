// The live card of one request under his message (docs/plans/live-card.md). It draws `cardLines` and has no deciding buttons.
import type { ReactNode } from "react";
import type { RequestCard } from "../../board/request.card.types.ts";
import { TAP, TAP_SPACE } from "@/components/card.actions.tsx";
import { ProofCard } from "@/components/proof.card.tsx";
import { StateBadge } from "@/components/state.badge.tsx";
import { WIDGET_CARD, WIDGET_INSET } from "@/components/workspace.dock.cards.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { useNow } from "@/lib/now.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { CARD_WORDS, cardLines } from "@/lib/request.card.ts";
import { taskText } from "@/lib/workspace.team.ts";

const LINK = cn(TAP, TAP_SPACE, "cursor-pointer self-start rounded-sm text-left text-xs text-primary hover:underline", FOCUS);
const QUIET = "text-xs text-muted-foreground tabular-nums";

export function RequestCardView({ card, unreadSince, cost, hidePaths, now, onGo, details }: {
  card: RequestCard; unreadSince?: number; cost?: string; hidePaths: boolean | undefined; now: number; onGo?: () => void; details?: ReactNode;
}): ReactNode {
  // The card keeps its own time, so a helper's minutes tick without the chat drawing again.
  const clock = useNow();
  const lines = cardLines(card, { now: Math.max(now, clock), unreadSince, cost, hidePaths });
  const { Icon } = lines;
  return (
    <section data-request-card aria-label={CARD_WORDS().label(lines.name)} className={cn(WIDGET_CARD, "mt-1 flex w-full min-w-0 flex-col overflow-hidden text-left")}>
      <div className="flex min-w-0 items-start gap-2 bg-widget-head px-3 py-1.5">
        <StateBadge tone={lines.tone} Icon={Icon} motion={lines.motion} size="sm" />
        {/* State and age go under a name that leaves them no room. */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
          <span title={lines.name} className="line-clamp-2 min-w-0 grow text-sm font-semibold break-words">{lines.name}</span>
          <span className="flex shrink-0 items-center gap-2">
            {lines.state && <span className={cn("text-xs font-medium", TONE_CLASSES[lines.tone].text)}>{lines.state}</span>}
            <span className={QUIET}>{lines.age}</span>
          </span>
        </div>
      </div>
      {/* With nothing to say below the head there is no panel either. */}
      <div className={cn("flex min-w-0 flex-col gap-1 px-3 py-2 [&:not(:has(>:not(.hidden)))]:hidden", WIDGET_INSET)}>
        {/* A helper's line is one line, so it moves the chat by no more than that when it comes or goes. */}
        {lines.since ? (
          <p className="flex min-w-0 gap-1 text-xs">
            <span title={lines.body} className="truncate">{lines.body}</span>
            <span className="shrink-0 text-muted-foreground tabular-nums">{[lines.since, lines.more].filter(Boolean).map((x) => `· ${x}`).join(" ")}</span>
          </p>
        ) : lines.body && <p title={lines.body} className={cn("text-xs break-words", card.row.state === "done" ? "line-clamp-3" : "line-clamp-2")}>{lines.body}</p>}
        {lines.opened && <p className={QUIET}>{lines.opened}</p>}
        {lines.proof && <div className="min-w-0 [&_figure]:[--picture-h:6rem]"><ProofCard proof={lines.proof} /></div>}
        {lines.foot && <p className={QUIET}>{lines.foot}</p>}
        {lines.go && onGo && <button type="button" onClick={onGo} className={LINK}>{lines.go}</button>}
        {details}
      </div>
    </section>
  );
}

/** A later message on a request that already has its card: a link to it, with no state of its own. */
export function AddedTo({ name, onShow }: { name: string; onShow: () => void }): ReactNode {
  const hidePaths = usePrivacy();
  return (
    <p data-request-card="added" className="mt-1 flex min-w-0 justify-end">
      <button type="button" onClick={onShow} className={cn(LINK, "flex max-w-full min-w-0")}>
        <span className="truncate">{CARD_WORDS().addedTo(taskText(name, hidePaths))}</span>
      </button>
    </p>
  );
}
