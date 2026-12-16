import { useState } from "react";
import { CircleAlert, SquareTerminal } from "lucide-react";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Strip } from "@/components/workspace.states.tsx";
import { Button } from "@/components/ui/button.tsx";
import { HANDOFF_LABEL, HANDOFF_SWITCHING, HANDOFF_WAITING, HANDOFF_WAIT_BODY, HANDOFF_WAIT_CONFIRM, HANDOFF_WAIT_TITLE, type HandoffState } from "@/lib/handoff.ts";
import { useHandoff } from "@/lib/handoff.use.ts";
import { continueAs } from "@/lib/health.action.ts";

/** What the poll knows of a session in a terminal: a turn or worker running, or a permission/question open. */
export const terminalHandoffState = (s: Pick<OutsideSession, "status" | "workers"> | undefined): HandoffState =>
  ({ working: s?.status === "busy" || (s?.workers ?? 0) > 0, approvals: s?.status === "waiting" });

/** Continues the terminal session in a web chat and opens it; the host refuses when another process still holds the session. */
const continueInWeb = async (sessionId: string) => { location.hash = `#/managers/${encodeURIComponent(await continueAs(sessionId, "resume"))}`; };

/**
 * The terminal-session card: what the owner can do here, and Continue in web. Mid-turn it asks once, then waits for the turn
 * to end (the poll's next state) before switching; never forces. A failure shows the host's reason.
 */
export function TerminalCard({ sessionId, session, note }: { sessionId: string; session: Pick<OutsideSession, "status" | "workers"> | undefined; note: string }) {
  const [asking, setAsking] = useState(false);
  const { phase, gate, request, cancel } = useHandoff("chat", terminalHandoffState(session), () => continueInWeb(sessionId));
  const switching = phase.name === "switching";
  const waiting = phase.name === "waiting";
  const blocked = gate.kind === "blocked" ? gate.reason : null;
  const click = () => {
    if (waiting) return cancel();
    if (gate.kind === "wait") return setAsking(true);
    request();
  };
  const action = (
    <span title={blocked ?? undefined}>
      <Button size="sm" variant="outline" disabled={switching || blocked !== null} onClick={click} className="max-sm:min-h-11">
        {switching ? HANDOFF_SWITCHING : waiting ? "Cancel waiting" : HANDOFF_LABEL.chat}
      </Button>
    </span>
  );
  return (
    <>
      <Strip tone="info" icon={SquareTerminal} action={action}>{note}</Strip>
      {blocked && <p className="px-1 text-xs text-muted-foreground">{blocked}</p>}
      {waiting && <p role="status" className="px-1 text-xs text-muted-foreground">{HANDOFF_WAITING}</p>}
      {phase.name === "error" && <Strip tone="danger" icon={CircleAlert} role="alert" action={<Button size="sm" variant="outline" onClick={cancel}>Dismiss</Button>}>Could not continue in the web: {phase.message}</Strip>}
      <ConfirmDialog open={asking} title={HANDOFF_WAIT_TITLE} body={HANDOFF_WAIT_BODY} confirmLabel={HANDOFF_WAIT_CONFIRM} onConfirm={() => { setAsking(false); request(); }} onCancel={() => setAsking(false)} />
    </>
  );
}
