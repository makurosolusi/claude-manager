import { nearDuplicate } from "../brain/brain.score.ts";
import { archivedByHost, isArchived, isSentBack, saidNo } from "./rules.state.ts";
import { readHistory } from "./store.history.ts";
import { listTools } from "./store.paths.ts";
import { hashFiles, loadVersion } from "./store.read.ts";
import type { HistoryEvent } from "./store.types.ts";
import { historyProblem } from "./toolbox.history.state.ts";
import { checkHistory, Refused } from "./toolbox.host.checks.ts";

// Two tools of one project for the same thing, or with code sent back under another name. Tools of other projects are skipped without a word: nobody may learn
// here that they exist.
// Limit: code counts as the same only byte for byte; any changed byte or file name makes it new code for a reviewer.

/** What the newest version of a tool made in `project` is for, and what to do instead; null when it stands in nobody's way. */
function ownTool(id: string, project: string): { purpose: string; instead: string } | null {
  const { events } = readHistory(id);
  const own = events.findLast((e) => e.event === "created" && e.project === project);
  if (!own) return null;
  const no = saidNo(events, own.version);
  // One the host put away because nobody used it may be made anew; the owner's no still holds.
  if (archivedByHost(events) && !no) return null;
  if (historyProblem(id)) return null; // it cannot be used, so it is no reason to go without
  // A no keeps the tool in this project, where it still runs; put away as well, a new name must not ask him again.
  const instead = !isArchived(events) ? `look at it with \`claude-manager tools show ${id}\` and propose a new version of it if something is missing`
    : no ? "the owner said no to sharing it, so none is made in its place"
    : "the owner archived it, so none is made in its place";
  return { purpose: loadVersion(id, own.version).manifest.purpose.en, instead };
}

/** The script files alone: a new description or new test cases do not make other code. */
const codeHash = (files: Record<string, string>) =>
  hashFiles(Object.fromEntries(Object.entries(files).filter(([path]) => path !== "tool.json" && path !== "cases.json")));

/** Refuses code that was sent back in `project` as a version of tool `id`, archived or not. */
function checkNoCopy(id: string, code: string, project: string, log: (line: string) => void): void {
  const madeHere = (e: HistoryEvent) => e.event === "created" && e.project === project;
  let events: HistoryEvent[] = [];
  try {
    if (!readHistory(id).events.some(madeHere)) return;
    events = checkHistory(id, { archivedToo: true });
  } catch (err) {
    log(`toolbox: tool ${id} could not be compared with a new one: ${(err as Error).message}`);
  }
  for (const { version } of events.filter((e) => madeHere(e) && isSentBack(events, e.version))) {
    let same = false;
    try {
      same = codeHash(loadVersion(id, version).files) === code;
    } catch (err) {
      log(`toolbox: tool ${id} v${version} could not be compared with a new one: ${(err as Error).message}`);
    }
    const next = isArchived(events) ? "" : ` and propose it as a new version of ${id}`; // an archived tool takes none
    if (same) throw new Refused(`this code was sent back as ${id} v${version}; change what the reviewer asked for${next}.`);
  }
}

/** Refuses code sent back here as another tool, and a tool new to this project whose purpose nearly equals another one's. */
export function checkNoTwin(id: string, purpose: string, files: Record<string, string>, project: string, log: (line: string) => void): void {
  const others = listTools().filter((t) => t !== id);
  const code = codeHash(files);
  for (const other of others) checkNoCopy(other, code, project, log);
  if (readHistory(id).events.some((e) => e.event === "created" && e.project === project)) return;
  for (const other of others) {
    let twin: ReturnType<typeof ownTool> = null;
    try {
      twin = ownTool(other, project);
    } catch (err) {
      log(`toolbox: tool ${other} could not be compared with a new one: ${(err as Error).message}`);
    }
    if (twin && nearDuplicate(twin.purpose, purpose)) throw new Refused(`tool ${other} of this project does nearly the same; ${twin.instead}.`);
  }
}
