import { Check, Sparkles } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { STACK_GAP } from "@/components/face.stack.tsx";
import { closeMenu } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { divisionLabel } from "@/lib/workspace.manager.mark.ts";
import type { AgentKey } from "@/lib/workspace.model.ts";
import type { Hero } from "@/lib/workspace.hero.ts";

const SAY = words(
  { who: "Who works on this chat", bots: (nickname: string, n: number) => `${nickname} + ${plural(n, "bot")}`, none: "No manager, no bots" },
  { who: "Siapa yang mengerjakan chat ini", bots: (nickname, n) => `${nickname} + ${fmtInt(n)} bot`, none: "Tanpa manager, tanpa bot" },
);

/** The face of a team card: its manager's bot (faded while the team is not known yet), or a spark for plain Claude. */
export function TeamFace({ hero, size }: { hero: Pick<Hero, "manager" | "pending">; size: number }) {
  if (hero.manager || hero.pending) return <AgentAvatar role={hero.manager?.role ?? "manager"} icon={hero.manager?.icon} size={size} manager decorative className={hero.pending === "loading" ? "opacity-40 motion-safe:animate-pulse" : hero.pending ? "opacity-40" : undefined} />;
  return (
    <span aria-hidden style={{ width: size, height: size }} className="flex flex-none items-center justify-center rounded-full bg-primary/10 text-primary">
      <Sparkles className="size-1/2" />
    </span>
  );
}

/** Who runs the next chat, as large cards: Default, each division, then plain Claude. Native radios, so arrows move the pick. A pointer pick closes the popover it sits in; arrow keys (clicks with no `detail`) keep it open. */
export function TeamSwitcher({ cards, value, onPick }: { cards: Hero[]; value: AgentKey; onPick: (key: AgentKey) => void }) {
  return (
    <fieldset className="flex w-[min(560px,calc(100vw-1rem))] flex-col gap-2 p-3">
      <legend className="px-0.5 pb-2 text-sm font-semibold">{SAY().who}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {cards.map((c) => {
          const on = c.key === value;
          return (
            <label key={c.key} onClick={(e) => { if (e.detail > 0) closeMenu(e, () => {}); }} className={cn(
              "relative flex cursor-pointer items-start gap-3 rounded-xl bg-foreground/[0.04] p-3 text-left hover:bg-accent/40 has-focus-visible:outline-2 has-focus-visible:outline-solid has-focus-visible:outline-ring motion-safe:transition-colors",
              on && "bg-primary/10",
            )}>
              <input type="radio" name="workspace-team" value={c.key} checked={on} onChange={() => onPick(c.key)} className="sr-only" />
              <TeamFace hero={c} size={40} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-center gap-1.5 text-sm font-medium"><span className="truncate">{divisionLabel(c.name)}</span>{on && <Check aria-hidden className="size-4 flex-none text-primary" />}</span>
                <span className="text-xs text-muted-foreground">{c.manager ? SAY().bots(c.manager.nickname, c.bots.length) : SAY().none}</span>
                <span className="line-clamp-2 text-xs text-muted-foreground">{c.purpose}</span>
                {c.bots.length > 0 && (
                  <span aria-hidden className={cn("mt-1 flex", STACK_GAP)}>
                    {c.bots.slice(0, 6).map((b) => <AgentAvatar key={b.name} role={b.name} size={20} decorative className="ring-2 ring-card" />)}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
