import { CircleAlert, CircleCheck, CircleDashed } from "lucide-react";
import type { Card } from "../../board/board.types.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";

/** Headline and tone of a card state: green "Done", amber "Done, with N debt", neutral "Still open: N" (N = what is left to do; 0 says just "Still open"). */
export function cardLabel(state: Card["state"], debt: number, open: number): { title: string; tone: ToneKey } {
  if (state === "done") return { title: "Done", tone: "success" };
  if (state === "done-debt") return { title: `Done, with ${debt} debt`, tone: "warning" };
  return { title: open ? `Still open: ${open}` : "Still open", tone: "neutral" };
}

const ICON = { done: CircleCheck, "done-debt": CircleAlert, open: CircleDashed } as const;

const List = ({ label, items }: { label: string; items: readonly string[] }) => items.length > 0 && (
  <div><dt className="text-xs font-medium text-muted-foreground">{label}</dt><dd><ul className="list-disc pl-4">{items.map((t, i) => <li key={i}>{t}</li>)}</ul></dd></div>
);

/** The closing card under the last finished reply: what got done, the debt left, and what comes next. */
export function WorkCard({ card, className }: { card: Card; className?: string }) {
  const { title, tone } = cardLabel(card.state, card.debt.length, card.next.length);
  const Icon = ICON[card.state];
  return (
    <section aria-label="Closing card" data-state={card.state} className={cn("flex flex-col gap-1.5 rounded-md border px-3 py-2 text-sm", TONE_CLASSES[tone].badge, className)}>
      <h4 className="flex items-center gap-1.5 font-medium"><Icon aria-hidden className="size-4 shrink-0" />{title}</h4>
      <dl className="flex flex-col gap-1 text-foreground">
        <List label="Done" items={card.done} />
        <List label="Debt" items={card.debt.map((d) => d.text)} />
        <List label="Next" items={card.next} />
      </dl>
    </section>
  );
}
