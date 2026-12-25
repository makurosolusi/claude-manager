import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createHandoff, gateFor, stateOf, type Gate, type HandoffState, type HandoffTarget, type Phase } from "./handoff.ts";
import { getManager, ManagersApiError, whyOf } from "./managers.client.ts";
import { setMode } from "./managers.term.ts";
import { startVisiblePoll } from "./poll.visible.ts";

/** How often a chat with a waiting switch is read again. */
export const SWITCH_POLL_MS = 2000;

// Switches that wait for a turn to end, kept outside React: they outlive the view that asked. A chat that is not on screen gets
// no status frames, so each one reads its chat itself.
interface Held { to: HandoffTarget; phase: Phase; stop: () => void }
const held = new Map<string, Held>();
const views = new Set<() => void>();
const changed = () => views.forEach((fn) => fn());
const watch = (fn: () => void) => { views.add(fn); return () => void views.delete(fn); };

/** Stops a waiting switch of chat `id`, or clears its error. */
export function cancelSwitch(id: string): void {
  held.get(id)?.stop();
  if (held.delete(id)) changed();
}

/** Where the kept switch of chat `id` stands; undefined when there is none. */
export function useHeldSwitch(id: string | undefined, to?: HandoffTarget): Phase | undefined {
  const get = () => {
    const h = id === undefined ? undefined : held.get(id);
    return h && (to === undefined || h.to === to) ? h.phase : undefined;
  };
  return useSyncExternalStore(watch, get, get);
}

function holdSwitch(id: string, to: HandoffTarget): void {
  cancelSwitch(id);
  let stopPoll = () => {};
  const mine: Held = { to, phase: { name: "waiting" }, stop: () => stopPoll() };
  const h = createHandoff(to, () => setMode(id, to), (phase) => {
    if (held.get(id) !== mine) return;
    if (phase.name === "idle") return cancelSwitch(id);
    if (phase.name !== "waiting") stopPoll();
    mine.phase = phase;
    changed();
  }, whyOf);
  held.set(id, mine);
  h.request({ working: true, approvals: false });
  stopPoll = startVisiblePoll(async () => {
    try {
      const { manager } = await getManager(id);
      if (held.get(id) !== mine) return;
      if (manager.mode === to) return cancelSwitch(id);
      h.feed(stateOf(manager));
    } catch (e) {
      if (e instanceof ManagersApiError && e.status === 404) return cancelSwitch(id);
      console.warn(`switch of chat ${id} to ${to}: reading the chat failed: ${(e as Error).message}`);
    }
  }, SWITCH_POLL_MS);
  changed();
}

/**
 * A handoff to `to` driven by the live `state` the host's events keep fresh; `run` is the switch itself (its error text becomes the
 * error phase). With `keep` (the chat's id) a switch that has to wait goes on after this view is gone.
 */
export function useHandoff(to: HandoffTarget, state: HandoffState, run: () => Promise<unknown> | void, keep?: string) {
  const [phase, setPhase] = useState<Phase>({ name: "idle" });
  const latest = useRef(run);
  latest.current = run;
  // The target flips once the switch lands: a new handoff then starts from idle.
  const handoff = useRef<{ to: HandoffTarget; h: ReturnType<typeof createHandoff> } | null>(null);
  if (handoff.current?.to !== to) handoff.current = { to, h: createHandoff(to, () => latest.current(), setPhase, whyOf) };
  const h = handoff.current.h;
  useEffect(() => h.feed(state), [h, state.working, state.approvals, state.untrusted]);
  const kept = useHeldSwitch(keep, to);
  const gate: Gate = gateFor(state, to);
  const request = () => {
    if (keep === undefined) return h.request(state);
    if (gate.kind === "wait") return holdSwitch(keep, to);
    cancelSwitch(keep);
    h.request(state);
  };
  return { phase: kept ?? phase, gate, request, cancel: () => (kept && keep !== undefined ? cancelSwitch(keep) : h.cancel()) };
}
