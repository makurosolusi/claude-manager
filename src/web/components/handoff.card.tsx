import { useEffect, useState } from "react";
import { CircleAlert, SquareTerminal } from "lucide-react";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Strip } from "@/components/workspace.states.tsx";
import { Button } from "@/components/ui/button.tsx";
import { HANDOFF_LABEL, HANDOFF_SWITCHING, HANDOFF_WAITING, HANDOFF_WAIT_BODY, HANDOFF_WAIT_CONFIRM, HANDOFF_WAIT_TITLE, type HandoffState } from "@/lib/handoff.ts";
import { useHandoff } from "@/lib/handoff.use.ts";
import { continueAs, type ContinueMode } from "@/lib/health.action.ts";
import { ManagersApiError, whyOf } from "@/lib/managers.client.ts";

/** What the poll knows of a session in a terminal: a turn or worker running, or a permission/question open. */
export const terminalHandoffState = (s: Pick<OutsideSession, "status" | "workers"> | undefined): HandoffState =>
  ({ working: s?.status === "busy" || (s?.workers ?? 0) > 0, approvals: s?.status === "waiting" });

/** Continues the terminal session in a web chat (resume, or a copy with fork) and opens it; the host refuses a resume while another process holds the session. */
const continueInWeb = async (sessionId: string, mode: ContinueMode) => { location.hash = `#/managers/${encodeURIComponent(await continueAs(sessionId, mode))}`; };

const FORK_LABEL = "Copy to a new manager";
const HELD_HINT = "Another claude process still holds this session. Copy it into a new manager; the terminal one keeps running.";

/**
 * The terminal-session card: what the owner can do here, and Continue in web. Mid-turn it asks once, then waits for the turn
 * to end (the poll's next state) before switching; never forces. A failure shows the host's reason; when another process holds
 * the session (known from the poll, or the host's 409) the card offers Copy to a new manager instead of a resume.
 */
export function TerminalCard({ sessionId, session, note }: { sessionId: string; session: (Pick<OutsideSession, "status" | "workers"> & Partial<Pick<OutsideSession, "continueOptions">>) | undefined; note: string }) {
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState<string | null>(null); // the host's 409 reason
  const [forking, setForking] = useState(false);
  const [forkError, setForkError] = useState<string | null>(null);
  const resumable = session?.continueOptions?.includes("resume");
  const held = refused !== null || (session?.continueOptions !== undefined && !resumable);
  // The poll says resume is allowed again (e.g. the session went quiet): drop the earlier refusal.
  useEffect(() => { if (resumable) setRefused(null); }, [resumable]);
  const resume = async () => {
    try {
      await continueInWeb(sessionId, "resume");
    } catch (e) {
      if (e instanceof ManagersApiError && e.status === 409) setRefused(e.serverMessage);
      throw e;
    }
  };
  const fork = () => {
    if (forking) return;
    setForking(true);
    setForkError(null);
    continueInWeb(sessionId, "fork").catch((e: unknown) => setForkError(whyOf(e))).finally(() => setForking(false));
  };
  const { phase, gate, request, cancel } = useHandoff("chat", terminalHandoffState(session), resume);
  const switching = phase.name === "switching";
  const waiting = phase.name === "waiting";
  const blocked = gate.kind === "blocked" ? gate.reason : null;
  const click = () => {
    if (waiting) return cancel();
    if (gate.kind === "wait") return setAsking(true);
    request();
  };
  const action = held ? (
    <Button size="sm" variant="outline" disabled={forking} onClick={fork} className="max-sm:min-h-11">{FORK_LABEL}</Button>
  ) : (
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
      {held && phase.name !== "error" && <p className="px-1 text-xs text-muted-foreground">{refused ?? HELD_HINT}</p>}
      {phase.name === "error" && <Strip tone="danger" icon={CircleAlert} role="alert" action={<Button size="sm" variant="outline" onClick={cancel}>Dismiss</Button>}>Could not continue in the web: {phase.message}</Strip>}
      {forkError && <Strip tone="danger" icon={CircleAlert} role="alert" action={<Button size="sm" variant="outline" onClick={() => setForkError(null)}>Dismiss</Button>}>Could not copy to a new manager: {forkError}</Strip>}
      <ConfirmDialog open={asking} title={HANDOFF_WAIT_TITLE} body={HANDOFF_WAIT_BODY} confirmLabel={HANDOFF_WAIT_CONFIRM} onConfirm={() => { setAsking(false); request(); }} onCancel={() => setAsking(false)} />
    </>
  );
}
