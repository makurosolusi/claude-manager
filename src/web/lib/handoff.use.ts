import { useEffect, useRef, useState } from "react";
import { createHandoff, gateFor, type Gate, type HandoffState, type HandoffTarget, type Phase } from "./handoff.ts";
import { whyOf } from "./managers.client.ts";

/** A handoff to `to` driven by the live `state` the host's events keep fresh; `run` is the switch itself (its error text becomes the error phase). */
export function useHandoff(to: HandoffTarget, state: HandoffState, run: () => Promise<unknown> | void) {
  const [phase, setPhase] = useState<Phase>({ name: "idle" });
  const latest = useRef(run);
  latest.current = run;
  // The target flips once the switch lands: a new handoff then starts from idle.
  const handoff = useRef<{ to: HandoffTarget; h: ReturnType<typeof createHandoff> } | null>(null);
  if (handoff.current?.to !== to) handoff.current = { to, h: createHandoff(to, () => latest.current(), setPhase, whyOf) };
  const h = handoff.current.h;
  useEffect(() => h.feed(state), [h, state.working, state.approvals, state.untrusted]);
  const gate: Gate = gateFor(state, to);
  return { phase, gate, request: () => h.request(state), cancel: () => h.cancel() };
}
