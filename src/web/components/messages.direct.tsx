import type { Ref } from "react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { DIRECT_HINT } from "@/lib/inbox.thread.view.ts";

export interface DirectSwitchProps {
  label: string;
  checked: boolean;
  /** A change is running: clicks do nothing, but the switch keeps focus. */
  busy?: boolean;
  /** Why it cannot be changed here (a paired phone, a read-only dashboard). */
  hint?: string;
  ref?: Ref<HTMLButtonElement>;
  onChange: (on: boolean) => void;
}

/** "Goes straight to the manager", on or off; the tooltip says what each means. */
export function DirectSwitch({ label, checked, busy, hint, ref, onChange }: DirectSwitchProps) {
  return (
    <Tooltip side="bottom" content={hint ? `${DIRECT_HINT} ${hint}` : DIRECT_HINT} className="max-w-full">
      <button type="button" role="switch" ref={ref} aria-checked={checked} aria-disabled={busy || undefined} disabled={hint !== undefined}
        onClick={() => { if (!busy) onChange(!checked); }}
        className="focus-ring flex min-h-11 min-w-0 items-center gap-2 rounded-md text-left text-xs disabled:opacity-60 sm:min-h-8">
        <span aria-hidden className={cn("flex h-4 w-7 shrink-0 items-center rounded-full border p-px", checked ? "justify-end bg-primary" : "justify-start bg-muted")}>
          <span className={cn("size-3 rounded-full", checked ? "bg-primary-foreground" : "bg-muted-foreground")} />
        </span>
        <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
        <span aria-hidden className="shrink-0 font-semibold">{checked ? "On" : "Off"}</span>
      </button>
    </Tooltip>
  );
}
