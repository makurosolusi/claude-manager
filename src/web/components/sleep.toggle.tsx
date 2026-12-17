import { MoonStar } from "lucide-react";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { ICON_BTN } from "@/components/workspace.header.tsx";
import { SleepPanel } from "@/components/sleep.panel.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { isAsleep } from "@/lib/policy.status.ts";
import { useSleep } from "@/lib/sleep.live.ts";

/** Why the sleep controls are off, or null: a read-only dashboard cannot write, and a managed-settings blocker stops sleep from working. */
export const sleepOffReason = (writable: boolean | null, blocker: string | null): string | null =>
  writable === false ? "This dashboard is read-only. Run: claude-manager sleep" : blocker;

/** The Moon button in the workspace header: `aria-pressed` while the owner is asleep; its popover turns sleep on, off or longer. Hidden until the first read of the state. */
export function SleepToggle() {
  const { state } = useSleep();
  const writable = useWriteMode();
  if (!state) return null;
  const asleep = isAsleep(state.sleep);
  const label = asleep ? "Sleep mode: on" : "Sleep mode";
  return (
    <Popover align="end" label="Sleep mode" trigger={(p) => (
      <Tooltip side="bottom" content={label}>
        <button type="button" aria-label={label} aria-pressed={asleep} data-sleep-toggle="" {...p} className={ICON_BTN}>
          <MoonStar aria-hidden className={asleep ? "size-4 text-brand" : "size-4"} />
        </button>
      </Tooltip>
    )}>
      <SleepPanel state={state} asleep={asleep} blockedBy={sleepOffReason(writable, state.blocker)} />
    </Popover>
  );
}
