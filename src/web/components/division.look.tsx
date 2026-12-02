import { useId } from "react";
import { cn } from "@/lib/cn.ts";
import { colorOf, DIVISION_COLORS, DIVISION_ICONS, iconOf } from "@/lib/divisions.view.ts";

interface Props {
  name: string;
  icon: string;
  color: string;
  /** Fallback icon while none is picked. */
  template?: string | null;
  onChange: (look: { icon?: string; color?: string }) => void;
}

const OPTION = "flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-2.5 text-sm has-[:checked]:border-foreground has-[:checked]:bg-muted has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50 hover:bg-surface-hover sm:min-h-9";

/** Icon and colour of a division as two native radio groups (arrow keys move within each), with a live preview of the disc. */
export function DivisionLook({ name, icon, color, template, onChange }: Props) {
  const id = useId();
  const Icon = iconOf({ icon, template });
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center gap-3" aria-hidden>
        <span className={cn("flex size-11 shrink-0 items-center justify-center rounded-full", colorOf({ color }))}><Icon className="size-5" /></span>
        <span className="min-w-0 truncate text-sm font-medium">{name || "New division"}</span>
      </div>
      <div className="flex flex-col gap-1.5">
        <span id={`${id}-i`} className="text-sm font-medium">Icon</span>
        <div role="radiogroup" aria-labelledby={`${id}-i`} className="flex flex-wrap gap-1.5">
          {Object.entries(DIVISION_ICONS).map(([key, { icon: Ic, label }]) => (
            <label key={key} className={OPTION}>
              <input type="radio" name={`${id}-icon`} value={key} className="sr-only" checked={icon === key} onChange={() => onChange({ icon: key })} />
              <Ic aria-hidden className="size-4" />{label}
            </label>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <span id={`${id}-c`} className="text-sm font-medium">Colour</span>
        <div role="radiogroup" aria-labelledby={`${id}-c`} className="flex flex-wrap gap-1.5">
          {Object.entries(DIVISION_COLORS).map(([key, { cls, label }]) => (
            <label key={key} className={OPTION}>
              <input type="radio" name={`${id}-color`} value={key} className="sr-only" checked={color === key} onChange={() => onChange({ color: key })} />
              <span aria-hidden className={cn("size-4 rounded-full border", cls)} />{label}
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}
