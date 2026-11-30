import { appendAudit } from "../commands/hook.audit.ts";
import { detectOrder, detectRevoke } from "../policy/policy.orders.detect.ts";
import { revokeOrder, writeOrder } from "../policy/policy.orders.ts";
import { clean } from "./approvals.audit.ts";

// Owner orders on the host side (v2.0.0): orders typed in the dashboard or on a paired device.

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * An owner message sent through the dashboard or a paired device (`send` verb; workers can't reach it, since `mcp__cm`
 * and the socket are host control) that carries an explicit order becomes the session's trusted order, audited with
 * `by` = the device id ("loopback" for the laptop); "jangan push" revokes here too, since the prompt hook skips the turn
 * when a note or the brain summary rides ahead of it. `detectOrder` drops host notes (`[claude-manager]` ...). Policy
 * answers use `reg.send` directly, never this verb. Terminal-mode keystrokes (`term.input`) are not read: the TUI edits
 * the line, so the submitted text can't be rebuilt reliably; those sessions fall back to the prompt hook's transcript
 * check. Never throws: the message is delivered either way.
 */
export function recordHostOrder(managerId: string, text: string, by: string, log: (m: string) => void, now = new Date()): void {
  let caps = detectOrder(text);
  const kind = caps.length ? "order" : "revoke";
  try {
    if (caps.length) writeOrder(managerId, caps, { source: "host", now: now.getTime() });
    else caps = revokeOrder(managerId, detectRevoke(text));
  } catch (err) {
    return log(`owner orders: writing the ${kind} for ${managerId} failed: ${msg(err)}`);
  }
  if (!caps.length) return;
  const line = {
    ts: now.toISOString(), session_id: clean(managerId), agent_id: null, role: "main", tool: "host.send", cap: caps[0] ?? null,
    decision: kind === "order" ? "allow" : "deny", rule: `${kind}:${caps.join("+")}`, mode: null, kind, caps, by: clean(by),
  };
  const failure = appendAudit(line);
  if (failure) log(`owner orders: ${failure}`);
}
