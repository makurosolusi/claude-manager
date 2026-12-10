import { readFileSync } from "node:fs";
import { nodePolicyFs, parseSnapshot } from "../policy/policy.eval.ts";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import { asleepAt, sleepCovers, sleepRoots } from "../policy/policy.sleep.ts";
import type { HookInput } from "../policy/policy.types.ts";

/**
 * True while owner sleep mode covers this session: the owner is not there to hear a confirmation, and approvals are
 * decided automatically. Read from the compiled policy snapshot the sleep hooks use; no snapshot means awake.
 */
export function ownerAsleep(input: HookInput, env: Record<string, string | undefined> = process.env, now = new Date()): boolean {
  let text: string;
  try {
    text = readFileSync(policySnapshotPath(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new Error(`read ${policySnapshotPath()}: ${(err as Error).message}`, { cause: err });
  }
  const snap = parseSnapshot(text);
  if (!snap.sleep || !sleepCovers(snap.sleep, env.CLAUDE_MANAGER_HOST_SESSION)) return false;
  return asleepAt(snap, now, sleepRoots(input, { CLAUDE_PROJECT_DIR: env.CLAUDE_PROJECT_DIR, HOME: env.HOME }, nodePolicyFs));
}
