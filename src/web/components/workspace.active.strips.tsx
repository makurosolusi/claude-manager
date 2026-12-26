import { useState } from "react";
import { CircleAlert, Pause, Play, Send, TriangleAlert } from "lucide-react";
import type { HealthItem } from "../../server/managers.types.ts";
import type { useSessionActions } from "@/components/manager.session.actions.tsx";
import { HealthStrip } from "@/components/manager.session.health.tsx";
import { ShowMore } from "@/components/show.more.tsx";
import { Strip, UsageStrip } from "@/components/workspace.states.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useClosedHealth } from "@/lib/health.closed.ts";
import type { Stand, StandAct } from "@/lib/stand.still.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ dismiss: "Dismiss" }, { dismiss: "Tutup" });
const ICON = { warning: TriangleAlert, danger: CircleAlert, info: Pause } as const;

interface Props {
  /** The chat's id: what he closes is kept per chat. */
  chat: string;
  /** The one thing that says the chat stands still; `rest` are the warnings about something else. */
  stand: Stand | null;
  rest: HealthItem[];
  readOnly: boolean;
  act: ReturnType<typeof useSessionActions>;
  onStand: (act: StandAct) => void;
  /** Send was pressed on a stopped chat, which is still coming up. */
  comingUp: boolean;
  /** Why the message box cannot send now: its Send here is off and says so. */
  why: string | null;
  modeNote: string | null;
  /** It went on by itself after a spending pause. */
  wentOn: string | null;
  usage: string | null;
  modeError: string | null;
  onDismissModeError: () => void;
}

/** The state strips above an active chat's composer: what keeps it standing still, health, mode, usage and the last action error. */
export function ActiveStrips({ chat, stand, rest, readOnly, act, onStand, comingUp, why, modeNote, wentOn, usage, modeError, onDismissModeError }: Props) {
  const [all, setAll] = useState(false);
  // `rest` holds every warning that can be closed: what standStill takes out of it never can.
  const closed = useClosedHealth(chat, stand?.kind === "warning" ? [stand.item, ...rest] : rest);
  const open = rest.filter(closed.shows);
  // Beside the strip stands one other warning at most; the others wait behind "Show more".
  const beside = stand && !all ? open.slice(0, 1) : open;
  const line = stand?.kind === "line" ? stand : null;
  const held = line?.button?.act.do === "send" ? why : null;
  return (
    <>
      <HealthStrip inStack health={stand?.kind === "warning" ? [stand.item, ...beside] : beside} readOnly={readOnly} busy={act.busy === "recover" || act.busy === "checkpoint"} handlers={act.actions} onClose={closed.close} />
      <ShowMore left={open.length - beside.length} onMore={() => setAll(true)} />
      {line && (
        <Strip tone={line.tone} icon={line.button?.act.do === "send" ? Send : ICON[line.tone]} role={line.tone === "danger" ? "alert" : "status"}
          action={line.button && !readOnly ? <Button size="sm" variant="outline" data-stand-still="" disabled={act.busy === "recover" || comingUp || held !== null} onClick={() => onStand(line.button!.act)} className="max-sm:min-h-11">{line.button.label}</Button> : undefined}>
          {held ? `${line.text} ${held}` : line.text}
        </Strip>
      )}
      {modeNote && <Strip tone="info" icon={CircleAlert}>{modeNote}</Strip>}
      {wentOn && <Strip tone="info" icon={Play}>{wentOn}</Strip>}
      {usage && <UsageStrip text={usage} />}
      {(act.error || modeError) && <Strip tone="danger" icon={CircleAlert} role="alert" action={<Button size="sm" variant="outline" onClick={() => { act.clearError(); onDismissModeError(); }}>{SAY().dismiss}</Button>}>{act.error ?? modeError}</Strip>}
    </>
  );
}
