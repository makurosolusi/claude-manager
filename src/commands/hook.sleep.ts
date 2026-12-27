import { readFileSync } from "node:fs";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import { nodePolicyFs, parseSnapshot } from "../policy/policy.eval.ts";
import { isUnattended } from "../nodes/nodes.role.ts";
import { takeMarks } from "../managers/topic.mark.ts";
import { readModState } from "../mod/mod.state.ts";
import { SLEEP_UNATTENDED_DENY } from "../policy/policy.sleep.constants.ts";
import { asleepAt, clockOf, countToday, hasMarker, localDay, sleepContext, sleepCovers, sleepRoots, stopDecision } from "../policy/policy.sleep.ts";
import { appendReport, readState, SLEEP_SESSION_RE, writeState } from "../policy/sleep.store.ts";
import type { HookInput, PolicySnapshot } from "../policy/policy.types.ts";
import { notifyIdle, openBrainTasks } from "./hook.sleep.idle.ts";
import { appendAudit, type AuditLine, readStdin, safe } from "./hook.command.ts";

// Light imports only (no config store, no sqlite): this runs on every Stop, prompt and session start while asleep.

/** Fields of Stop / SessionStart / UserPromptSubmit / PreToolUse this hook reads (code.claude.com/docs/en/hooks). */
interface SleepHookInput extends HookInput {
  hook_event_name?: unknown;
  last_assistant_message?: unknown;
  stop_hook_active?: unknown;
}

/** Docs: `additionalContext` is capped at 10,000 characters; longer output is replaced by a file path and preview. */
const CONTEXT_MAX_CHARS = 10_000;
const ASK_USER_TOOL = "AskUserQuestion";

type Stage = "stdin" | "parse" | "snapshot" | "run";
interface Outcome { out: string; decision: string; rule: string; idle?: { projectDir: string } }

function auditLine(input: SleepHookInput, o: Pick<Outcome, "decision" | "rule">): AuditLine {
  return {
    ts: new Date().toISOString(), session_id: safe(input.session_id), agent_id: safe(input.agent_id), role: "main",
    tool: safe(input.hook_event_name) ?? "-", cap: null, decision: o.decision, rule: o.rule, mode: safe(input.permission_mode),
  };
}

const roots = (input: SleepHookInput) => sleepRoots(input, { CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR, HOME: process.env.HOME }, nodePolicyFs);
/** Sleep scope "managers" covers host children only (sleep hooks left in a settings file must not reach other sessions). */
const covered = (snap: PolicySnapshot) => !!snap.sleep && sleepCovers(snap.sleep, process.env.CLAUDE_MANAGER_HOST_SESSION);
/** The host paused this session's manager for the budget; a missing mod state means no pause. A bad one throws (no continuation). */
export const budgetPaused = (sessionId: string) => readModState()?.perManager?.[sessionId]?.dropPrompts === true;
/** The owner is asleep and the sleep window covers this session. */
export const asleepNow = (input: HookInput, snap: PolicySnapshot, now: Date) => covered(snap) && asleepAt(snap, now, roots(input));

const deny = (reason: string, rule: string): Outcome =>
  ({ out: JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }), decision: "deny", rule });

function askUser(input: SleepHookInput, snap: PolicySnapshot, now: Date): Outcome | null {
  if (input.tool_name !== ASK_USER_TOOL) return null;
  // An unattended node's host managers have nobody to ask, asleep or not.
  if (process.env.CLAUDE_MANAGER_HOST_SESSION && isUnattended()) return deny(SLEEP_UNATTENDED_DENY, "unattended:ask-user");
  if (!asleepNow(input, snap, now)) return null;
  return deny(`The owner is asleep until ${clockOf(snap.sleep!.until)}. Decide yourself, log the decision in your sleep report and continue.`, "asleep:ask-user");
}

