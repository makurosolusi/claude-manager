import { existsSync } from "node:fs";
import { join } from "node:path";
import { alertsPending } from "../alerts/alerts.queue.ts";
import { appDir } from "../app.paths.ts";
import { writeSeenNote } from "../browser/browser.seen.note.ts";
import { CliError } from "../cli.error.ts";
import { outOfBandResult } from "../policy/browser.outofband.ts";
import { desktopOutOfBandResult } from "../policy/desktop.outofband.ts";
import { noteContext } from "../policy/context.nudge.ts";
import { beatKey, hookBeat, writeBeat } from "../policy/heartbeat.ts";
import { noteTaskStop } from "../policy/heartbeat.stop.ts";
import { drainResult } from "../policy/policy.drain.ts";
import { SHELL_TOOLS } from "../policy/policy.eval.ts";
import { decideInProcess } from "../policy/policy.eval.process.ts";
import { judgedPermit, type ToolPermitFacts } from "../policy/policy.toolbox.ts";
import { type AuditDetail, auditDetail, readLogDetail } from "../policy/audit.detail.ts";
import type { HookInput, PolicyResult } from "../policy/policy.types.ts";
import { briefResult } from "../policy/worker.brief.ts";
import { governorResult } from "../policy/worker.governor.ts";
import { helperTokens, sizeNote, sizeResult } from "../policy/worker.size.ts";
import { escalationResult } from "./hook.escalate.ts";
import { appendAudit, auditLine, safe } from "./hook.audit.ts";
import { BASELINE_SNAPSHOT, loadSnapshot } from "./hook.snapshot.blocks.ts";
import { lockDecision, messageLock, runMessageLock } from "./hook.message.ts";
import { readStdin } from "./hook.stdin.ts";

export { appendAudit, HOOK_AUDIT_MAX_BYTES, safe, type AuditLine } from "./hook.audit.ts";
export { HOOK_STDIN_MAX_BYTES, readStdin, StdinTooLargeError } from "./hook.stdin.ts";

/** Name of the shared event log in the app dir (events.log.ts owns it; not imported here to keep the hook path light). */
const EVENTS_FILE = "events.jsonl";

/** Exact PreToolUse output (code.claude.com/docs/en/hooks); empty string = no decision. */
const render = (r: PolicyResult | null): string =>
  !r || r.decision === "default" ? "" : JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: r.decision, permissionDecisionReason: r.reason } });

/** A worker's `tool` beat, written before the decision so denied calls count as activity. */
function beat(input: HookInput): void {
  if (input.agent_id === undefined || input.agent_id === null) return;
  const key = beatKey(input, process.env);
  if (key) writeBeat(key, input.agent_id as string, hookBeat("tool", input, process.env));
}

/** The call's record: a decision, or a notice (`notice:push`) naming the agent; a failed write never changes the call. A failed `detail` drops only the detail. */
function record(input: HookInput, r: PolicyResult, detail: (row: string) => AuditDetail | null): void {
  if (!r.notice && r.decision === "default") return;
  const role = r.notice ? safe(input.agent_type) ?? r.row : r.row;
  appendAudit({ ...auditLine(input, { ...r, decision: r.notice ? "notice" : r.decision }, detail(role)), role });
}

/** True when the main session has queued alerts (workers never do: they are not delivered to). A bad key or an unreadable queue counts as none. */
function managerHasAlerts(input: HookInput): boolean {
  if (input.agent_id !== undefined && input.agent_id !== null) return false;
  const key = beatKey(input, process.env);
  try {
    return !!key && alertsPending(key);
  } catch {
    return false; // an unreadable queue counts as none here; the next hook asks again
  }
}

const loadPermits = () => import("../toolbox/toolbox.permit.ts").then((m) => () => m, (err: unknown) => (): never => { throw err; });

/** The one-use permit the host claims for an allowed gated `tools` command; without a known caller there is none. */
function leavePermit(permits: typeof import("../toolbox/toolbox.permit.ts"), input: HookInput, { words, ...facts }: ToolPermitFacts, asked: boolean): void {
  const managerId = beatKey(input, process.env);
  const { session_id: session, cwd, agent_id: agentId, agent_type: agentType } = input;
  if (!managerId || typeof session !== "string" || typeof cwd !== "string") return;
  permits.writePermit({
    v: 1, session, managerId, cwd, ...facts, argvHash: permits.argvHash(words), at: new Date().toISOString(),
    ...(typeof agentId === "string" ? { agentId } : {}), ...(typeof agentType === "string" ? { agentType } : {}), ...(asked ? { asked: true as const } : {}),
  });
}

