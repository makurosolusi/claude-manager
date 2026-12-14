import { useState } from "react";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import { failureOf, type Failure } from "@/components/managers.failure.tsx";
import { continueSession, stop } from "@/lib/managers.client.ts";
import { continueOf } from "@/lib/managers.list.ts";

export type ContinueOutcome = { ok: true; id: string } | { ok: false; fail: Failure };
type Target = Pick<OutsideSession, "sessionId" | "cwd" | "continueOptions"> & Partial<Pick<OutsideSession, "mainAgent" | "recorded">> & { agent?: string; workspace?: boolean };

/** Agent name of a plain Claude chat (the host's `claude`: no `--agent`). */
const PLAIN = "claude";

/**
 * The agent a continued session runs as: the caller's, else the session's known agent, so nothing changes kind silently. A session the
 * db has with no agent was plain Claude and stays plain; one not indexed yet (agent unknown) is left to the host's default.
 */
export const continueAgent = (o: Pick<Target, "agent" | "mainAgent" | "recorded">): string | undefined =>
  o.agent ?? o.mainAgent ?? (o.recorded ? PLAIN : undefined);
export interface ContinueOpts { forceFork?: boolean; suspend?: string | null }
interface Deps { continueSession: typeof continueSession; stop: typeof stop }

/**
 * Continues an outside session: a resume when its options allow it, otherwise (or when `forceFork`) a fork. `suspend` stops that
 * idle manager first (the cap flow). Never throws: a failure comes back as an inline `Failure`.
 */
export async function runContinue(o: Target, opts: ContinueOpts = {}, deps: Deps = { continueSession, stop }): Promise<ContinueOutcome> {
  const how = opts.forceFork ? "fork" : continueOf(o).how;
  try {
    if (opts.suspend) await deps.stop(opts.suspend);
    const m = await deps.continueSession(o.sessionId, how, o.cwd ?? undefined, continueAgent(o), o.workspace);
    return { ok: true, id: m.id };
  } catch (err) {
    return { ok: false, fail: failureOf(err) };
  }
}

/** Where a continued session's new manager lives. */
export const managerHash = (id: string) => `#/managers/${encodeURIComponent(id)}`;

/** Busy/failure state around `runContinue`; on success the dashboard opens the new manager. */
export function useContinue() {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [fail, setFail] = useState<(Failure & { sessionId: string }) | null>(null);
  const run = async (o: Target, opts: ContinueOpts = {}) => {
    setBusyId(o.sessionId);
    setFail(null);
    const r = await runContinue(o, opts);
    if (r.ok) location.hash = managerHash(r.id);
    else setFail({ ...r.fail, sessionId: o.sessionId });
    setBusyId(null);
  };
  return { busyId, fail, run };
}
