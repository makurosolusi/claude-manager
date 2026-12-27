import { shareAsk } from "./rules.share.ts";
import { readHistory } from "./store.history.ts";
import { listTools } from "./store.paths.ts";
import { loadVersion } from "./store.read.ts";
import type { ToolboxReach } from "./store.types.ts";
import { historyProblem } from "./toolbox.history.state.ts";

// Which tools wait for the owner's yes to be shared. It only reads, so the page may call it as well as the host.

export interface ToolAsk {
  id: string;
  version: number;
  sha256: string;
  reach: ToolboxReach;
  purpose: { en: string; id: string };
  /** The project it was made in, as the history names it. */
  project: string;
  /** Since when he can answer: its first passed review. */
  at: string;
}

function askOf(id: string): ToolAsk[] {
  if (historyProblem(id)) return [];
  const { events, broken } = readHistory(id);
  // The runner itself refuses a computer that cannot confine.
  const ask = broken.length ? null : shareAsk(events, true);
  if (!ask || ask.answered) return [];
  const { version, sha256, reach } = ask;
  const { purpose } = loadVersion(id, version).manifest; // throws when the files are not the recorded ones
  const made = events.find((e) => e.event === "created" && e.version === version)!;
  const reviewed = events.find((e) => e.event === "reviewed" && e.version === version && e.ok !== false);
  return [{ id, version, sha256, reach, purpose: { en: purpose.en, id: purpose.id }, project: made.project, at: (reviewed ?? made).at }];
}

/** Only what he has not answered; a tool that cannot be trusted is left out. */
export function toolAsks(log: (line: string) => void): ToolAsk[] {
  let ids: string[];
  try {
    ids = listTools();
  } catch (err) {
    log(`toolbox: the tools that wait for the owner's yes were not looked for: ${(err as Error).message}`);
    return [];
  }
  return ids.flatMap((id) => {
    try {
      return askOf(id);
    } catch (err) {
      log(`toolbox: tool ${id} is not asked about: ${(err as Error).message}`);
      return [];
    }
  });
}
