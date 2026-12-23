import type { MessageFate } from "../../board/journey.types.ts";
import { cn } from "@/lib/cn.ts";
import { fateWarns, fateWord, requestCostText } from "@/lib/message.fate.ts";
import { useNow } from "@/lib/now.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ request: "Your request:" }, { request: "Permintaan Anda:" });

/** Under a message of the owner that is a request: what became of it, and once it is over what it cost. Any other message has none. */
export function FateLine({ fate, answering }: { fate: MessageFate | undefined; answering: boolean }) {
  const now = useNow();
  if (!fate) return null;
  const word = fateWord(fate, now, answering);
  return (
    <p data-fate={fate.state} className="mt-1 text-right text-xs text-muted-foreground tabular-nums">
      <span className="sr-only">{SAY().request} </span>
      <span className={cn(fateWarns(word) && "text-tone-warning-fg")}>{word}</span>
      {fate.cost && ` · ${requestCostText(fate.cost)}`}
    </p>
  );
}
