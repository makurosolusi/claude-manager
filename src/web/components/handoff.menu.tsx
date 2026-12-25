import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { HANDOFF_LABEL, handoffWords, resumeCommand, stateOf } from "@/lib/handoff.ts";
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
  const t = handoffWords();
  return (
    <ConfirmDialog
      open={open}
      title={t.resumeTitle}
      body={<><p>{t.resumeBody}</p><pre className="mt-2 overflow-x-auto rounded-md border bg-muted px-3 py-2 font-mono text-xs text-foreground select-all">{command}</pre>{copied === "failed" && <p role="alert" className="mt-2 text-tone-danger-fg">{t.copyFailed}</p>}</>}
      confirmLabel={copied === "yes" ? t.copied : t.copy}
      cancelLabel={t.close}
      onConfirm={() => void copy()}
      onCancel={onClose}
    />
  );
}

/**
 * The hand-off entry for a manager's ⋯ menu: Continue in web (terminal mode) or Return to terminal (chat mode). `entry` is the
 * menu item, disabled with the reason when the host cannot switch safely; `dialogs` go outside the popover (a modal inside a
 * hidden popover never shows). `onSwitch` is the host's mode switch; `busy` is true while it runs. `keep` (the chat's id) lets a
 * switch that waits for the turn to end go on after this view is closed.
 */
export function useHandoffMenu(m: Subject, busy: boolean, onSwitch: (mode: ManagerRecord["mode"]) => void, keep?: string) {
  const to = otherMode(m.mode);
  const { phase, gate, request, cancel } = useHandoff(to, stateOf(m), () => onSwitch(to), keep);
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
  const t = handoffWords();
  const label = switching ? t.switching : waiting ? t.waiting : HANDOFF_LABEL[to];
  const click = () => {
    if (waiting) return cancel();
    if (gate.kind === "wait") return setAsking(true);
    if (to === "terminal") setAfter("await");
    request();
  };
  const entry = (itemClass: string, close: (e: { currentTarget: Element }, action: () => void) => void): ReactNode => (
    <span className="flex flex-col" title={blocked ?? undefined}>
      <button type="button" role="menuitem" className={cn(itemClass, "flex-col items-start gap-0.5 border-t")} disabled={switching || (!waiting && blocked !== null)} aria-describedby={blocked ? `handoff-${m.id}` : undefined} onClick={(e) => close(e, click)}>
        {label}
        {waiting && <span className="text-xs text-muted-foreground">{t.clickToCancel}</span>}
        {phase.name === "error" && <span role="alert" className="text-xs break-words text-tone-danger-fg">{phase.message}</span>}
        {blocked && <span id={`handoff-${m.id}`} className="text-xs text-muted-foreground">{blocked}</span>}
      </button>
    </span>
  );
  const dialogs = (
    <>
      <ConfirmDialog open={asking} title={t.waitTitle} body={t.waitBody} confirmLabel={t.waitConfirm} onConfirm={() => { setAsking(false); request(); }} onCancel={() => setAsking(false)} />
      <ResumeCommandDialog sessionId={m.sessionId ?? m.id} open={after === "show"} onClose={() => setAfter("idle")} />
    </>
  );
  return { entry, dialogs };
}
