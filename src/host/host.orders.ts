import { appendAudit } from "../commands/hook.audit.ts";
import { applyPolicy } from "../policy/policy.apply.ts";
import { detectOrder, detectRemote } from "../policy/policy.orders.detect.ts";
import { readLiftMarker, writeOrder } from "../policy/policy.orders.ts";
import { clean } from "./approvals.audit.ts";

// Owner orders on the host side (v1.0.0): orders typed in the dashboard or on a paired device, and the timed restore
// of the push-family settings ask rules once the last order's lift expired.

/** The host re-applies an expired lift at most this often, even when the tick fires sooner. */
export const LIFT_RESTORE_MIN_INTERVAL_MS = 60_000;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface LiftRestoreDeps {
  log: (m: string) => void;
  /** test-only: replaces the policy re-apply. */
  apply?: () => Promise<unknown>;
  /** test-only: replaces the lift marker read. */
  readMarker?: () => string | null;
  now?: () => number;
}

/**
 * M4: the prompt hook only re-syncs settings on the next prompt, so a quiet machine would keep the ask rules lifted past
 * the order. The host's minute timer calls this: an expired (or broken, "") lift marker re-applies the policy
 * unchanged, which puts the ask rules back and clears the marker. One run at a time, at most once per interval.
 */
export function liftRestoreTick(d: LiftRestoreDeps): () => Promise<void> {
  let last = -Infinity;
  let running = false;
  const now = d.now ?? Date.now;
  return async () => {
    if (running || now() - last < LIFT_RESTORE_MIN_INTERVAL_MS) return;
    let marker: string | null;
    try {
      marker = (d.readMarker ?? readLiftMarker)();
    } catch (err) {
      return d.log(`owner orders: lift marker unreadable: ${msg(err)}`);
    }
    if (marker === null || Date.parse(marker) > now()) return;
    running = true;
    last = now();
    try {
      await (d.apply ?? (() => applyPolicy((c) => c)))();
      d.log("owner orders: lift expired, settings ask rules restored");
    } catch (err) {
      d.log(`owner orders: restoring the settings ask rules failed (retry in a minute): ${msg(err)}`);
    } finally {
      running = false;
    }
  };
}

/**
 * Fix 1: an owner message sent through the dashboard or a paired device (`send` verb; workers can't reach it, since
 * `mcp__cm` and the socket are host control) that carries an explicit order becomes the session's order, audited with
 * `by` = the device id ("loopback" for the laptop). `detectOrder` drops host notes (`[claude-manager]` ...). Policy
 * answers use `reg.send` directly, never this verb. Terminal-mode keystrokes (`term.input`) are not read: the TUI edits
 * the line (arrows, history, paste, completion), so the submitted text can't be rebuilt reliably from the bytes; those
 * sessions fall back to the prompt hook's transcript check. `cwd` = the manager's, whose remote URLs the order pins.
 * Never throws: the message is delivered either way.
 */
export function recordHostOrder(managerId: string, cwd: string | undefined, text: string, by: string, log: (m: string) => void, now = new Date()): void {
  const actions = detectOrder(text);
  if (!actions.length) return;
  try {
    writeOrder(managerId, actions, { source: "host", remote: detectRemote(text), cwd, now: now.getTime() });
  } catch (err) {
    return log(`owner orders: writing the order for ${managerId} failed: ${msg(err)}`);
  }
  const line = {
    ts: now.toISOString(), session_id: clean(managerId), agent_id: null, role: "main", tool: "host.send", cap: "push",
    decision: "allow", rule: `order:${actions.join("+")}`, mode: null, kind: "order", actions, by: clean(by),
  };
  const failure = appendAudit(line);
  if (failure) log(`owner orders: ${failure}`);
}