/** A manager's call that starts a coder or a debugger, or writes to a worker: only these wait for the host's word (hook.rethink.ts). */
function asksRethink(input: HookInput): boolean {
  if (input.agent_id !== undefined && input.agent_id !== null) return false;
  if (input.tool_name === "SendMessage") return true;
  if (input.tool_name !== "Agent" && input.tool_name !== "Task") return false;
  const role = (input.tool_input as { subagent_type?: unknown } | null | undefined)?.subagent_type;
  return role === "coder" || role === "debugger";
}

/**
 * The decision JSON, plus pending app events as `additionalContext` for the main manager session when the call is not
 * denied. Fast path: no events file and no queued alerts add nothing and load nothing (hook.context.ts is imported lazily; a nothing-new
 * session costs one stat there).
 */
async function withEvents(input: HookInput, result: PolicyResult | null, note: string | null = null): Promise<string> {
  const base = render(result);
  if (result?.decision === "deny") return base;
  const quiet = !existsSync(join(appDir(), EVENTS_FILE)) && !managerHasAlerts(input);
  const text = [note, quiet ? null : (await import("./hook.context.ts")).preToolContext(input, process.env)].filter(Boolean).join("\n");
  if (!text) return base;
  const out = base ? (JSON.parse(base) as { hookSpecificOutput: Record<string, unknown> }) : { hookSpecificOutput: { hookEventName: "PreToolUse" } };
  out.hookSpecificOutput.additionalContext = text;
  return JSON.stringify(out);
}

/**
 * `claude-manager hook pre-tool-use`: stdin JSON -> stdout decision JSON. Always returns 0, and any failure is silence:
 * Claude Code's own permission flow decides. With protection off nothing is printed at all (a cell the owner set and an
 * owner's worker stop aside); with it on a failure is also one stderr line. No readable snapshot decides against
 * `BASELINE_SNAPSHOT` (protection off), so the always-on checks and audit notices still act, without stderr lines.
 */
export async function runPreToolUse(): Promise<number> {
  // First, and the one check here that fails closed: a manager answering another device's message has its tools shut (hook.message.ts).
  const lock = messageLock(process.env);
  if (lock) {
    process.stdout.write(lockDecision(lock, await readStdin().catch(() => null)));
    return 0;
  }
  const snap = loadSnapshot();
  const guard = !!snap && snap.protect !== "off";
  const attempt = <T>(what: string, fn: () => T): T | null => {
    try {
      return fn();
    } catch (err) {
      // Name only: error messages can quote the input.
      if (guard) process.stderr.write(`claude-manager hook: ${what} skipped (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})\n`);
      return null;
    }
  };
  const raw = await readStdin().catch((err: unknown) => attempt("input", (): string => { throw err; }));
  const input = raw === null ? null : attempt("input", () => JSON.parse(raw) as HookInput | null);
  if (!input || typeof input !== "object" || Array.isArray(input)) return 0;
  attempt("heartbeat", () => beat(input));
  if (input.tool_name === "TaskStop") attempt("TaskStop note", () => noteTaskStop(input, process.env));
  // A browser outside `claude-manager browser`: ad-hoc browsing is denied; a project's own Playwright test run is a notice (allowed, flagged, with a note).
  const flagged = attempt("browser guard", () => outOfBandResult(input));
  // The Mac used outside `claude-manager desktop` is denied, whatever the protection setting.
  const around = attempt("desktop guard", () => desktopOutOfBandResult(input));
  const tokens = attempt("helper size", () => helperTokens(input));
  const first = attempt("drain check", () => drainResult(input, process.env)) ?? attempt("helper size limit", () => sizeResult(input, tokens));
  // Before the escalation: "use opus" is the wrong advice for a request that goes round in circles.
  // Silent on failure, whatever the setting: a host that is down or slow is no news here, and the call goes ahead.
  const rethink = !first && asksRethink(input) ? await import("./hook.rethink.ts").then((m) => m.rethinkCheck(input, process.env)).catch(() => null) : null;
  const early = first ?? rethink?.result ?? attempt("escalation check", () => escalationResult(input, process.env)) ?? attempt("worker governor", () => governorResult(input, process.env)) ?? attempt("brief check", () => briefResult(input, process.env)) ?? (flagged && !flagged.notice ? flagged : null) ?? around;
  const result = early ?? attempt("policy check", () => decideInProcess(input, snap ?? BASELINE_SNAPSHOT));
  // A shell call drops this agent's unclaimed asked permits of before its batch (ASKED_BATCH_MS), so no later script can spend them. One stat until a tool is used.
  const { session_id: session, agent_id: agentId } = input;
  if (typeof session === "string" && SHELL_TOOLS.includes(String(input.tool_name)) && existsSync(join(appDir(), "toolbox", ".permits"))) {
    const permits = await loadPermits();
    attempt("asked permit drop", () => permits().dropAsked(session, typeof agentId === "string" ? agentId : undefined));
  }
  // Only a call the policy itself let through: a crashed check, or an answer from before it, leaves no permit.
  const tool = !early && result && result.decision !== "deny" ? judgedPermit(input) : undefined;
  if (tool) {
    const permits = await loadPermits();
    attempt("toolbox permit", () => leavePermit(permits(), input, tool, result?.decision !== "allow")); // silent here, Claude Code may still prompt
  }
  if (result?.decision !== "deny") attempt("context", () => noteContext(input, process.env));
  // The brief a manager hands a worker is saved for its SubagentStart (spawn.brief.ts); the call itself is never changed.
  if (result?.decision !== "deny" && (input.tool_name === "Agent" || input.tool_name === "Task")) {
    const stash = await import("../roles/spawn.brief.ts").then((m) => m.stashBrief, (err: unknown) => (): never => { throw err; });
    attempt("brief stash", () => stash(input, process.env, Date.now(), rethink?.tell));
  }
  const note = flagged?.notice ? flagged : null;
  // An allowed test run may open a browser: who asked is noted for the process scan (browser.seen.ts).
  if (note) attempt("browser note", () => writeSeenNote(input, process.ppid));
  // Only for a call that goes ahead: a denial carries no context, and the helper is told once.
  const size = result?.decision === "deny" ? null : attempt("helper size note", () => sizeNote(input, process.env, tokens));
  process.stdout.write(await withEvents(input, result, [note?.reason, size].filter(Boolean).join("\n") || null));
  if (note) attempt("audit", () => record(input, note, (row) => attempt("audit detail", () => auditDetail(input, row, readLogDetail(), process.env))));
  if (result) attempt("audit", () => record(input, result, (row) => attempt("audit detail", () => auditDetail(input, row, readLogDetail(), process.env))));
  return 0;
}

