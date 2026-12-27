import { Sparkles } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { STACK_GAP } from "@/components/face.stack.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import type { Starter } from "@/lib/workspace.hero.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ group: "Ways to start" }, { group: "Cara memulai" });

/** Suggestions that show delegation: each names who would take part and shows their faces. A click fills the composer, never sends. */
export function TeamStarters({ starters, onPick }: { starters: Starter[]; onPick: (prompt: string) => void }) {
  return (
    <div role="group" aria-label={SAY().group} className="grid gap-2 sm:grid-cols-2">
      {starters.map((s) => (
        <button key={s.label} type="button" onClick={() => onPick(s.prompt)}
          className={`group flex min-h-11 items-center gap-3 rounded-xl bg-card px-3 py-2.5 text-left hover:bg-accent motion-safe:transition-colors ${FOCUS}`}>
          {s.faces.length > 0
            ? <span aria-hidden className={`flex flex-none ${STACK_GAP}`}>{s.faces.map((f, i) => <AgentAvatar key={f} role={f} size={26} manager={i === 0} decorative className="ring-2 ring-background" />)}</span>
            : <Sparkles aria-hidden className="size-4 flex-none text-primary" />}
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-sm font-medium">{s.label}</span>
            <span className="truncate text-xs text-muted-foreground">{s.hint}</span>
          </span>
        </button>
      ))}
    </div>
  );
}
