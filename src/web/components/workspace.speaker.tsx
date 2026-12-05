import { Check, Sparkles } from "lucide-react";
import type { PoolAgent } from "../../server/divisions.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { cn } from "@/lib/cn.ts";
import type { Speaker } from "@/lib/workspace.persona.ts";
import { attributionOf, type Mood } from "@/lib/workspace.turn.ts";

/** Ring around the speaker's face per mood. Still under reduced motion: the ring colour and the check carry the state. */
const MOOD_RING: Record<Mood, string> = {
  planning: "ring-2 ring-tone-info-fg/50 motion-safe:animate-pulse",
  waiting: "border-2 border-dashed border-tone-info-fg/70 motion-safe:animate-[spin_4s_linear_infinite]",
  checking: "ring-2 ring-tone-warning-fg/60 motion-safe:animate-pulse",
  done: "",
};

/** Who answers, as a face that reacts to what it is doing: thinking, waiting on bots, checking, done. Plain Claude is a spark. */
export function SpeakerFace({ speaker, size, mood }: { speaker: Speaker; size: number; mood?: Mood }) {
  return (
    <span className="relative inline-flex shrink-0 rounded-full" data-mood={mood}>
      {mood && mood !== "done" && <span aria-hidden className={cn("absolute -inset-1 rounded-full", MOOD_RING[mood])} />}
      {speaker.manager ? <AgentAvatar role={speaker.role} size={size} manager decorative />
        : <span aria-hidden style={{ width: size, height: size }} className="flex items-center justify-center rounded-full bg-primary/10 text-primary"><Sparkles className="size-1/2" /></span>}
      {mood === "done" && (
        <span aria-hidden className="absolute -right-0.5 -bottom-0.5 flex size-3.5 items-center justify-center rounded-full border-2 border-background bg-tone-success-fg text-background">
          <Check className="size-2" strokeWidth={4} />
        </span>
      )}
    </span>
  );
}

/** The faces of the bots a reply went to, overlapping. */
export function FaceStack({ roles, size = 20, max = 4 }: { roles: readonly string[]; size?: number; max?: number }) {
  return (
    <span aria-hidden className="flex -space-x-1.5">
      {roles.slice(0, max).map((r) => <AgentAvatar key={r} role={r} size={size} decorative className="rounded-full ring-2 ring-background" />)}
      {roles.length > max && <span style={{ height: size, minWidth: size }} className="flex items-center justify-center rounded-full bg-muted px-1 text-[10px] font-medium ring-2 ring-background">+{roles.length - max}</span>}
    </span>
  );
}

/** The top of a reply: "Max · Manager · Default", then who it went to ("Max delegated to Cody (coder) and Tess (tester)"). */
export function SpeakerLine({ speaker, bots, pool, mood }: { speaker: Speaker; bots: readonly string[]; pool?: readonly PoolAgent[]; mood?: Mood }) {
  const said = attributionOf(speaker, bots, pool);
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <SpeakerFace speaker={speaker} size={28} mood={mood} />
      <div className="flex min-w-0 flex-col leading-tight">
        <p className="truncate text-[13px]">
          <span className="font-semibold">{speaker.nickname}</span>
          {speaker.manager && <span className="text-muted-foreground"> · {speaker.title}{speaker.team && speaker.title === "Manager" ? ` · ${speaker.team}` : ""}</span>}
        </p>
        {said && (
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            {bots.length > 0 && <FaceStack roles={bots} size={16} />}
            <span className="truncate">{said}</span>
          </p>
        )}
      </div>
    </div>
  );
}
