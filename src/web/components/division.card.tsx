import type { DivisionView } from "../../server/divisions.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { cn } from "@/lib/cn.ts";
import { agentsText, colorOf, iconOf } from "@/lib/divisions.view.ts";
import { plural } from "@/lib/format.ts";

const FACES = 8;

interface Props {
  division: DivisionView;
  limits: { warn: number; max: number };
  /** Managers running for this division; undefined while unknown (the managers list failed or is loading). */
  running?: number;
}

/** One division as a card that links to its page: icon, name, purpose, faces, team size, running managers and project defaults. */
export function DivisionCard({ division: d, limits, running }: Props) {
  const Icon = iconOf(d);
  return (
    <a href={`#/divisions/${encodeURIComponent(d.id)}`}
      className="flex h-full min-w-0 flex-col gap-3 rounded-lg border bg-card p-4 outline-hidden hover:bg-surface-hover focus-visible:ring-[3px] focus-visible:ring-ring/50">
      <span className="flex items-start gap-3">
        <span aria-hidden className={cn("flex size-11 shrink-0 items-center justify-center rounded-full", colorOf(d))}><Icon className="size-5" /></span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-semibold break-words">{d.name}{d.implicit && <ToneBadge>Default</ToneBadge>}</span>
          <span className="line-clamp-2 text-sm text-muted-foreground">{d.purpose || "No purpose written yet."}</span>
        </span>
      </span>
      {d.roster.length > 0 && (
        <span className="flex flex-wrap items-center gap-1" aria-hidden>
          {d.roster.slice(0, FACES).map((n) => <span key={n} title={n} className="rounded-full bg-muted p-0.5"><AgentAvatar role={n} size={24} decorative /></span>)}
          {d.roster.length > FACES && <span className="px-1 text-xs text-muted-foreground">+{d.roster.length - FACES}</span>}
        </span>
      )}
      <span className="mt-auto flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>{agentsText(d.roster.length)}{d.roster.length > limits.warn && <span className="text-tone-warning-fg">, over {limits.warn} recommended</span>}</span>
        {!!running && <span>{plural(running, "manager")} running</span>}
        {d.projects.length > 0 && <span>Default for {plural(d.projects.length, "project")}</span>}
      </span>
    </a>
  );
}
