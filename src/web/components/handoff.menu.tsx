import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { HANDOFF_LABEL, HANDOFF_SWITCHING, HANDOFF_WAITING, HANDOFF_WAIT_BODY, HANDOFF_WAIT_CONFIRM, HANDOFF_WAIT_TITLE, resumeCommand, stateOf } from "@/lib/handoff.ts";
import { useHandoff } from "@/lib/handoff.use.ts";
import { cn } from "@/lib/cn.ts";
import { otherMode } from "@/lib/managers.term.ts";

type Subject = Pick<ManagerRecord, "id" | "mode" | "status" | "waitingOn" | "sessionId"> & { workers?: number };
const COPIED_MS = 2000;

/** The command that reopens the session in a terminal, with a Copy button; shown once the switch to terminal has landed. */
export function ResumeCommandDialog({ sessionId, open, onClose }: { sessionId: string; open: boolean; onClose: () => void }) {
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  const command = resumeCommand(sessionId);
  useEffect(() => { if (!open) setCopied("no"); }, [open]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied("yes");
      setTimeout(() => setCopied("no"), COPIED_MS);
    } catch (e) {
      console.warn(`copy resume command for session ${sessionId} failed`, e);
      setCopied("failed");
    }
  };
  return (
    <ConfirmDialog
      open={open}
      title="Now in your terminal"
      body={<><p>Run this in the project folder to carry on there:</p><pre className="mt-2 overflow-x-auto rounded-md border bg-muted px-3 py-2 font-mono text-xs text-foreground select-all">{command}</pre>{copied === "failed" && <p role="alert" className="mt-2 text-tone-danger-fg">Could not copy; select the command and copy it.</p>}</>}
      confirmLabel={copied === "yes" ? "Copied" : "Copy command"}
      cancelLabel="Close"
      onConfirm={() => void copy()}
      onCancel={onClose}
    />
  );
}

/**
 * The hand-off entry for a manager's ⋯ menu: Continue in web (terminal mode) or Return to terminal (chat mode). `entry` is the
 * menu item, disabled with the reason when the host cannot switch safely; `dialogs` go outside the popover (a modal inside a
 * hidden popover never shows). `onSwitch` is the host's mode switch; `busy` is true while it runs.
 */
export function useHandoffMenu(m: Subject, busy: boolean, onSwitch: (mode: ManagerRecord["mode"]) => void) {
  const to = otherMode(m.mode);
  const { phase, gate, request, cancel } = useHandoff(to, stateOf(m), () => onSwitch(to));
  const [asking, setAsking] = useState(false);
  const [after, setAfter] = useState<"idle" | "await" | "show">("idle");
  const sawBusy = useRef(false);
  // Return to terminal: show the command once the manager runs in a terminal; drop it if the switch ended without one.
  useEffect(() => {
    if (after !== "await") return;
    if (m.mode === "terminal") setAfter("show");
    else if (busy) sawBusy.current = true;
    else if (sawBusy.current) { sawBusy.current = false; setAfter("idle"); }
  }, [after, m.mode, busy]);

  const switching = busy || phase.name === "switching";
  const waiting = phase.name === "waiting";
  const blocked = gate.kind === "blocked" ? gate.reason : null;
  const label = switching ? HANDOFF_SWITCHING : waiting ? HANDOFF_WAITING : HANDOFF_LABEL[to];
  const click = () => {
    if (waiting) return cancel();
    if (gate.kind === "wait") return setAsking(true);
    if (to === "terminal") setAfter("await");
    request();
  };
  const entry = (itemClass: string, close: (e: { currentTarget: Element }, action: () => void) => void): ReactNode => (
    <span className="flex flex-col" title={blocked ?? undefined}>
      <button type="button" role="menuitem" className={cn(itemClass, "flex-col items-start gap-0.5 border-t")} disabled={switching || blocked !== null} aria-describedby={blocked ? `handoff-${m.id}` : undefined} onClick={(e) => close(e, click)}>
        {label}
        {waiting && <span className="text-xs text-muted-foreground">Click to cancel.</span>}
        {blocked && <span id={`handoff-${m.id}`} className="text-xs text-muted-foreground">{blocked}</span>}
      </button>
    </span>
  );
  const dialogs = (
    <>
      <ConfirmDialog open={asking} title={HANDOFF_WAIT_TITLE} body={HANDOFF_WAIT_BODY} confirmLabel={HANDOFF_WAIT_CONFIRM} onConfirm={() => { setAsking(false); request(); }} onCancel={() => setAsking(false)} />
      <ResumeCommandDialog sessionId={m.sessionId ?? m.id} open={after === "show"} onClose={() => setAfter("idle")} />
    </>
  );
  return { entry, dialogs };
}
