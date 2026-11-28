import type { RecoverHow } from "../../host/host.types.ts";
import { continueSession } from "@/lib/managers.client.ts";

export type ContinueMode = "resume" | "fork";

/** What the health strip's buttons call back into. */
export interface HealthHandlers {
  recover: (how: RecoverHow, note?: boolean) => void;
  continueFrom: (sessionId: string, mode: ContinueMode) => void;
  checkpoint: () => void;
}

/** Runs a warning's primary action; false when the verb is not one the dashboard handles yet. */
export function runHealthAction(a: { verb: string; args: Record<string, unknown> }, h: HealthHandlers): boolean {
  if (a.verb === "recover") h.recover(a.args.how as RecoverHow, a.args.note === true ? true : undefined);
  else if (a.verb === "continue" && typeof a.args.sessionId === "string") h.continueFrom(a.args.sessionId, a.args.mode === "resume" ? "resume" : "fork");
  else if (a.verb === "checkpoint") h.checkpoint();
  else return false;
  return true;
}

/** Continues `sessionId` into a new manager and resolves with its id. */
export async function continueAs(sessionId: string, mode: ContinueMode, call: typeof continueSession = continueSession): Promise<string> {
  return (await call(sessionId, mode)).id;
}
