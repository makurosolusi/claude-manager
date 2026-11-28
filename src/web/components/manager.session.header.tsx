import { useState, type ReactNode } from "react";
import { ChevronLeft, Ellipsis, Pin, PinOff, Radio, Square } from "lucide-react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { contextLevel } from "@/lib/context.level.ts";
import { fmtProject, fmtUsd } from "@/lib/format.ts";
import { LEVEL_TONE } from "@/lib/status.level.ts";
import { TONE_KEY } from "@/lib/managers.list.ts";
import { managerBadge } from "@/lib/managers.model.ts";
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
  costUsd: number;
  /** A turn is running: Interrupt shows. */
  running: boolean;
  /** Dashboard is read-only: no buttons. */
  readOnly: boolean;
  busy: string | null;
  onInterrupt: () => void;
  onStop: () => void;
  onPin: (on: boolean) => void;
  onCheckpoint: () => void;
  /** Restarts the manager in the other mode (after the confirm dialog). */
  onMode: (mode: Mode) => void;
  /** Context window used (percent) from the last turn end; the meter is hidden until the host reports one. */
  contextPct?: number | null;
  /** Shown in every mode, before the owner buttons (the phone Workers button). */
  extra?: ReactNode;
}

/** "62% context": a tone dot plus the number, so the level is never colour alone. */
export function ContextPct({ pct }: { pct: number }) {
  const rounded = Math.round(pct);
  return (
    <span role="meter" aria-label="Context used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(rounded, 100)} className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
      <span aria-hidden className={cn("size-2 rounded-full", TONE_CLASSES[LEVEL_TONE[contextLevel(rounded)]].dot)} />
      {rounded}% context
    </span>
  );
}

/** Back link, project, pin toggle, status, cost, Interrupt while working, and the Stop / Checkpoint / Switch menu. */
export function SessionHeader({ manager: m, costUsd, contextPct, running, readOnly, busy, onInterrupt, onStop, onPin, onCheckpoint, onMode, extra }: Props) {
  const [confirmMode, setConfirmMode] = useState(false);
  const badge = managerBadge(m);
  const project = fmtProject(m.cwd);
  return (
    <header className="flex min-w-0 items-center gap-2 border-b bg-background/95 px-3 py-2 backdrop-blur sm:px-4">
      <a
        href="#/managers"
        aria-label="Back to managers"
        className="inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11"
      >
        <ChevronLeft aria-hidden className="size-4" />
      </a>
      <div className="flex min-w-0 flex-1 flex-col">
        <h1 className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
          <span className="truncate" title={m.cwd}>{project}</span>
          {m.pinned && <Pin aria-label="Pinned" className="size-3.5 shrink-0 text-muted-foreground" />}
        </h1>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <ToneBadge tone={TONE_KEY[badge.tone]} icon={Radio}>{badge.label}</ToneBadge>
          <span className="shrink-0 tabular-nums">{fmtUsd(costUsd)}</span>
          {contextPct !== null && contextPct !== undefined && <ContextPct pct={contextPct} />}
          <span className="truncate max-sm:hidden">{m.agent}</span>
        </div>
      </div>
      {extra}
      {!readOnly && (
        <div className="flex shrink-0 items-center gap-1">
          {running && (
            <Button size="sm" variant="outline" disabled={busy === "interrupt"} onClick={onInterrupt} className="max-sm:min-h-11">
              <Square aria-hidden /> Interrupt
            </Button>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={m.pinned ? "Unpin manager" : "Pin manager"}
            aria-pressed={m.pinned}
            disabled={busy === "pin"}
            onClick={() => onPin(!m.pinned)}
            className="max-sm:size-11"
          >
            {m.pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
          </Button>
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
        </div>
      )}
    </header>
  );
}
