import { useId } from "react";
import type { TemplateView } from "../../server/divisions.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { cn } from "@/lib/cn.ts";
import { agentsText } from "@/lib/divisions.text.ts";
import { colorOf, iconOf } from "@/lib/divisions.view.ts";
import { DIV_SAY } from "@/lib/divisions.words.ts";
import { purposeText } from "@/lib/divisions.purpose.ts";

const FACES = 6;
/** Value of the "Blank" choice (templates have non-empty ids). */
export const BLANK = "";

const CARD = "flex min-h-11 cursor-pointer gap-3 rounded-lg border p-3 has-[:checked]:border-foreground has-[:checked]:bg-muted has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50 hover:bg-surface-hover";

/** Step 1 of New division: one radio card per template plus Blank (native radios, so arrow keys move between them). */
export function TemplateChoice({ templates, value, onChange }: { templates: readonly TemplateView[]; value: string; onChange: (id: string) => void }) {
  const name = useId();
  const say = DIV_SAY();
  const options = [...templates.map((t) => ({ ...t, blank: false })), { id: BLANK, name: "", purpose: "", roster: [] as string[], blank: true }];
  return (
    <div role="radiogroup" aria-label={say.startFrom}className="grid gap-2 sm:grid-cols-2">
      {options.map((t) => {
        const Icon = iconOf({ template: t.id });
        return (
          <label key={t.id || "blank"} className={CARD}>
            <input type="radio" name={name} className="sr-only" checked={value === t.id} onChange={() => onChange(t.id)} />
            <span aria-hidden className={cn("flex size-9 shrink-0 items-center justify-center rounded-full", colorOf({}))}><Icon className="size-4" /></span>
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-sm font-semibold">{t.blank ? say.blank : t.name}</span>
              {!t.blank && <span className="text-xs text-muted-foreground">{purposeText(t)}</span>}
              {t.roster.length > 0 && (
                <span className="flex flex-wrap items-center gap-1" aria-hidden>
                  {t.roster.slice(0, FACES).map((n) => <AgentAvatar key={n} role={n} size={20} decorative />)}
                </span>
              )}
              {!t.blank && <span className="text-xs text-muted-foreground">{agentsText(t.roster.length)}</span>}
            </span>
          </label>
        );
      })}
    </div>
  );
}
