import { sanitizeText } from "../brain/brain.text.ts";
import type { CarriedWorker } from "./workers.types.ts";

// The line a manager's first turn carries for each worker the host stopped (a host restart, a suspension, a crash), so
// the manager relaunches it or reports it instead of leaving it half done. A worker the owner stopped is not listed.

/** Workers named in the note; the rest are counted. */
export const OUTAGE_WORKERS_MAX = 8;
/** Longest description shown per worker. */
const DESC_MAX = 120;

/** What the worker was for: its description, else the start of its brief. */
function what(w: CarriedWorker): string {
  const text = w.view.description || w.brief.description || w.brief.prompt;
  const one = sanitizeText(text).replace(/\s+/g, " ").trim();
  return one.length > DESC_MAX ? `${one.slice(0, DESC_MAX)}...` : one;
}

/** Only work stopped this recently is worth a note. */
export const OUTAGE_NOTE_MAX_AGE_MS = 24 * 3600_000;

/** True for a host-stopped worker not named yet that ended less than 24 h before `now`. */
export function outageDue(w: CarriedWorker, now: number): boolean {
  const ended = w.view.endedAt ? Date.parse(w.view.endedAt) : NaN;
  return !w.noted && w.view.status === "stopped" && w.view.by === "host" && now - ended < OUTAGE_NOTE_MAX_AGE_MS;
}

/** The note for the due ones of `carried`; "" when there are none. Pure. */
export function outageWorkersNote(carried: readonly CarriedWorker[], now: number): string {
  const stopped = carried.filter((w) => outageDue(w, now));
  if (!stopped.length) return "";
  const lines = stopped.slice(-OUTAGE_WORKERS_MAX).map((w) => `- ${w.brief.type || w.view.type}: ${what(w)}: stopped by the outage: relaunch it or report it`);
  const more = stopped.length - lines.length;
  return ["[claude-manager] Workers the outage stopped before they finished:", ...lines, ...(more > 0 ? [`(${more} more)`] : [])].join("\n");
}
