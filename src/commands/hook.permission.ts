import { readFileSync } from "node:fs";
import { MANAGERS_DEFAULTS, MANAGERS_RANGES } from "../config/config.managers.ts";
import { hostCall, type CallOptions } from "../host/host.client.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import { WORKER_PROMPT_DENY } from "../host/worker.deny.ts";
import type { HostCall } from "../host/host.types.ts";
import { parseSnapshot } from "../policy/policy.eval.ts";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import { appendAudit, safe, type AuditLine } from "./hook.audit.ts";
import { readStdin } from "./hook.command.ts";

// PTY approval relay (v0.6.2, spike S5): the TUI's PermissionRequest hook asks the host (`approval.request`) while the
// TUI dialog is open; the first answer wins. Host down, error or timeout = no output, so the dialog decides.

const MANAGER_RE = /^[A-Za-z0-9_-]{1,100}$/;
const MINUTE_MS = 60_000;
/** Past the host's own approval timeout, so its timeout deny (a real answer) arrives before ours fires. */
export const RELAY_MARGIN_MS = 60_000;
type Env = Record<string, string | undefined>;
export type RelayCall = (req: HostCall, opts: CallOptions) => Promise<unknown>;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** `approvalTimeoutMin` × 60 s + 60 s. `approvalTimeoutMin` 0 (host waits forever) still gives up after the margin. */
export const relayTimeoutMs = (approvalTimeoutMin: number) => approvalTimeoutMin * MINUTE_MS + RELAY_MARGIN_MS;

/** `--timeout-min <n>` (the config's `approvalTimeoutMin`, passed by `termSettings` so the hook never loads config). */
export function timeoutMinOf(args: string[]): number {
  const i = args.indexOf("--timeout-min");
  const n = i >= 0 ? Number(args[i + 1]) : NaN;
  const [min, max] = MANAGERS_RANGES.approvalTimeoutMin;
  return Number.isInteger(n) && n >= min && n <= max ? n : MANAGERS_DEFAULTS.approvalTimeoutMin;
}

/**
 * PermissionRequest decision output (code.claude.com/docs/en/hooks): `{hookSpecificOutput:{hookEventName:"PermissionRequest",
 * decision:{behavior:"allow",updatedInput}|{behavior:"deny",message}}}`. Anything else from the host = "" (never allow).
 */
export function permissionOutput(res: unknown): string {
  let decision: Record<string, unknown> | null = null;
  if (isRecord(res) && res.behavior === "allow" && isRecord(res.updatedInput)) decision = { behavior: "allow", updatedInput: res.updatedInput };
  else if (isRecord(res) && res.behavior === "deny" && typeof res.message === "string") decision = { behavior: "deny", message: res.message };
  return decision ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } }) : "";
}

/** Stdout for one PermissionRequest input. Not a host child: "". Throws on a host failure (the caller prints nothing). */
export async function handlePermission(input: Record<string, unknown>, env: Env, timeoutMs: number, call: RelayCall = hostCall, path?: string): Promise<string> {
  const managerId = env[HOST_SESSION_ENV];
  if (!managerId) return "";
  if (!MANAGER_RE.test(managerId)) throw new Error(`invalid ${HOST_SESSION_ENV}`);
  if (typeof input.tool_name !== "string" || !input.tool_name) throw new TypeError("missing tool_name");
  const agentId = typeof input.agent_id === "string" && input.agent_id ? input.agent_id : undefined;
  const req: HostCall = {
    verb: "approval.request",
    args: { sessionId: managerId, toolName: input.tool_name, input: isRecord(input.tool_input) ? input.tool_input : {}, ...(agentId ? { agentId } : {}) },
  };
  return permissionOutput(await call(req, { timeoutMs, ...(path ? { path } : {}) }));
}

/**
 * `--workers-only` (the installed hook, owner's own sessions): a subagent's prompt is denied with the manager message and
 * audited as `to-manager:prompt`; anything else prints nothing. Never calls the host, never opens sqlite.
 */
export function workersOnlyOutput(input: Record<string, unknown>, audit: (line: AuditLine) => string | null = appendAudit): string {
  if (typeof input.agent_id !== "string" || !input.agent_id) return "";
  const err = audit({
    ts: new Date().toISOString(), session_id: safe(input.session_id), agent_id: safe(input.agent_id), role: "worker",
    tool: safe(input.tool_name) ?? "-", cap: null, decision: "deny", rule: "to-manager:prompt", mode: safe(input.permission_mode),
  });
  if (err) process.stderr.write(`claude-manager hook permission-request: ${err}\n`);
  return permissionOutput({ behavior: "deny", message: WORKER_PROMPT_DENY });
}

/**
 * `policy.workersAskManager` from the compiled snapshot. Missing or unreadable = on (the compiled default), so a broken
 * file never sends a worker to the owner.
 */
export function workersAskManagerOn(read: () => string = () => readFileSync(policySnapshotPath(), "utf8")): boolean {
  try {
    return parseSnapshot(read()).workersAskManager !== false;
  } catch (err) {
    process.stderr.write(`claude-manager hook permission-request: policy snapshot unreadable (${(err as NodeJS.ErrnoException).code ?? (err as Error).name}); workers ask their manager\n`);
    return true;
  }
}

/**
 * `claude-manager hook permission-request [--timeout-min <n>] [--workers-only]`. Always returns 0; any failure prints
 * nothing and one stderr line, except `--workers-only` with an unreadable or oversized input: that is denied (it may be
 * a worker's, and workers never reach the owner dialog). `--workers-only` with `workersAskManager` off prints nothing.
 */
export async function runPermissionHook(args: string[]): Promise<number> {
  const workersOnly = args.includes("--workers-only");
  let out = "";
  let read = false;
  try {
    const parsed: unknown = JSON.parse(await readStdin());
    if (!isRecord(parsed)) throw new TypeError("stdin is not a JSON object");
    read = true;
    if (workersOnly) out = workersAskManagerOn() ? workersOnlyOutput(parsed) : "";
    else out = await handlePermission(parsed, process.env, relayTimeoutMs(timeoutMinOf(args)));
  } catch (err) {
    const deny = workersOnly && !read && workersAskManagerOn();
    out = deny ? permissionOutput({ behavior: "deny", message: WORKER_PROMPT_DENY }) : "";
    // Name only: JSON.parse and host messages can quote the input.
    process.stderr.write(`claude-manager hook permission-request: no answer (${(err as NodeJS.ErrnoException).code ?? (err as Error).name}); ${deny ? "denied" : "the dialog decides"}\n`);
  }
  process.stdout.write(out);
  return 0;
}
