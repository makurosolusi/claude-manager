import { appendAudit } from "../commands/hook.audit.ts";
import { detectOrder } from "../policy/policy.orders.detect.ts";
import { writeOrder } from "../policy/policy.orders.ts";
import { clean } from "./approvals.audit.ts";

// Owner orders on the host side (v2.0.0): orders typed in the dashboard or on a paired device.

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * An owner message sent through the dashboard or a paired device (`send` verb; workers can't reach it, since `mcp__cm`
 * and the socket are host control) that carries an explicit order becomes the session's trusted order, audited with
 * `by` = the device id ("loopback" for the laptop). `detectOrder` drops host notes (`[claude-manager]` ...). Policy
 * answers use `reg.send` directly, never this verb. Terminal-mode keystrokes (`term.input`) are not read: the TUI edits
 * the line, so the submitted text can't be rebuilt reliably; those sessions fall back to the prompt hook's transcript
 * check. Never throws: the message is delivered either way.
 */
export function recordHostOrder(managerId: string, text: string, by: string, log: (m: string) => void, now = new Date()): void {
  const caps = detectOrder(text);
  if (!caps.length) return;
  try {
    writeOrder(managerId, caps, { source: "host", now: now.getTime() });
  } catch (err) {
    return log(`owner orders: writing the order for ${managerId} failed: ${msg(err)}`);
  }
  const line = {
    ts: now.toISOString(), session_id: clean(managerId), agent_id: null, role: "main", tool: "host.send", cap: caps[0] ?? null,
    decision: "allow", rule: `order:${caps.join("+")}`, mode: null, kind: "order", caps, by: clean(by),
  };
  const failure = appendAudit(line);
  if (failure) log(`owner orders: ${failure}`);
}
