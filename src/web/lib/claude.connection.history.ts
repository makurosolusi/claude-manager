import type { ConnRef, ConnSwitchEvent } from "../../claude/connections.types.ts";
import { HISTORY_SAY } from "./claude.extras.words.ts";

// Plain words for one line of the Connections card's Failover history (masked fingerprints only, never a token).

const side = (s: ConnRef | null): string => (s ? `${s.name}${s.fp ? ` ${s.fp}` : ""}` : HISTORY_SAY().none);

/** "Switched: A …abcd·1a2b3c4d → B …wxyz·5e6f7a8b" for one history line. */
export const switchText = (ev: ConnSwitchEvent): string => `${ev.cause === "refused" ? HISTORY_SAY().refused : HISTORY_SAY().kind[ev.kind]}: ${side(ev.from)} → ${side(ev.to)}`;

/** "2 managers, 3 workers moved", or "" when none moved. */
export function movedText(ev: ConnSwitchEvent): string {
  const w = Array.isArray(ev.workers) ? ev.workers.length : ev.workers;
  return ev.managers.length || w ? HISTORY_SAY().moved(ev.managers.length, w) : "";
}
