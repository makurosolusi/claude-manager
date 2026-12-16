import { sanitizeText } from "../brain/brain.text.ts";
import { loadCarried } from "./workers.carry.ts";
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

/** The note for the host-stopped ones of `carried`; "" when there are none. Pure. */
export function outageWorkersNote(carried: readonly CarriedWorker[]): string {
  const stopped = carried.filter((w) => w.view.status === "stopped" && w.view.by === "host");
  if (!stopped.length) return "";
  const lines = stopped.slice(-OUTAGE_WORKERS_MAX).map((w) => `- ${w.brief.type || w.view.type}: ${what(w)}: stopped by the outage: relaunch it or report it`);
  const more = stopped.length - lines.length;
  return ["[claude-manager] Workers the outage stopped before they finished:", ...lines, ...(more > 0 ? [`(${more} more)`] : [])].join("\n");
}

/** `outageWorkersNote` for a manager's saved workers; "" when none, and when the file is unreadable (one log line). */
export function outageNoteFor(managerId: string, log: (line: string) => void): string {
  try {
    return outageWorkersNote(loadCarried(managerId));
  } catch (err) {
    log(`outage workers note for ${managerId} left out: ${err instanceof Error ? err.message : String(err)}`);
    return "";
  }
}
