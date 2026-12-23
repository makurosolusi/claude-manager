import { promptWords } from "../attachments/picture.marks.ts";
import { detectOrder, detectRevoke } from "../policy/policy.orders.detect.ts";
import { wasDelivered } from "../policy/policy.orders.delivered.ts";
import { checkOrder, orderPath, revokeOrder, writeOrder, type OrderCap } from "../policy/policy.orders.ts";
import { promptHash } from "../policy/policy.orders.verify.ts";
import { appendAudit, safe } from "./hook.audit.ts";
import { readStdin } from "./hook.command.ts";

// `claude-manager hook user-prompt-submit` (v2.0.0 owner orders). Claude Code runs it for each prompt the owner submits;
// an explicit order ("push dan buat release", "izinkan ...") becomes `orders/<session_id>.json` until that session ends or you revoke it. Fast path:
// no config, no sqlite, stdin capped like every hook. It never prints and always exits 0, so the prompt is never blocked.

/**
 * How long the hook waits for the prompt's transcript record: Claude Code writes the transcript asynchronously (hooks
 * docs, `transcript_path`), so the record may land after the hook starts. The hook is async, so the wait blocks nothing.
 */
export const VERIFY_WAIT_MS = 3000;
const VERIFY_FIRST_DELAY_MS = 50;

export interface PromptHookDeps {
  now?: Date;
  /** Overrides VERIFY_WAIT_MS (tests). */
  verifyWaitMs?: number;
  env?: Record<string, string | undefined>;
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

/** One audit line for an order or a revocation; `kind`/`caps` ride along for readers of the raw file. */
function audit(now: Date, session: string, input: Record<string, unknown>, kind: "order" | "revoke", caps: OrderCap[]): void {
  const line = {
    ts: now.toISOString(), session_id: safe(session), agent_id: null, role: "main", tool: "UserPromptSubmit", cap: caps[0] ?? null,
    decision: kind === "order" ? "allow" : "deny", rule: `${kind}:${caps.join("+")}`, mode: safe(input.permission_mode), kind, caps,
  };
  const failure = appendAudit(line);
  if (failure) process.stderr.write(`claude-manager hook user-prompt-submit: ${failure}\n`);
}

/**
 * The host delivered this prompt (to the manager this session belongs to: the env id survives a `/clear`, which changes
 * the session id). An unreadable record is not fatal: APP_MARK still keeps an app turn from ordering anything.
 */
function delivered(ids: (string | undefined)[], prompt: string): boolean {
  try {
    return ids.some((id) => wasDelivered(id, prompt));
  } catch (err) {
    process.stderr.write(`claude-manager hook user-prompt-submit: ${(err as Error).message}\n`);
    return false;
  }
}

/**
 * One prompt: nothing when the host delivered it (the host reads the owner's own sends, host.orders.ts). Otherwise the order it carries (written unverified with the transcript path, prompt hash and `prompt_id`, + one
 * audit line, then the transcript check, retried up to VERIFY_WAIT_MS, its verdict cached), or else the caps a negated
 * clause revokes from the active order (audited). Returns the caps ordered.
 * `prompt_id` is a common hook input field ("UUID identifying the user prompt currently being processed",
 * code.claude.com/docs/en/hooks, checked 2026-11-29); the transcript record carries it as `promptId`. Without it the
 * order can't be verified and never lifts anything.
 */
export async function handlePrompt(input: Record<string, unknown>, deps: PromptHookDeps = {}): Promise<OrderCap[]> {
  const now = deps.now ?? new Date();
  const prompt = typeof input.prompt === "string" ? input.prompt : "";
  const session = typeof input.session_id === "string" && orderPath(input.session_id) ? input.session_id : null;
  const host = (deps.env ?? process.env).CLAUDE_MANAGER_HOST_SESSION;
  if (delivered([host, session ?? undefined], prompt)) return [];
  const words = promptWords(prompt, host); // a picture's label (a file name) neither orders nor revokes; both hashes stay on the whole prompt
  const caps = session ? detectOrder(words) : [];
  if (session && caps.length) {
    const transcriptPath = typeof input.transcript_path === "string" ? input.transcript_path : undefined;
    const promptId = typeof input.prompt_id === "string" ? input.prompt_id : undefined;
    writeOrder(session, caps, { source: "prompt", transcriptPath, promptHash: promptHash(prompt), promptId, now: now.getTime() });
    audit(now, session, input, "order", caps);
    await verifyWithRetry(session, now, deps.verifyWaitMs ?? VERIFY_WAIT_MS);
  } else if (session) {
    const revoked = revokeOrder(session, detectRevoke(words));
    if (revoked.length) audit(now, session, input, "revoke", revoked);
  }
  return caps;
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
