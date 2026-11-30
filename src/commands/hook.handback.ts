import { readFileSync } from "node:fs";
import { isManagerAgent } from "../managers/manager.kind.ts";
import { absDir } from "../policy/policy.eval.paths.ts";
import { cellOf, nodePolicyFs, parseSnapshot, selectRow } from "../policy/policy.eval.ts";
import { handbackBlock, handbackCaps, handbackReason } from "../policy/policy.handback.ts";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import { asleepAt, sleepCovers, sleepRoots } from "../policy/policy.sleep.ts";
import type { Capability, HookInput, PolicyEnv, PolicySnapshot } from "../policy/policy.types.ts";
import { appendAudit, safe } from "./hook.audit.ts";
import { readStdin } from "./hook.stdin.ts";

// `claude-manager hook handback` (Stop, synchronous): snapshot read only, no config store, no sqlite.

/** Stdin over this skips the guard (no block; blocking is its only effect): a hand-back reads the last 600 chars, never a huge dump. */
const HANDBACK_STDIN_MAX_BYTES = 256 * 1024;

interface StopInput extends HookInput {
  last_assistant_message?: unknown;
  stop_hook_active?: unknown;
}

export interface Handback { caps: Capability[]; row: string }

/**
 * Snapshot-free checks, cheapest first: a manager's main session (a host manager, or agent_type `manager` / the
 * installed `--main` agent, as isManagerSession reads it), no stop hook already continued, and a trigger phrase in the
 * message tail. A plain main session is never pushed back: its owner is the one it asks.
 */
function mayHandBack(input: StopInput, env: PolicyEnv, mainAgent?: string): boolean {
  if (input.stop_hook_active === true || (input.agent_id !== undefined && input.agent_id !== null)) return false;
  if (!env.CLAUDE_MANAGER_HOST_SESSION && !isManagerAgent(typeof input.agent_type === "string" ? input.agent_type : null, mainAgent)) return false;
  return typeof input.last_assistant_message === "string" && handbackCaps(input.last_assistant_message).length > 0;
}

/**
 * The caps to push back on, or null. A manager's main session only; never while a stop hook already continued this turn
 * (`stop_hook_active`, so at most once per turn), with the flag off, or while asleep (the sleep hook owns Stop then).
 */
export function handbackFor(input: StopInput, snap: PolicySnapshot, env: PolicyEnv, now = new Date(), mainAgent?: string): Handback | null {
  if (!mayHandBack(input, env, mainAgent) || snap.handbackGuard === false) return null;
  if (snap.sleep && sleepCovers(snap.sleep, env.CLAUDE_MANAGER_HOST_SESSION) && asleepAt(snap, now, sleepRoots(input, env, nodePolicyFs))) return null;
  const row = selectRow(input, snap, nodePolicyFs, env, absDir(input.cwd));
  const caps = handbackBlock(input.last_assistant_message as string, (cap) => cellOf(snap, row, cap));
  return caps ? { caps, row } : null;
}

/** `hook handback [--main <agent>]`. Always returns 0; on any error prints nothing and one stderr line (the turn simply ends). */
export async function runHandbackHook(args: string[] = []): Promise<number> {
  let out = "";
  try {
    const parsed: unknown = JSON.parse(await readStdin(HANDBACK_STDIN_MAX_BYTES));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("stdin is not a JSON object");
    const input = parsed as StopInput;
    const env = process.env as PolicyEnv;
    const main = args.includes("--main") ? args[args.indexOf("--main") + 1] : undefined;
    // Nothing to push back on: exit before the snapshot is read.
    const hit = mayHandBack(input, env, main) ? handbackFor(input, parseSnapshot(readFileSync(policySnapshotPath(), "utf8")), env, new Date(), main) : null;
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
