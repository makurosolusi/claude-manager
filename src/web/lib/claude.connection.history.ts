import type { ConnRef, ConnSwitchEvent, ConnSwitchKind } from "../../claude/connections.types.ts";

// Plain words for one line of the Connections card's Failover history (masked fingerprints only, never a token).

const KIND_TEXT: Record<ConnSwitchKind, string> = {
  switch: "Switched", dead: "Token rejected", "all-exhausted": "All exhausted", "back-to-primary": "Back to primary", "owner-pick": "You picked",
};
const side = (s: ConnRef | null): string => (s ? `${s.name}${s.fp ? ` ${s.fp}` : ""}` : "none");

/** "Switched: A …abcd·1a2b3c4d → B …wxyz·5e6f7a8b" for one history line. */
export const switchText = (ev: ConnSwitchEvent): string => `${ev.cause === "refused" ? "Request refused" : KIND_TEXT[ev.kind]}: ${side(ev.from)} → ${side(ev.to)}`;

/** "2 managers, 3 workers moved", or "" when none moved. */
export function movedText(ev: ConnSwitchEvent): string {
  const w = Array.isArray(ev.workers) ? ev.workers.length : ev.workers;
  const parts = [ev.managers.length ? `${ev.managers.length} ${ev.managers.length === 1 ? "manager" : "managers"}` : "", w ? `${w} ${w === 1 ? "worker" : "workers"}` : ""].filter(Boolean);
  return parts.length ? `${parts.join(", ")} moved` : "";
}
