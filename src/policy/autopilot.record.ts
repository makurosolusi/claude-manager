import { managersSettings } from "../config/config.managers.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { appendEvent } from "../events/events.log.ts";
import { appendDecision } from "./decisions.log.ts";

// Autopilot contract: one switch to read and one record to write, shared by the recovery and the housekeeping code.

export type AutopilotKind = "recovered" | "cleaned" | "driven";
const WORKER = "autopilot";
const NO_PROJECT = "(global)"; // a decision needs a project path; global actions have none
const REASON_MIN = 10; // decisions.log refuses shorter reasons

/** True unless config says `autopilot: false`; an unreadable config reads as off (safe) and is logged. Never throws. */
export function autopilotOn(): boolean {
  try {
    return managersSettings(loadConfigSync()).settings.autopilot;
  } catch (err) {
    console.error(`autopilot: could not read config, treating autopilot as off: ${(err as Error).message}`);
    return false;
  }
}

/** True unless config says `drive: false` (idle managers with open tasks get woken); an unreadable config reads as off and is logged. Never throws. */
export function driveOn(): boolean {
  try {
    return managersSettings(loadConfigSync()).settings.drive;
  } catch (err) {
    console.error(`autopilot: could not read config, treating drive as off: ${(err as Error).message}`);
    return false;
  }
}

/** Logs what autopilot did on its own: a "did-it-myself" decision plus an app event; failures are logged, never thrown. */
export async function recordAutopilot(kind: AutopilotKind, project: string | null, detail: string): Promise<void> {
  try {
    appendDecision({
      project: project ?? NO_PROJECT, worker: WORKER, decision: "did-it-myself", summary: `autopilot ${kind}`,
      reason: detail.trim().length >= REASON_MIN ? detail : `autopilot ${kind}: ${detail}`.padEnd(REASON_MIN, "."),
      riskCheck: { reversible: true, outsideProject: false, touchesSecrets: false, risk: "low" },
    });
  } catch (err) {
    console.error(`autopilot: could not record decision (${kind}, ${project ?? NO_PROJECT}): ${(err as Error).message}`);
  }
  try {
    await appendEvent(`autopilot.${kind}`, project, detail);
  } catch (err) {
    console.error(`autopilot: could not append event autopilot.${kind} (${project ?? NO_PROJECT}): ${(err as Error).message}`);
  }
}
