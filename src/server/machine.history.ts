import { maskHome } from "../machine/disk.walk.ts";
import { readHistory } from "../machine/load.history.ts";
import { readDecisions, type DecisionRecord } from "../policy/decisions.log.ts";
import type { MachineHistory } from "./machine.types.ts";
import { isPrivacy } from "./privacy.state.ts";

// GET /api/machine/history: the last day's load and what claude-manager last tidied by itself.

const TIDIED_WITHIN_MS = 7 * 86_400_000;
const PAGE = 100;
/** Any absolute path left after `maskHome`; only its last part is kept. */
const ABSOLUTE_PATH = /(?<![\w~./-])(?:[A-Za-z]:)?[\\/](?:[^\s\\/,;:()'"]+[\\/])*([^\s\\/,;:()'"]*)/g;

/** The newest "autopilot cleaned" record of the last 7 days; housekeeping only records runs that did something. */
function lastTidy(now: number, path?: string): MachineHistory["tidied"] {
  const cutoff = new Date(now - TIDIED_WITHIN_MS).toISOString();
  for (let before: number | undefined; ; ) {
    const page = readDecisions({ limit: PAGE, before }, path);
    const hit = page.items.find((r: DecisionRecord) => r.at < cutoff || (r.worker === "autopilot" && r.summary === "autopilot cleaned"));
    if (hit) {
      if (hit.at < cutoff) return null;
      const text = maskHome(hit.reason.replace(/^autopilot cleaned: /, "").replace(/\.{2,}$/, "")).replace(ABSOLUTE_PATH, "$1");
      return { at: hit.at, text };
    }
    if (page.next === undefined) return null;
    before = page.next;
  }
}

/** The history view. Privacy mode leaves the tidy-up line out: its text can name projects. */
export function machineHistory(now = Date.now()): MachineHistory {
  return { points: readHistory(now), tidied: isPrivacy() ? null : lastTidy(now) };
}
