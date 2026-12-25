// The one on/off switch of the app (WAI-ARIA switch, as Radix/shadcn Switch). A native button, so Space and Enter work by themselves.
import { useId } from "react";
import { Loader2 } from "lucide-react";
import { TAP } from "@/components/card.actions.tsx";
import { cn } from "@/lib/cn.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import { words } from "../../../lang/lang.ts";

const SAY = words({ on: "On", off: "Off", saving: "Saving…" }, { on: "Nyala", off: "Mati", saving: "Menyimpan…" });

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** The accessible name; also written next to the switch with `showLabel`. */
  label: string;
  /** Write the label beside the switch; a click on it toggles too. */
  showLabel?: boolean;
  /** Write "On" or "Off" beside the switch. */
  showState?: boolean;
  disabled?: boolean;
  /** Why it is disabled; written under the switch while `disabled`. */
  reason?: string;
  /** A change is being saved: a spinner, further presses are ignored, focus stays. */
  busy?: boolean;
  id?: string;
  className?: string;
}

/** What a press does: nothing while disabled or busy, else the other state. */
export function pressSwitch({ checked, disabled, busy, onCheckedChange }: Pick<SwitchProps, "checked" | "disabled" | "busy" | "onCheckedChange">): void {
  if (!disabled && !busy) onCheckedChange(!checked);
}

export function Switch(props: SwitchProps) {
  const { checked, label, showLabel, showState, disabled, reason, busy, id, className } = props;
  const auto = useId();
  const own = id ?? auto;
  const why = disabled && reason ? `${own}-why` : undefined;
  const t = SAY();
  return (
    <span className={cn("inline-flex min-w-0 flex-col gap-0.5", className)}>
      <span className="inline-flex items-center gap-2 text-sm max-sm:min-h-11">
        <button id={own} type="button" role="switch" aria-checked={checked} aria-label={label} aria-describedby={why} aria-busy={busy || undefined} aria-disabled={busy || undefined}
          disabled={disabled} onClick={() => pressSwitch(props)}
          className={cn(TAP, "group inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border outline-hidden transition-colors motion-reduce:transition-none",
            "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50", checked ? SELECTED : "bg-muted")}>
          <span aria-hidden className={cn("flex size-3.5 translate-x-0.5 items-center justify-center rounded-full shadow-xs transition-transform motion-reduce:transition-none", checked ? "translate-x-[1.125rem] bg-tone-info-fg" : "bg-background")}>
            {busy && <Loader2 className={cn("size-2.5 motion-safe:animate-spin", checked ? "text-background" : "text-muted-foreground")} />}
          </span>
        </button>
        {showLabel && <label htmlFor={own} className="min-w-0 cursor-pointer font-medium">{label}</label>}
        {showState && <span aria-hidden className="text-muted-foreground">{checked ? t.on : t.off}</span>}
        {busy && <span role="status" className="sr-only">{t.saving}</span>}
      </span>
      {why && <span id={why} className="text-xs text-muted-foreground">{reason}</span>}
    </span>
  );
}
