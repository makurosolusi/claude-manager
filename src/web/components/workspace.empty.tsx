import { BookOpen, Bug, FlaskConical, LayoutList, Lightbulb, Sparkles, Target } from "lucide-react";
import { CENTRAL_STARTERS } from "@/lib/central.ts";
import { greeting, STARTERS } from "@/lib/workspace.model.ts";
import { words } from "../../lang/lang.ts";

/** One icon per starter, in STARTERS order; Central's in CENTRAL_STARTERS order. */
const STARTER_ICONS = [BookOpen, Bug, FlaskConical] as const;
const CENTRAL_ICONS = [LayoutList, Target, Lightbulb] as const;

const SAY = words(
  { ask: (hello: string) => `${hello}. What can I help with?`, ways: "Ways to start" },
  { ask: (hello) => `${hello}. Ada yang bisa dibantu?`, ways: "Cara memulai" },
);

/** Hello and the question that starts a chat. */
export function Greeting() {
  return (
    <h1 className="flex items-center justify-center gap-2.5 text-center font-serif text-2xl font-normal tracking-tight text-balance sm:text-[28px]">
      <Sparkles aria-hidden className="size-6 shrink-0 text-primary max-sm:hidden" />
      <span>{SAY().ask(greeting(new Date().getHours()))}</span>
    </h1>
  );
}

/** Three compact starters, the project ones or Central's (`central`): a click puts the prompt in the composer so it can be edited before sending. */
export function Starters({ onPick, central = false }: { onPick: (prompt: string) => void; central?: boolean }) {
  const items = central ? Object.values(CENTRAL_STARTERS()) : STARTERS;
  const icons = central ? CENTRAL_ICONS : STARTER_ICONS;
  return (
    <div role="group" aria-label={SAY().ways} className="flex flex-wrap justify-center gap-2">
      {items.map((s, i) => {
        const Icon = icons[i] ?? Sparkles;
        return (
          <button key={s.label} type="button" onClick={() => onPick(s.prompt)} className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-background px-2.5 text-[13px] text-muted-foreground outline-hidden hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:h-11">
            <Icon aria-hidden className="size-3.5" />{s.label}
          </button>
        );
      })}
    </div>
  );
}
