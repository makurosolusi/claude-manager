import { readFileSync } from "node:fs";
import { absDir } from "../policy/policy.eval.paths.ts";
import { cellOf, nodePolicyFs, parseSnapshot, selectRow } from "../policy/policy.eval.ts";
import { handbackBlock, handbackReason } from "../policy/policy.handback.ts";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import { asleepAt, sleepCovers, sleepRoots } from "../policy/policy.sleep.ts";
import type { Capability, HookInput, PolicyEnv, PolicySnapshot } from "../policy/policy.types.ts";
import { appendAudit, safe } from "./hook.audit.ts";
import { readStdin } from "./hook.stdin.ts";

// `claude-manager hook handback` (Stop, synchronous): snapshot read only, no config store, no sqlite.

interface StopInput extends HookInput {
  last_assistant_message?: unknown;
  stop_hook_active?: unknown;
}

export interface Handback { caps: Capability[]; row: string }

/**
 * The caps to push back on, or null. Main session only; never while a stop hook already continued this turn
 * (`stop_hook_active`, so at most once per turn), with the flag off, or while asleep (the sleep hook owns Stop then).
 */
export function handbackFor(input: StopInput, snap: PolicySnapshot, env: PolicyEnv, now = new Date()): Handback | null {
  if (snap.handbackGuard === false || input.stop_hook_active === true) return null;
  if (input.agent_id !== undefined && input.agent_id !== null) return null;
  if (typeof input.last_assistant_message !== "string") return null;
  if (snap.sleep && sleepCovers(snap.sleep, env.CLAUDE_MANAGER_HOST_SESSION) && asleepAt(snap, now, sleepRoots(input, env, nodePolicyFs))) return null;
  const row = selectRow(input, snap, nodePolicyFs, env, absDir(input.cwd));
  const caps = handbackBlock(input.last_assistant_message, (cap) => cellOf(snap, row, cap));
  return caps ? { caps, row } : null;
}

/** Always returns 0; on any error prints nothing and one stderr line (the turn simply ends). */
export async function runHandbackHook(): Promise<number> {
  let out = "";
  try {
    const parsed: unknown = JSON.parse(await readStdin());
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("stdin is not a JSON object");
    const input = parsed as StopInput;
    const hit = handbackFor(input, parseSnapshot(readFileSync(policySnapshotPath(), "utf8")), process.env as PolicyEnv);
    if (hit) {
      // Stop "block" + reason keeps Claude working with the reason as its next instruction (code.claude.com/docs/en/hooks, checked 2026-11-30).
      out = JSON.stringify({ decision: "block", reason: handbackReason(hit.caps) });
      const failure = appendAudit({
        ts: new Date().toISOString(), session_id: safe(input.session_id), agent_id: null, role: hit.row, tool: "Stop",
        cap: hit.caps[0]!, decision: "block", rule: `handback:${hit.caps.join(",")}`, mode: safe(input.permission_mode),
      });
      if (failure) process.stderr.write(`claude-manager hook handback: ${failure}\n`);
    }
  } catch (err) {
    out = "";
    // Name only: error messages can quote the input. A missing snapshot (no policy) is a quiet no-op.
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") process.stderr.write(`claude-manager hook handback: failed (${code ?? (err as Error).name}); not blocking\n`);
  }
  process.stdout.write(out);
  return 0;
}
