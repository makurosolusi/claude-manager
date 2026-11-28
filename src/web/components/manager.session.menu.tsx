import { useState } from "react";
import { Ellipsis } from "lucide-react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { MODE_SWITCH_BODY, otherMode, switchLabel, type Mode } from "@/lib/managers.term.ts";

const MENU_ITEM =
  "flex min-h-11 w-full flex-col items-start gap-0.5 px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-60 sm:min-h-9";

/** Runs a menu action and closes the "More actions" popover (it is a native `popover`, so light-dismiss alone leaves it open after an item click). */
export function closeMenu(e: { currentTarget: Element }, action: () => void): void {
  (e.currentTarget.closest("[popover]") as HTMLElement | null)?.hidePopover?.();
  action();
}

interface Props {
  manager: ManagerRecord;
  busy: string | null;
  onStop: () => void;
  onCheckpoint: () => void;
  /** Restarts the manager in the other mode (after the confirm dialog). */
  onMode: (mode: Mode) => void;
}

/** The "More actions" menu (Stop, Checkpoint now, Switch mode) and the mode-switch confirm dialog. */
export function SessionMenu({ manager: m, busy, onStop, onCheckpoint, onMode }: Props) {
  const [confirmMode, setConfirmMode] = useState(false);
  return (
    <>
      <Popover
        label="Manager actions"
        align="end"
        trigger={(t) => (
          <Button size="icon-sm" variant="ghost" aria-label="More actions" className="max-sm:size-11" {...t}>
            <Ellipsis aria-hidden />
          </Button>
        )}
      >
        <div className="flex w-60 flex-col py-1">
          <button type="button" className={MENU_ITEM} disabled={busy === "stop" || m.status === "suspended" || m.status === "exited"} onClick={(e) => closeMenu(e, onStop)}>
            Stop
          </button>
          <button type="button" className={MENU_ITEM} disabled={busy === "checkpoint"} onClick={(e) => closeMenu(e, onCheckpoint)}>
            Checkpoint now
          </button>
          <button type="button" className={MENU_ITEM} disabled={busy === "mode"} onClick={(e) => closeMenu(e, () => setConfirmMode(true))}>
            {switchLabel(m.mode)}
          </button>
        </div>
      </Popover>
      {/* Outside the popover: a modal inside a hidden popover would never show. */}
      <ConfirmDialog
        open={confirmMode}
        title={`${switchLabel(m.mode)}?`}
        body={MODE_SWITCH_BODY}
        confirmLabel={switchLabel(m.mode)}
        busy={busy === "mode"}
        onConfirm={() => { setConfirmMode(false); onMode(otherMode(m.mode)); }}
        onCancel={() => setConfirmMode(false)}
      />
    </>
  );
}
