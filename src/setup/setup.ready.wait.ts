import { CliError } from "../cli.error.ts";
import { updateLockPath } from "../update/update.lock.ts";
import type { ReadyDeps } from "./setup.ready.deps.ts";

/** An update swaps the program this run is about to look at, so it finishes first. */
export async function waitForUpdate(deps: ReadyDeps): Promise<void> {
  const until = Date.now() + deps.updateWaitMs;
  for (let told = false; await deps.updateHeld(); await Bun.sleep(deps.pollMs)) {
    if (!told) deps.say("An update is running; waiting for it to finish");
    told = true;
    if (Date.now() >= until) throw new CliError(`An update is still running (lock ${updateLockPath()}), so nothing was changed. Running this command again is safe.`);
  }
}

/**
 * Waits for the dashboard to answer, with `version` when one is expected. Past `waitMs` it goes on only while `coming`
 * says a dashboard is on its way, and never past `maxWaitMs`.
 */
export async function waitForDashboard(deps: ReadyDeps, port: number, version: string | null, coming: () => Promise<boolean>): Promise<boolean> {
  const start = Date.now();
  for (let told = false; ; await Bun.sleep(deps.pollMs)) {
    const answered = await deps.probe(port);
    if (answered !== null && (version === null || answered === version)) return true;
    const spent = Date.now() - start;
    if (spent < deps.waitMs) continue;
    if (spent >= deps.maxWaitMs || !(await coming())) return false;
    if (!told) deps.say("Still starting: reading your chats the first time can take a minute");
    told = true;
  }
}
