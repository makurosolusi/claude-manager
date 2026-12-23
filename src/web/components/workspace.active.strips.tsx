import { CircleAlert, Pause, Play } from "lucide-react";
import type { HealthItem } from "../../server/managers.types.ts";
import type { useSessionActions } from "@/components/manager.session.actions.tsx";
import { HealthStrip } from "@/components/manager.session.health.tsx";
import { CrashedStrip, Strip, UsageStrip } from "@/components/workspace.states.tsx";
import { Button } from "@/components/ui/button.tsx";

interface Props {
  health: HealthItem[];
  /** The chat failed to start: its own card shows above, so the health item and the crash strip stay out. */
  startupFailed: boolean;
  crashed: boolean;
  stopped: boolean;
  readOnly: boolean;
  act: ReturnType<typeof useSessionActions>;
  paused: string | null;
  /** The pause is one a Resume button can end (not a terminal holding the chat, nor a send already waking it). */
  canResume?: boolean;
  modeNote: string | null;
  /** It went on by itself after a spending pause. */
  wentOn: string | null;
  usage: string | null;
  modeError: string | null;
  onDismissModeError: () => void;
}

/** The state strips above an active chat's composer: health, crashed or stopped, paused, mode, usage and the last action error. */
export function ActiveStrips({ health, startupFailed, crashed, stopped, readOnly, act, paused, canResume, modeNote, wentOn, usage, modeError, onDismissModeError }: Props) {
  return (
    <>
      <HealthStrip health={startupFailed ? health.filter((h) => h.code !== "startup-failed") : health} readOnly={readOnly} busy={act.busy === "recover" || act.busy === "checkpoint"} handlers={act.actions} />
      {crashed && !startupFailed && <CrashedStrip onResume={() => act.actions.recover("resume")} busy={act.busy === "recover"} readOnly={readOnly} />}
      {stopped && !crashed && !readOnly && <Strip tone="info" icon={CircleAlert} action={<Button size="sm" variant="outline" disabled={act.busy === "recover"} onClick={() => act.actions.recover("resume")}>Resume chat</Button>}>This chat is stopped.</Strip>}
      {paused && <Strip tone="info" icon={Pause} action={canResume && !readOnly ? <Button size="sm" variant="outline" disabled={act.busy === "recover"} onClick={() => act.actions.recover("resume")}>Resume</Button> : undefined}>{paused}</Strip>}
      {modeNote && <Strip tone="info" icon={CircleAlert}>{modeNote}</Strip>}
      {wentOn && <Strip tone="info" icon={Play}>{wentOn}</Strip>}
      {usage && <UsageStrip text={usage} />}
      {(act.error || modeError) && <Strip tone="danger" icon={CircleAlert} role="alert" action={<Button size="sm" variant="outline" onClick={() => { act.clearError(); onDismissModeError(); }}>Dismiss</Button>}>{act.error ?? modeError}</Strip>}
    </>
  );
}
