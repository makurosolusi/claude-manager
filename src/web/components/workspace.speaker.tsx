import { Sparkles } from "lucide-react";
import { words } from "../../lang/lang.ts";
import type { PoolAgent } from "../../server/divisions.types.ts";
import { ActFace } from "@/components/act.mark.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { STACK_GAP } from "@/components/face.stack.tsx";
import { hasFace, ManagerAvatar } from "@/components/manager.avatar.tsx";
import { Stamp } from "@/components/stamp.tsx";
import { actOfMood, type Act } from "@/lib/act.ts";
import { speakerName, type Speaker } from "@/lib/workspace.persona.ts";
import { attributionOf, type Mood } from "@/lib/workspace.turn.ts";

/** Who answers, as a face with a badge for what it is doing; `act` wins over what the mood says. Plain Claude is a spark. */
export function SpeakerFace({ speaker, size, mood, act }: { speaker: Speaker; size: number; mood?: Mood; act?: Act }) {
  return (
    <span className="inline-flex shrink-0" data-mood={mood}>
      <ActFace act={act ?? (mood && actOfMood(mood))} size={size}>
        {speaker.manager && hasFace(speaker.animal) ? <ManagerAvatar animal={speaker.animal} call={speaker.call} size={size} />
          : speaker.manager ? <AgentAvatar role={speaker.role} icon={speaker.icon} size={size} manager decorative />
          : <span aria-hidden style={{ width: size, height: size }} className="flex items-center justify-center rounded-full bg-primary/10 text-primary"><Sparkles className="size-1/2" /></span>}
      </ActFace>
    </span>
  );
}

/** The faces of the bots a reply went to, in a row. */
export function FaceStack({ roles, size = 20, max = 4 }: { roles: readonly string[]; size?: number; max?: number }) {
  return (
    <span aria-hidden className={`flex ${STACK_GAP}`}>
      {roles.slice(0, max).map((r) => <AgentAvatar key={r} role={r} size={size} decorative className="ring-2 ring-background" />)}
      {roles.length > max && <span style={{ height: size, minWidth: size }} className="flex items-center justify-center rounded-full bg-muted px-1 text-[10px] font-medium ring-2 ring-background">+{roles.length - max}</span>}
    </span>
  );
}

const SAY = words({ builtin: "Default" }, { builtin: "Bawaan" });

/** The top of a reply: "Max · Manager · Default", then who it went to ("Max delegated to Cody (coder) and Tess (tester)"). */
export function SpeakerLine({ speaker, bots, pool, mood, at }: { speaker: Speaker; bots: readonly string[]; pool?: readonly PoolAgent[]; mood?: Mood; at?: string | null }) {
  const said = attributionOf(speaker, bots, pool);
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <SpeakerFace speaker={speaker} size={28} mood={mood} />
      <div className="flex min-w-0 flex-col leading-tight">
        <div className="flex min-w-0 items-baseline gap-2">
          <p className="truncate text-[13px]">
            <span className="font-semibold">{speakerName(speaker)}</span>
            {speaker.manager && <span className="text-muted-foreground"> · {speaker.title}{speaker.team && speaker.title === "Manager" ? ` · ${speaker.team === "Default" ? SAY().builtin : speaker.team}` : ""}</span>}
          </p>
          <Stamp at={at} className="shrink-0" />
        </div>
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
