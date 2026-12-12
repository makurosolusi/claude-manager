import type { RecoverHow } from "../../host/host.types.ts";
import { call, continueSession } from "@/lib/managers.client.ts";

export type ContinueMode = "resume" | "fork";

/** What the health strip's buttons call back into. */
export interface HealthHandlers {
  recover: (how: RecoverHow, note?: boolean) => void;
  continueFrom: (sessionId: string, mode: ContinueMode) => void;
  checkpoint: () => void;
  /** "Restart when idle" / "Restart with <next>" of the connection warnings. */
  restartConnection?: () => void;
}

export type RestartOutcome = "restarted" | "pending" | "none";
/** The host verb `connection.restart` behind the health actions: the session picks its connection again once quiet. */
export const restartConnection = (id: string) => call<{ outcome: RestartOutcome }>("POST", `/api/managers/${encodeURIComponent(id)}/connection-restart`);

/** What the owner is told after a connection restart. */
export const restartText = (o: RestartOutcome): string =>
  o === "restarted" ? "Restarted on the current connection." : o === "pending" ? "It is busy: it restarts on the current connection as soon as its turn ends." : "Nothing to restart: it already runs on the current connection.";

/** Runs a warning's primary action; false when the verb is not one the dashboard handles yet. */
export function runHealthAction(a: { verb: string; args: Record<string, unknown> }, h: HealthHandlers): boolean {
  if (a.verb === "recover") h.recover(a.args.how as RecoverHow, a.args.note === true ? true : undefined);
  else if (a.verb === "continue" && typeof a.args.sessionId === "string") h.continueFrom(a.args.sessionId, a.args.mode === "resume" ? "resume" : "fork");
  else if (a.verb === "checkpoint") h.checkpoint();
  else if (a.verb === "connection.restart" && h.restartConnection) h.restartConnection();
  else return false;
  return true;
}

/** Continues `sessionId` into a new manager and resolves with its id. */
export async function continueAs(sessionId: string, mode: ContinueMode, call: typeof continueSession = continueSession): Promise<string> {
  return (await call(sessionId, mode)).id;
}
