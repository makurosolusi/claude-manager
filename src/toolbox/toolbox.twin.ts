import { nearDuplicate } from "../brain/brain.score.ts";
import { archivedByHost, isArchived, saidNo } from "./rules.state.ts";
import { readHistory } from "./store.history.ts";
import { listTools } from "./store.paths.ts";
import { loadVersion } from "./store.read.ts";
import { historyProblem } from "./toolbox.history.state.ts";
import { Refused } from "./toolbox.host.checks.ts";

// Two tools of one project for the same thing. Tools of other projects are skipped without a word: nobody may learn
// here that they exist.

/** What the newest version of a tool made in `project` is for, and what to do instead; null when it stands in nobody's way. */
function ownTool(id: string, project: string): { purpose: string; instead: string } | null {
  const { events } = readHistory(id);
  const own = events.findLast((e) => e.event === "created" && e.project === project);
  if (!own) return null;
  const no = saidNo(events, own.version);
  // One the host put away because nobody used it may be made anew; the owner's no still holds.
  if (archivedByHost(events) && !no) return null;
  if (historyProblem(id)) return null; // it cannot be used, so it is no reason to go without
  const instead = no ? "the owner said no to it, so none is made in its place"
    : isArchived(events) ? "the owner archived it, so none is made in its place"
    : `look at it with \`claude-manager tools show ${id}\` and propose a new version of it if something is missing`;
  return { purpose: loadVersion(id, own.version).manifest.purpose.en, instead };
}

/** Refuses a tool new to this project whose purpose nearly equals that of another one made here. */
export function checkNoTwin(id: string, purpose: string, project: string, log: (line: string) => void): void {
  if (readHistory(id).events.some((e) => e.event === "created" && e.project === project)) return;
  for (const other of listTools().filter((t) => t !== id)) {
    let twin: ReturnType<typeof ownTool> = null;
    try {
      twin = ownTool(other, project);
    } catch (err) {
      log(`toolbox: tool ${other} could not be compared with a new one: ${(err as Error).message}`);
    }
    if (twin && nearDuplicate(twin.purpose, purpose)) throw new Refused(`tool ${other} of this project does nearly the same; ${twin.instead}.`);
  }
}
