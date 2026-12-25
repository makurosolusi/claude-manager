import { useId } from "react";
import { cn } from "@/lib/cn.ts";
import { colorOf, DIVISION_COLORS, DIVISION_ICONS, iconOf } from "@/lib/divisions.view.ts";
import { DIV_SAY } from "@/lib/divisions.words.ts";

interface Props {
  name: string;
  icon: string;
  color: string;
  /** Fallback icon while none is picked. */
  template?: string | null;
  onChange: (look: { icon?: string; color?: string }) => void;
}

const SWATCH = "flex size-11 cursor-pointer items-center justify-center rounded-md border has-[:checked]:border-foreground has-[:checked]:ring-2 has-[:checked]:ring-foreground/20 has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50 hover:bg-surface-hover sm:size-9";

/** Icon and colour of a division as two compact native radio groups (arrow keys move within each; each swatch is named), with a live preview. */
export function DivisionLook({ name, icon, color, template, onChange }: Props) {
  const id = useId();
  const Icon = iconOf({ icon, template });
  const say = DIV_SAY();
  return (
    <div className="flex min-w-0 flex-wrap items-start gap-x-6 gap-y-3">
      <div className="flex items-center gap-3" aria-hidden>
        <span className={cn("flex size-12 shrink-0 items-center justify-center rounded-xl", colorOf({ color }))}><Icon className="size-6" /></span>
        <span className="min-w-0 max-w-40 truncate text-sm font-medium">{name || say.newDivision}</span>
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <span id={`${id}-i`} className="text-sm font-medium">{say.icon}</span>
          <div role="radiogroup" aria-labelledby={`${id}-i`} className="flex flex-wrap gap-1.5">
            {Object.entries(DIVISION_ICONS).map(([key, { icon: Ic }]) => { const label = say.icons[key as keyof typeof say.icons]; return (
              <label key={key} title={label} className={SWATCH}>
                <input type="radio" name={`${id}-icon`} value={key} className="sr-only" checked={icon === key} onChange={() => onChange({ icon: key })} />
                <Ic aria-hidden className="size-4" /><span className="sr-only">{label}</span>
              </label>
            ); })}
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <span id={`${id}-c`} className="text-sm font-medium">{say.colour}</span>
          <div role="radiogroup" aria-labelledby={`${id}-c`} className="flex flex-wrap gap-1.5">
            {Object.entries(DIVISION_COLORS).map(([key, { cls }]) => { const label = say.colors[key as keyof typeof say.colors]; return (
              <label key={key} title={label} className={SWATCH}>
                <input type="radio" name={`${id}-color`} value={key} className="sr-only" checked={color === key} onChange={() => onChange({ color: key })} />
                <span aria-hidden className={cn("size-5 rounded-full border", cls)} /><span className="sr-only">{label}</span>
              </label>
            ); })}
          </div>
        </div>
      </div>
    </div>
  );
}
