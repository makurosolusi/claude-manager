import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { assertTestWriteSafe } from "../app.paths.ts";
import { atomicWrite } from "../server/workspace.atomic.ts";
import { offersFile } from "./offer.ts";
import { declaredReach, isArchived, isReviewed, liveVersion } from "./rules.state.ts";
import { SHARING_OPEN } from "./sharing.gate.ts";
import { readHistory } from "./store.history.ts";
import { listTools, refuseLink, toolboxDir } from "./store.paths.ts";
import { loadVersion } from "./store.read.ts";
import { historyProblem } from "./toolbox.history.state.ts";

// Writes what `toolOffer` reads at a worker's start: the live version for every project, and a reviewed version that is
// not live only for the project it was made in, as only there does `mayRun` let it run.

/** Without `project` it is for every project; it does not say where it was made. */
interface Offer { id: string; version: number; purpose: string; usedBy: string[]; project?: string }

/** The live version, and the newest reviewed one of each project that made a newer one than that. */
function offersOf(id: string): Offer[] {
  if (historyProblem(id)) return [];
  const { events, broken } = readHistory(id);
  if (broken.length || isArchived(events)) return [];
  // The runner itself refuses a computer that cannot confine.
  const live = SHARING_OPEN ? liveVersion(events, true) : null;
  const reviewed = events.filter((e) => e.event === "created" && e.version > (live ?? 0) && isReviewed(events, e.version));
  const own = [...new Map(reviewed.map((e) => [e.project, e.version]))].map(([project, version]) => ({ project, version }));
  return [...(live === null ? [] : [{ version: live }]), ...own].flatMap(({ version, ...where }) => {
    if (declaredReach(events, version).secrets.length) return []; // the host refuses to run it
    const { purpose, usedBy } = loadVersion(id, version).manifest;
    return [{ id, version, purpose: purpose.en, usedBy, ...where }];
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
