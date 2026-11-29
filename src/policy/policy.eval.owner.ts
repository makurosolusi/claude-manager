import { isRecursiveRm, isSimple, isUncertain } from "./policy.bash.ts";
import { UNCERTAIN_CAUSE } from "./policy.escalate.ts";
import { detectOrder } from "./policy.orders.detect.ts";
import { orderFor } from "./policy.orders.ts";
import { MAIN_ROW } from "./policy.presets.ts";
import type { Capability, Decision, PolicyFs, PolicyResult } from "./policy.types.ts";

// `decide` step 2 (the owner-only floor) and step 1c (scheduled prompts), split out of policy.eval.ts. Hook fast path.

export const HOST_CONTROL_REASON = "claude-manager policy: this command controls the claude-manager host/policy; only the owner may run it.";
const OWNER_REASON = "claude-manager policy: push, publish, deploy, release and rm -r are owner-only; the owner decides.";
const BYPASS_MAIN_REASON = "claude-manager policy: the owner runs in bypassPermissions mode, so owner-only actions are the session's call.";
const DELEGATED_PUSH_REASON = "claude-manager policy: bypassPermissions mode, and the manager granted this owner-only action.";
const OWNER_ALLOWED_REASON = (row: string) =>
  `claude-manager policy: the owner set ${row}'s push to allow, so this push, publish, deploy or release runs without asking.`;
const ORDER_REASON = (actions: string[]) =>
  `claude-manager policy: the owner ordered ${actions.join(" and ")} in this session's chat (revoke: claude-manager orders clear).`;
export const UNCERTAIN_REASON = (row: string, cap: Capability) =>
  `claude-manager policy: ${row} must ask the owner for ${cap}: ${UNCERTAIN_CAUSE}, so it is never auto-allowed.`;

type Out = (decision: Decision, cap: Capability | null, rule: string, reason?: string) => PolicyResult;

export interface OwnerFloorInput {
  row: string;
  cmd: string | null;
  tokens: Set<string>;
  hostControl: boolean;
  /** The row's `push` cell: it governs the whole owner-only bundle. */
  pushCell: Decision;
  shadowed: boolean;
  bypass: boolean;
  sessionId: unknown;
  /** The hook's cwd: the repo whose remote URL an ordered push is checked against. */
  cwd: string | undefined;
  fs: PolicyFs;
  now: Date;
  out: Out;
  /** A manager grant of `push` for this worker, or null. */
  grantPush: () => { id: string } | null;
}

/**
 * Step 2, for host control or an owner-only command: ask, or deny when the row's push cell says deny. An owner-set
 * push `allow` lifts the push family (never host control or recursive rm); then an owner order (v1.0.0, main and its
 * workers, same session_id; never host control, rm -r, a push deny or a shadowed agent); then bypass mode. Unclear
 * text still asks.
 */
export function ownerFloor(c: OwnerFloorInput): PolicyResult {
  const { row, cmd, tokens, hostControl, out } = c;
  const denied = c.pushCell === "deny";
  const certain = cmd !== null && isSimple(cmd) && !isUncertain(cmd, tokens);
  const uncertain = () => out("ask", "push", "owner-check-uncertain", UNCERTAIN_REASON(row, "push"));
  if (c.pushCell === "allow" && !hostControl && !isRecursiveRm(cmd ?? "")) {
    return certain ? out("allow", "push", "owner-only:allowed", OWNER_ALLOWED_REASON(row)) : uncertain();
  }
  const order = !hostControl && !denied && !c.shadowed && cmd !== null && !isRecursiveRm(cmd) ? orderFor(c.fs, c.sessionId, cmd, tokens, c.now, c.cwd) : null;
  // A pinned remote whose URL changed lifts nothing; the push takes the normal path below with that reason.
  const ordered = typeof order === "string" ? null : order;
  if (ordered) return certain ? out("allow", "push", `owner-order:${ordered.join("+")}`, ORDER_REASON(ordered)) : uncertain();
  // Bypass: host control and the owner's push deny stay; only a simple command the floor can read literally is lifted.
  if (c.bypass && !hostControl && !denied) {
    if (row === MAIN_ROW) return out(certain ? "allow" : "default", "push", "owner-only:bypass", BYPASS_MAIN_REASON);
    const g = c.grantPush();
    if (g) return certain ? out("allow", "push", `delegated:${g.id}`, DELEGATED_PUSH_REASON) : uncertain();
  }
  return out(denied ? "deny" : "ask", "push", "owner-only:push", hostControl ? HOST_CONTROL_REASON : typeof order === "string" ? order : OWNER_REASON);
}

/** Tools that schedule a prompt for later (policy.hook.ts HOOK_MATCHER); `decide` maps them to the `agents` cap. */
export const SCHEDULE_TOOLS: readonly string[] = ["CronCreate", "ScheduleWakeup", "RemoteTrigger"];
const SCHEDULE_WORKER_REASON = "claude-manager policy: scheduling a prompt controls the owner's session; only the owner may do it.";
const SCHEDULE_ORDER_REASON =
  "claude-manager policy: a scheduled prompt can't carry an owner order (push, release, publish, deploy, merge); the owner decides.";

/**
 * Step 1c (B1): a scheduled prompt fires UserPromptSubmit like a typed one. Workers never schedule (host control);
 * main asks when the prompt reads as an order (a leading slash command and `/loop` interval are read past). Null: the normal `agents` cell.
 */
export function scheduleFloor(row: string, tool: string, ti: Record<string, unknown>, out: Out): PolicyResult | null {
  if (!SCHEDULE_TOOLS.includes(tool)) return null;
  if (row !== MAIN_ROW) return out("deny", "agents", "schedule:worker", SCHEDULE_WORKER_REASON);
  const prompt = typeof ti.prompt === "string" ? ti.prompt.replace(/^\s*\/\S+(?:\s+\d+[smhd]\b)?\s*/, "") : "";
  return detectOrder(prompt).length ? out("ask", "agents", "schedule:order", SCHEDULE_ORDER_REASON) : null;
}
