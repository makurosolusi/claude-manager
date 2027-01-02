import { LoaderCircle } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { SELECTED } from "@/lib/selected.style.ts";

/** Native radio: tinted to the theme, with a visible keyboard focus ring of its own. */
const RING = "accent-[var(--foreground)] outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring";
const FOCUS = "has-focus-visible:outline-2 has-focus-visible:outline-solid has-focus-visible:outline-ring";

interface Props { name: string; checked: boolean; onChange: () => void; title: string; text: string; badge?: string; disabled?: boolean; waiting?: string | false }

/** One radio card (title, optional badge, one line of help). `waiting`: what it still needs before it counts; give it `false` until then, so a screen reader hears it come. */
export function Choice({ name, checked, onChange, title, text, badge, disabled, waiting }: Props) {
  return (
    <label className={cn("flex min-h-11 items-start gap-2.5 rounded-md border p-3 text-sm", FOCUS, !disabled && "cursor-pointer", checked ? SELECTED : !disabled && "hover:bg-surface-hover")}>
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChange} className={cn("mt-1", RING)} />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="font-medium">{title}{badge && <span className="ml-2 text-xs font-normal text-muted-foreground">{badge}</span>}</span>
        <span className="text-xs text-muted-foreground">{text}</span>
        {waiting !== undefined && (
          <span role="status" className={waiting ? "mt-1.5 flex items-start gap-1.5" : "sr-only"}>
            {waiting && <><LoaderCircle aria-hidden className="mt-0.5 size-4 flex-none animate-spin motion-reduce:animate-none" /><span className="min-w-0">{waiting}</span></>}
          </span>
        )}
      </span>
    </label>
  );
}
