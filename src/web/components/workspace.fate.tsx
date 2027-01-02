import type { ReactNode } from "react";
import type { MessageFate } from "../../board/journey.types.ts";
import { Stamp } from "@/components/stamp.tsx";
import { cn } from "@/lib/cn.ts";
import { fateWarns, fateWord, requestCostText } from "@/lib/message.fate.ts";
import { useNow } from "@/lib/now.ts";
import { stampOf } from "@/lib/stamp.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ request: "Your request:" }, { request: "Permintaan Anda:" });

/** What holds the line under a message of the owner, close below his bubble. */
export const HIS_ROW = "mt-1 flex min-w-0 flex-col";

/** Whether there is anything to say under a message of the owner. */
export const hasHisLine = (at: string | null | undefined, fate?: MessageFate, mark?: ReactNode): boolean => !!(fate || mark || stampOf(at, Date.now()));

/**
 * The one line under a message of the owner: when, what became of it (a request only) and what it cost, and whether it was answered.
 * Each part draws its dot after itself, and the parts reach past the outer edge by a dot's width: the last dot of every wrapped line is
 * cut off, so none starts or ends a line. As high as the row with the Reply buttons, so a sent message does not jump when confirmed.
 */
export function HisLine({ at, fate, answering = false, mark }: { at: string | null | undefined; fate?: MessageFate; answering?: boolean; mark?: ReactNode }) {
  const now = useNow();
  const word = fate && fateWord(fate, now, answering);
  const parts = [
    stampOf(at, now) && <Stamp at={at} />,
    fate && word && <span data-fate={fate.state}><span className="sr-only">{SAY().request} </span><span className={cn(fateWarns(word) && "text-tone-warning-fg")}>{word}</span></span>,
    fate?.cost && <span>{requestCostText(fate.cost)}</span>,
    mark,
  ].filter(Boolean);
  return (
    <div className="min-w-0 overflow-hidden text-xs text-muted-foreground tabular-nums">
      <div data-companion-row="" className="-mr-3 flex min-h-6 flex-wrap content-center items-center justify-end [@media(hover:none)]:min-h-11">
        {parts.map((part, i) => <span key={i} className="flex min-w-0 items-center">{part}<span aria-hidden className="w-3 flex-none text-center select-none">·</span></span>)}
      </div>
    </div>
  );
}
