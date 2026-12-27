// A question of the chat now open, in Needs you: its card stands in the chat, so here are only the answers and the way to it.
import type { MouseEvent } from "react";
import { useAnswer } from "@/components/approval.parts.tsx";
import { TriangleAlert } from "lucide-react";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { answerApproval } from "@/lib/managers.client.ts";
import { refreshNeeds } from "@/lib/needs.store.ts";
import type { NeedRow } from "@/lib/overview.suggest.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ go: "Show in chat" }, { go: "Lihat di chat" });

/** One tap answers one single-choice question; anything that needs Send is answered on its card in the chat. */
export function ChatQuestion({ ask, href, onGo }: { ask: NonNullable<NeedRow["ask"]>; href: string; onGo: (e: MouseEvent) => void }) {
  const { busy, error, send } = useAnswer((e) => /answered/i.test(e.serverMessage));
  const one = ask.questions.length === 1 && !ask.questions[0]!.multiSelect ? ask.questions[0]! : null;
  const answer = (label: string) => void send(() => answerApproval(ask.approval, { decision: "allow", answers: { [one!.question]: label } }), () => void refreshNeeds());
  return (
    <>
      <div className={cn("flex min-w-0 flex-wrap items-center gap-1.5", TAP_ROW)}>
        {one?.options.map((o) => (
          <Button key={o.label} type="button" size="xs" variant="outline" title={o.description} disabled={busy} className={cn("h-auto min-h-6 max-w-full py-1 text-left whitespace-normal [overflow-wrap:anywhere]", TAP)} onClick={() => answer(o.label)}>{o.label}</Button>
        ))}
        <a href={href} onClick={onGo} className={cn("rounded-sm text-xs text-primary hover:underline focus-ring", TAP)}>{SAY().go}</a>
      </div>
      {error && <p role="alert" className="text-xs text-tone-danger-fg"><Mark icon={TriangleAlert} />{error}</p>}
    </>
  );
}