const LIFECYCLE_EVENTS = ["session-start", "subagent-start", "pre-compact", "stop", "session-end"] as const;
/** Hooks 2.x installed; a session started before an update still runs them, so they answer nothing instead of failing. */
const RETIRED = ["handback"];
/** Hooks that answer nothing in a message turn (hook.message.ts): the stop gates, sleep mode's continuation and the prompt's context, which only says that a message is no order. */
const MESSAGE_QUIET: ReadonlySet<string> = new Set(["stop", "verify-stop", "sleep", "prompt-context"]);

/**
 * Entry for `claude-manager hook <event>`: `pre-tool-use`, `sleep` (sleep mode), a brain lifecycle event, `term` (PTY
 * ledger), `sound` (notification sounds), `subagent-beat` / `subagent-stop` (worker heartbeats), `verify-subagent` / `verify-post` / `verify-stop` (claim checks and the done gate), `permission-request` (PTY approval relay) or `user-prompt-submit` (owner orders).
 */
export async function runHook(args: string[]): Promise<number> {
  if (args[0] === "pre-tool-use") return runPreToolUse();
  if (args[0] === "message-lock") return runMessageLock();
  // A message turn is nothing to continue, judge or learn from: these hooks could keep it going or hand it queued work.
  if (MESSAGE_QUIET.has(args[0] ?? "") && messageLock(process.env)) return args[0] === "prompt-context" ? (await import("./hook.context.ts")).runLockedPromptHook() : 0;
  if (args[0] === "sleep") return (await import("./hook.sleep.ts")).runSleepHook();
  if (args[0] === "prompt-context") return (await import("./hook.context.ts")).runPromptContextHook(args.slice(1));
  if (args[0] === "user-prompt-submit") return (await import("./hook.prompt.ts")).runPromptHook();
  if (args[0] === "subagent-beat") return (await import("./hook.subagent.ts")).runSubagentBeatHook();
  if (args[0] === "subagent-stop") return (await import("./hook.subagent.ts")).runSubagentStopHook();
  if (args[0] === "sound") return (await import("../sounds/sounds.hook.ts")).runSoundHook(args.slice(1));
  if (args[0] === "term") return (await import("./hook.term.ts")).runTermHook();
  if (args[0] === "verify-subagent" || args[0] === "verify-post" || args[0] === "verify-stop") return (await import("./hook.verify.ts")).runVerifyHook(args[0], args.slice(1));
  if (args[0] === "permission-request") return (await import("./hook.permission.ts")).runPermissionHook(args.slice(1));
  const lifecycle = LIFECYCLE_EVENTS.find((e) => e === args[0]);
  if (lifecycle) return (await import("./hook.lifecycle.ts")).runLifecycleHook(lifecycle, args.slice(1));
  if (RETIRED.includes(args[0] ?? "")) return 0;
  throw new CliError(`unknown hook event "${args[0] ?? ""}". Supported: pre-tool-use, message-lock, sleep, term, sound, subagent-beat, subagent-stop, verify-subagent, verify-post, verify-stop, permission-request, user-prompt-submit, prompt-context, ${LIFECYCLE_EVENTS.join(", ")}.`);
}
