import { existsSync } from "node:fs";
import { appDir } from "../app.paths.ts";
import { detectOrder, detectRemote, detectRevoke } from "../policy/policy.orders.detect.ts";
import { ASK_RULE_ACTIONS, checkOrder, orderPath, readLiftMarker, revokeOrder, writeOrder, type OrderAction } from "../policy/policy.orders.ts";
import { promptHash } from "../policy/policy.orders.verify.ts";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import { devHookAllowed, hookCommand } from "../policy/policy.hook.ts";
import { appendAudit, safe } from "./hook.audit.ts";
import { readStdin } from "./hook.command.ts";

// `claude-manager hook user-prompt-submit` (v1.0.0 owner orders). Claude Code runs it for each prompt the owner submits;
// an explicit order ("push dan buat release") becomes `orders/<session_id>.json` for 60 min. Fast path: no config, no
// sqlite, stdin capped like every hook. It never prints and always exits 0, so the prompt itself is never blocked.

export const ORDERS_SYNC_ARGS: readonly string[] = ["orders", "sync"];

/**
 * How long the hook waits for the prompt's transcript record: Claude Code writes the transcript asynchronously (hooks
 * docs, `transcript_path`), so the record may land after the hook starts. The hook is async, so the wait blocks nothing.
 */
export const VERIFY_WAIT_MS = 3000;
const VERIFY_FIRST_DELAY_MS = 50;

export interface PromptHookDeps {
  now?: Date;
  /** Starts `claude-manager orders sync` in the background; injectable so tests never spawn. */
  sync?: () => void;
  /** Overrides VERIFY_WAIT_MS (tests). */
  verifyWaitMs?: number;
}

/** The transcript check of the order just written, retried with a doubling backoff until decided or `waitMs` passed. */
async function verifyWithRetry(session: string, now: Date, waitMs: number): Promise<boolean | null> {
  const deadline = Date.now() + waitMs;
  for (let delay = VERIFY_FIRST_DELAY_MS; ; delay *= 2) {
    const ok = checkOrder(session, now);
    const left = deadline - Date.now();
    if (ok !== null || left <= 0) return ok;
    await Bun.sleep(Math.min(delay, left));
  }
}

/**
 * Detached `orders sync`: re-applies the policy so the push-family settings ask rules leave settings while an order
 * lasts (Claude Code reloads settings files on change) and come back once it expired. Runs from the app dir, so no
 * project bunfig/.env reaches a dev hook. Its output is dropped: a failed sync leaves the lift marker as it was
 * (an expired lift is retried on the next prompt, a missing one on the next order); `claude-manager orders sync` run
 * by hand shows the error.
 */
function spawnOrdersSync(): void {
  const { command, args } = hookCommand(process.execPath, devHookAllowed(), ORDERS_SYNC_ARGS);
  Bun.spawn([command, ...args], { cwd: appDir(), detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore", env: process.env }).unref();
}

/** One audit line for an order or a revocation; `kind`/`actions` ride along for readers of the raw file (the ingest keeps the AuditLine fields). */
function audit(now: Date, session: string, input: Record<string, unknown>, kind: "order" | "revoke", actions: OrderAction[]): void {
  const line = {
    ts: now.toISOString(), session_id: safe(session), agent_id: null, role: "main", tool: "UserPromptSubmit", cap: "push",
    decision: kind === "order" ? "allow" : "deny", rule: `${kind}:${actions.join("+")}`, mode: safe(input.permission_mode), kind, actions,
  };
  const failure = appendAudit(line);
  if (failure) process.stderr.write(`claude-manager hook user-prompt-submit: ${failure}\n`);
}

/**
 * One prompt: the order it carries (written unverified with the transcript path, prompt hash and `prompt_id`, + one
 * audit line, then the transcript check, retried up to VERIFY_WAIT_MS, its verdict cached), or else the actions a
 * negated clause revokes from the active order (M3, audited). Then whether settings need a sync: an ask-rule family
 * ordered (only once the order passed the check) or revoked, or a lift whose `until` passed. The sync runs only with a
 * compiled policy, since nothing else reads them. Returns the actions ordered.
 * `prompt_id` is a common hook input field ("UUID identifying the user prompt currently being processed",
 * code.claude.com/docs/en/hooks, checked 2026-11-29); the transcript record carries it as `promptId`. Without it the
 * order can't be verified and never lifts anything.
 */
export async function handlePrompt(input: Record<string, unknown>, deps: PromptHookDeps = {}): Promise<OrderAction[]> {
  const now = deps.now ?? new Date();
  const prompt = typeof input.prompt === "string" ? input.prompt : "";
  const session = typeof input.session_id === "string" && orderPath(input.session_id) ? input.session_id : null;
  const actions = session ? detectOrder(prompt) : [];
  let changed: OrderAction[] = actions;
  if (session && actions.length) {
    const transcriptPath = typeof input.transcript_path === "string" ? input.transcript_path : undefined;
    const promptId = typeof input.prompt_id === "string" ? input.prompt_id : undefined;
    const cwd = typeof input.cwd === "string" && input.cwd.startsWith("/") ? input.cwd : undefined;
    writeOrder(session, actions, { source: "prompt", transcriptPath, promptHash: promptHash(prompt), promptId, remote: detectRemote(prompt), cwd, now: now.getTime() });
    audit(now, session, input, "order", actions);
    if ((await verifyWithRetry(session, now, deps.verifyWaitMs ?? VERIFY_WAIT_MS)) !== true) changed = [];
  } else if (session) {
    changed = revokeOrder(session, detectRevoke(prompt));
    if (changed.length) audit(now, session, input, "revoke", changed);
  }
  if (!existsSync(policySnapshotPath())) return actions;
  const lifted = readLiftMarker();
  const expired = lifted !== null && !(Date.parse(lifted) > now.getTime());
  if (changed.some((a) => ASK_RULE_ACTIONS.includes(a)) || expired) (deps.sync ?? spawnOrdersSync)();
  return actions;
}

/** `claude-manager hook user-prompt-submit`. Prints nothing, always returns 0; a failure is one stderr line without input. */
export async function runPromptHook(): Promise<number> {
  try {
    const parsed: unknown = JSON.parse(await readStdin());
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("stdin is not a JSON object");
    await handlePrompt(parsed as Record<string, unknown>);
  } catch (err) {
    // Name only: JSON.parse messages can quote the prompt.
    process.stderr.write(`claude-manager hook user-prompt-submit: failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name}); prompt continues\n`);
  }
  return 0;
}
