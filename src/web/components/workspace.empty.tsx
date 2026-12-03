import { Sparkles } from "lucide-react";
import { greeting, STARTERS } from "@/lib/workspace.model.ts";

/** Hello and the question that starts a chat. */
export function Greeting() {
  return (
    <h1 className="flex flex-col items-center justify-center gap-2 text-center font-serif sm:flex-row sm:gap-3 text-3xl font-normal tracking-tight sm:text-4xl">
      <Sparkles aria-hidden className="size-7 shrink-0 text-primary" />
      <span>{greeting(new Date().getHours())}. What can I help with?</span>
    </h1>
  );
}

/** Three starter chips: a click puts the prompt in the composer so it can be edited before sending. */
export function Starters({ onPick }: { onPick: (prompt: string) => void }) {
  return (
    <div role="group" aria-label="Ways to start" className="flex flex-wrap justify-center gap-2">
      {STARTERS.map((s) => (
        <button key={s.label} type="button" onClick={() => onPick(s.prompt)} className="inline-flex min-h-9 items-center rounded-full border bg-card px-4 text-sm outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">{s.label}</button>
      ))}
    </div>
  );
}
