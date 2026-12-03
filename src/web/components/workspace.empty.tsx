import { BookOpen, Bug, FlaskConical, Sparkles } from "lucide-react";
import { greeting, STARTERS } from "@/lib/workspace.model.ts";

/** One icon per starter, in STARTERS order. */
const STARTER_ICONS = [BookOpen, Bug, FlaskConical] as const;

/** Hello and the question that starts a chat. */
export function Greeting() {
  return (
    <h1 className="flex items-center justify-center gap-2.5 text-center font-serif text-2xl font-normal tracking-tight text-balance sm:text-[28px]">
      <Sparkles aria-hidden className="size-6 shrink-0 text-primary max-sm:hidden" />
      <span>{greeting(new Date().getHours())}. What can I help with?</span>
    </h1>
  );
}

/** Three compact starters: a click puts the prompt in the composer so it can be edited before sending. */
export function Starters({ onPick }: { onPick: (prompt: string) => void }) {
  return (
    <div role="group" aria-label="Ways to start" className="flex flex-wrap justify-center gap-2">
      {STARTERS.map((s, i) => {
        const Icon = STARTER_ICONS[i] ?? Sparkles;
        return (
          <button key={s.label} type="button" onClick={() => onPick(s.prompt)} className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-background px-2.5 text-[13px] text-muted-foreground outline-hidden hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:h-11">
            <Icon aria-hidden className="size-3.5" />{s.label}
          </button>
        );
      })}
    </div>
  );
}
