import { readHistory } from "../machine/load.history.ts";
import { readDecisions, type DecisionRecord } from "../policy/decisions.log.ts";
import type { MachineHistory } from "./machine.types.ts";
import { isPrivacy } from "./privacy.state.ts";

// GET /api/machine/history: the last day's load and what claude-manager last tidied by itself.

const TIDIED_WITHIN_MS = 7 * 86_400_000;
const PAGE = 100;
/** The part of housekeeping's summary that counts what it moved to the Trash (`summarize` in housekeep.ts). */
const MOVED = /(\d+) leftover entries to trash \(([\d.]+ [MG]B)\)/;

/** The newest "autopilot cleaned" record of the last 7 days that moved leftovers; only the figures leave, never its text. */
function lastTidy(now: number, path?: string): MachineHistory["tidied"] {
  const cutoff = new Date(now - TIDIED_WITHIN_MS).toISOString();
  for (let before: number | undefined; ; ) {
    const page = readDecisions({ limit: PAGE, before }, path);
    for (const r of page.items as DecisionRecord[]) {
      if (r.at < cutoff) return null;
      const found = r.worker === "autopilot" && r.summary === "autopilot cleaned" ? MOVED.exec(r.reason) : null;
      if (found) return { at: r.at, moved: Number(found[1]), size: found[2]! };
    }
    if (page.next === undefined) return null;
    before = page.next;
  }
}

/** The history view. Privacy mode leaves the tidy-up line out. */
export function machineHistory(now = Date.now()): MachineHistory {
  return { points: readHistory(now), tidied: isPrivacy() ? null : lastTidy(now) };
}
