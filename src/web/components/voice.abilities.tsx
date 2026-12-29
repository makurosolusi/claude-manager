import { Bell, CircleCheck, Info, Mic, Repeat, Send, TriangleAlert, Volume2, type LucideIcon } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { Switch } from "@/components/claude.ui.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import type { Ability, AbilityId } from "@/lib/voice.abilities.ts";

// Settings › Voice › What voice can do: one row per ability with its state.

const ICON: Readonly<Record<AbilityId, LucideIcon>> = { mic: Mic, conversation: Repeat, replies: Volume2, updates: Bell, telegram: Send };
const BADGE_ICON: Readonly<Record<ToneKey, LucideIcon>> = { success: CircleCheck, warning: TriangleAlert, danger: TriangleAlert, info: Info, neutral: Info };
const UPDATES_LABEL = "Spoken updates";

/** The ability rows. `updates`: the Spoken updates switch (null while it loads). Pure; the page owns the data. */
export function AbilityRows({ abilities, updates, disabled }: {
  abilities: readonly Ability[]; disabled: boolean; updates: { on: boolean; onToggle: () => void } | null;
}) {
  return (
    <section aria-labelledby="voice-abilities-title" className="flex flex-col gap-2">
      <h2 id="voice-abilities-title" className="px-1 text-[13px] font-medium text-muted-foreground">What voice can do</h2>
      <div className="flex flex-col overflow-hidden rounded-lg bg-card">
        <ul className="flex flex-col gap-1">
          {abilities.map((a) => {
            const Icon = ICON[a.id];
            const BadgeIcon = a.badge ? BADGE_ICON[a.badge.tone] : null;
            return (
              <li key={a.id} data-spot={`voice-ability-${a.id}`} className="flex min-w-0 flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <span aria-hidden className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><Icon className="size-4" /></span>
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-sm font-medium text-foreground">{a.title}</span>
                    <span className="break-words text-xs text-muted-foreground">{a.hint}</span>
                    {a.note && <span className="break-words text-xs text-muted-foreground">{a.note}</span>}
                  </div>
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:pl-11 sm:shrink-0 sm:justify-end">
                  {a.id === "updates" && updates && (
                    <span className="flex items-center gap-1 text-sm">
                      <Switch on={updates.on} label={UPDATES_LABEL} busy={disabled} onToggle={updates.onToggle} />
                      <span className="text-muted-foreground">{updates.on ? "On" : "Off"}</span>
                    </span>
                  )}
                  {a.badge && BadgeIcon && (
                    <span role="status" className="min-w-0 max-w-full">
                      <ToneBadge wrap tone={a.badge.tone} lead={a.badge.tone === "info" ? <ActMark act="look" className="text-current" /> : <BadgeIcon aria-hidden className="size-3.5 shrink-0" />}>{a.badge.text}</ToneBadge>
                    </span>
                  )}
                  {a.fix && <a href={a.fix.href} className={cn(buttonVariants({ size: "sm", variant: "outline" }), "max-sm:min-h-11 max-sm:w-full")}>{a.fix.label}</a>}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
