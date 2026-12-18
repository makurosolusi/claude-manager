import { Circle, CircleCheck, ListChecks, LoaderCircle } from "lucide-react";
import type { PoolAgent } from "../../server/divisions.types.ts";
import { Face } from "@/components/workspace.team.tsx";
import { SpeakerFace } from "@/components/workspace.speaker.tsx";
import { cn } from "@/lib/cn.ts";
import { personaFor, speakerName, type Speaker } from "@/lib/workspace.persona.ts";
import { planProgress, type PlanItem, type PlanStatus } from "@/lib/workspace.plan.ts";

const STATUS: Record<PlanStatus, { word: string; icon: typeof Circle; tone: string }> = {
  pending: { word: "To do", icon: Circle, tone: "text-muted-foreground" },
  in_progress: { word: "In progress", icon: LoaderCircle, tone: "text-tone-info-fg motion-safe:animate-spin" },
  completed: { word: "Done", icon: CircleCheck, tone: "text-tone-success-fg" },
};

/** The manager's plan as a live checklist: who owns each step (a bot's face, else the manager's) and where it stands. */
export function PlanCard({ items, speaker, working, pool }: { items: PlanItem[]; speaker: Speaker; working: ReadonlySet<string>; pool?: readonly PoolAgent[] }) {
  const done = items.filter((i) => i.status === "completed").length;
  return (
    <section aria-label="Plan" className="flex flex-col overflow-hidden rounded-xl border bg-card">
      <header className="flex items-center gap-2 border-b px-3 py-2 text-sm">
        <ListChecks aria-hidden className="size-4 text-muted-foreground" />
        <span className="font-medium">Plan</span>
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">{planProgress(items)}</span>
        <span aria-hidden className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
          <span className="block h-full rounded-full bg-tone-success-fg motion-safe:transition-[width] motion-safe:duration-500" style={{ width: `${(done / items.length) * 100}%` }} />
        </span>
      </header>
      <ol className="flex flex-col divide-y">
        {items.map((it) => {
          const s = STATUS[it.status];
          const owner = it.owner ? personaFor(it.owner, pool).nickname : speakerName(speaker);
          return (
            <li key={it.id} className="flex min-w-0 items-start gap-2.5 px-3 py-2 text-sm">
              <s.icon aria-label={s.word} className={cn("mt-0.5 size-4 shrink-0", s.tone)} />
              <span className={cn("min-w-0 flex-1 break-words", it.status === "completed" && "text-muted-foreground line-through decoration-muted-foreground/50")}>{it.text}</span>
              <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground" title={`Owner: ${owner}`}>
                {it.owner ? <Face role={it.owner} size={20} working={working.has(it.owner)} /> : <SpeakerFace speaker={speaker} size={20} />}
                <span className="max-sm:sr-only">{owner}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
