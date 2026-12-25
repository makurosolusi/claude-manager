import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { assertTestWriteSafe } from "../app.paths.ts";
import { atomicWrite } from "../server/workspace.atomic.ts";
import { offersFile } from "./offer.ts";
import { declaredReach, isArchived, isReviewed, mayRun, saidNo } from "./rules.state.ts";
import { readHistory } from "./store.history.ts";
import { listTools, refuseLink, toolboxDir } from "./store.paths.ts";
import { loadVersion } from "./store.read.ts";
import { historyProblem } from "./toolbox.history.state.ts";

// Writes what `toolOffer` reads at a worker's start. A version is offered only in the project it was made in, whoever
// tested, reviewed or archived it from elsewhere: that is where `mayRun` lets it run.

interface Offer { id: string; version: number; purpose: string; usedBy: string[]; project: string }

/** The newest reviewed version of each project that made one, unless the owner said no to it or to a later one. */
function offersOf(id: string): Offer[] {
  if (historyProblem(id)) return [];
  const { events, broken } = readHistory(id);
  if (broken.length || isArchived(events)) return [];
  const made = events.filter((e) => e.event === "created");
  const newest = new Map(made.filter((e) => isReviewed(events, e.version)).map((e) => [e.project, e.version]));
  return [...newest].flatMap(([project, version]) => {
    const no = made.some((e) => e.version >= version && saidNo(events, e.version));
    // The host refuses a run that needs a secret; the runner itself refuses a computer that cannot confine.
    if (no || !mayRun(events, version, project, true) || declaredReach(events, version).secrets.length) return [];
    const { purpose, usedBy } = loadVersion(id, version).manifest;
    return [{ id, version, purpose: purpose.en, usedBy, project }];
  });
}

/** Writes the offers as the store is now. Without any there is no file, and when it cannot be written the old one goes. */
export function refreshOffers(log: (line: string) => void): void {
  const file = offersFile();
  const drop = () => {
    assertTestWriteSafe(file);
    rmSync(file, { force: true });
  };
  try {
    refuseLink(toolboxDir());
    refuseLink(file);
    const offers = listTools().flatMap((id) => {
      try {
        return offersOf(id);
      } catch (err) {
        log(`toolbox: tool ${id} is not offered: ${(err as Error).message}`);
        return [];
      }
    });
    if (!offers.length) return drop();
    assertTestWriteSafe(file);
    mkdirSync(toolboxDir(), { recursive: true, mode: 0o700 });
    atomicWrite(file, Buffer.from(JSON.stringify(offers)), { mode: 0o600 });
    chmodSync(file, 0o600); // an existing file keeps its mode
  } catch (err) {
    log(`toolbox: the offers were not written, so none is made: ${(err as Error).message}`);
    try {
      drop();
    } catch (left) {
      log(`toolbox: the old offers could not be removed either: ${(left as Error).message}`);
    }
  }
}

/** `verb`, with the offers written anew after it, also when it failed halfway. */
export const withOffers = <A extends unknown[], R>(log: (line: string) => void, verb: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
  try {
    return await verb(...args);
  } finally {
    refreshOffers(log);
  }
};