function context(input: SleepHookInput, snap: PolicySnapshot, now: Date, event: string): Outcome | null {
  const text = covered(snap) ? sleepContext(snap, now, roots(input)) : null;
  if (text === null) return null;
  const additionalContext = text.slice(0, CONTEXT_MAX_CHARS);
  return { out: JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext } }), decision: "context", rule: "sleep:context" };
}

async function stop(input: SleepHookInput, snap: PolicySnapshot, now: Date): Promise<Outcome | null> {
  const sleep = snap.sleep;
  if (!sleep || (input.agent_id !== undefined && input.agent_id !== null)) return null; // main session only
  if (!asleepNow(input, snap, now)) return null;
  const sessionId = typeof input.session_id === "string" && SLEEP_SESSION_RE.test(input.session_id) ? input.session_id : null;
  if (!sessionId) return null;
  const message = typeof input.last_assistant_message === "string" ? input.last_assistant_message : "";
  appendReport(sleep.since, sessionId, takeMarks(message).text);
  const stored = readState(sleep.since, sessionId);
  const day = localDay(now);
  const state = { count: countToday(stored, now), lastHash: stored.lastHash }; // the count restarts each local day
  const d = stopDecision({
    asleep: true, sessionOk: true, until: sleep.until, maxContinues: sleep.maxContinues, count: state.count, lastHash: state.lastHash,
    message, stopHookActive: input.stop_hook_active === true, permissionMode: input.permission_mode, budgetPaused: budgetPaused(sessionId),
    openTasks: hasMarker(message) ? await openBrainTasks(sleep.projectDir) : undefined,
  });
  if (d.decision === "allow" && d.rule === "sleep:budget") process.stderr.write("claude-manager hook sleep: budget paused, not continuing\n");
  if (d.decision === "allow") return { out: "", decision: "allow", rule: d.rule, idle: { projectDir: sleep.projectDir } };
  writeState(sleep.since, sessionId, { count: d.nextCount, lastHash: d.hash, day });
  return { out: JSON.stringify({ decision: "block", reason: d.reason }), decision: "block", rule: "sleep:continue" };
}

/** Pure dispatch on `hook_event_name`; null = nothing to say. */
async function handle(input: SleepHookInput, snap: PolicySnapshot, now: Date): Promise<Outcome | null> {
  const event = input.hook_event_name;
  if (event === "PreToolUse") return askUser(input, snap, now);
  if (event === "SessionStart" || event === "UserPromptSubmit") return context(input, snap, now, event);
  if (event === "Stop") return stop(input, snap, now);
  return null;
}

/**
 * `claude-manager hook sleep`: one entry for the sleep-mode hooks (Stop, SessionStart, UserPromptSubmit, PreToolUse for
 * AskUserQuestion). Always returns 0; on any error it prints nothing, appends one `error` audit line and a short stderr line.
 */
export async function runSleepHook(): Promise<number> {
  let input: SleepHookInput = {};
  let stage: Stage = "stdin";
  let out = "";
  let audit: AuditLine | null = null;
  try {
    const raw = await readStdin();
    stage = "parse";
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("stdin is not a JSON object");
    input = parsed as SleepHookInput;
    stage = "snapshot";
    const snap = parseSnapshot(readFileSync(policySnapshotPath(), "utf8"));
    stage = "run";
    const o = await handle(input, snap, new Date());
    if (o) {
      out = o.out;
      if (o.decision !== "context") audit = auditLine(input, o); // context text is never audited
      if (o.idle) await notifyIdle(o.idle.projectDir, o.rule);
    }
  } catch (err) {
    out = "";
    // Name and stage only: error messages can quote the input.
    process.stderr.write(`claude-manager hook sleep: ${stage} failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name}); continuing normally\n`);
    audit = auditLine(input, { decision: "error", rule: `hook-error:${stage}` });
  }
  if (audit) {
    const failure = appendAudit(audit);
    if (failure) process.stderr.write(`claude-manager hook sleep: ${failure}\n`);
  }
  process.stdout.write(out);
  return 0;
}
