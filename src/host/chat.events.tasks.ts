/**
 * The `system/task_*` and `/compact` parts of the stream-json mapping (see `chat.events.ts`). Shapes are the real
 * claude 2.1.332 ones captured in PLAN/13 §2.3 (background tasks) and §2.4 (`/compact`).
 */
import type { MapState, TaskPhase, TaskStatus, UiEvent } from "./chat.events.ts";

/** Max `task` event summary, in characters. */
export const TASK_SUMMARY_MAX = 500;
/** Max compaction summary preview kept on the compact `system` event, in characters. */
export const COMPACT_SUMMARY_MAX = 500;
export const COMPACT_TEXT = "Context compacted";

type Json = Record<string, any>;

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const cap = (s: string, max: number) => (s.length > max ? s.slice(0, max) + "…" : s);

export const TASK_PHASES: Record<string, TaskPhase> = {
  task_started: "started", task_progress: "progress", task_updated: "updated", task_notification: "notification",
};

/** CLI task statuses → the three final ones. `task_updated` says `killed`, `task_notification` says `stopped`. */
const TASK_STATUS: Record<string, TaskStatus> = {
  completed: "completed", failed: "failed", error: "failed", killed: "stopped", stopped: "stopped", cancelled: "stopped",
};

/**
 * `system/task_*`. `task_updated` carries its status in `patch.status`, `task_notification` at the top level. The
 * agent id equals the task id on `task_started` when the line carries no `agent_id` (PLAN/13 W-F1). A status that
 * is not final (or unknown) is left out.
 */
export function mapTask(m: Json, phase: TaskPhase): UiEvent | null {
  const taskId = str(m.task_id);
  if (!taskId) return null;
  const agentId = str(m.agent_id) || (phase === "started" ? taskId : "");
  const status = TASK_STATUS[str(m.status) || str(m.patch?.status)];
  // A background shell (any task type but an Agent's) names what it runs; an Agent's events stay as they were.
  const shell = str(m.task_type) && m.task_type !== "local_agent" ? { kind: str(m.task_type), ...(str(m.description) ? { description: cap(m.description, TASK_SUMMARY_MAX) } : {}) } : {};
  return {
    type: "task", phase, taskId,
    ...(str(m.run_id) ? { runId: m.run_id } : {}),
    ...(str(m.tool_use_id) ? { toolUseId: m.tool_use_id } : {}),
    ...(agentId ? { agentId } : {}),
    ...(status ? { status } : {}),
    ...(str(m.summary) ? { summary: cap(m.summary, TASK_SUMMARY_MAX) } : {}),
    ...shell,
  };
}

/** `system/compact_boundary`: opens a compaction (its post-compact size feeds the next result's `contextPct`). */
export function mapCompactBoundary(m: Json, st: MapState): UiEvent {
  const post = m.compact_metadata?.post_tokens;
  const tidy = str(m.uuid);
  const id = tidy ? { tidy } : {};
  st.compact = { ...(typeof post === "number" && Number.isFinite(post) ? { postTokens: post } : {}), ...id };
  return { type: "system", kind: "compact", text: COMPACT_TEXT, ...id };
}

/** How every real compaction summary starts (captured in test/fixtures/stream-json/compact.jsonl); any other synthetic line is a normal message. */
export const SUMMARY_RE = /^\s*This session is being continued from a previous conversation/;
/** A local slash command's output replay: never a message. */
export const LOCAL_OUTPUT_RE = /^\s*<local-command-(stdout|stderr)>/;
const COMMAND_RE = /^\s*<command-name>([^<]*)<\/command-name>/;
const ARGS_RE = /<command-args>([^<]*)<\/command-args>/;

/** The capped preview a compact row keeps of its summary. */
export const summaryPreview = (text: string): string => cap(text, COMPACT_SUMMARY_MAX);

/** The slash command a `<command-name>` line stands for ("/compact"); undefined for any other text. */
export function commandLine(text: string): string | undefined {
  const cmd = COMMAND_RE.exec(text);
  return cmd ? `${cmd[1]!.trim()} ${(ARGS_RE.exec(text)?.[1] ?? "").trim()}`.trim() : undefined;
}

/**
 * The user lines `/compact` (or another local slash command) emits, or undefined for any other line:
 * - the `isSynthetic` summary line after a boundary → the compact row with a capped summary preview;
 * - a `<local-command-stdout|stderr>` replay → null (hook chatter, never raw XML);
 * - the `<command-name>` replay of the owner's message → that message as the slash command it was ("/compact").
 */
export function mapCommandUser(m: Json, text: string, st: MapState): UiEvent | null | undefined {
  // The summary is told by what it says, not by where it comes: the CLI may replay a queued message (marked or not) as a synthetic line first.
  if (m.isSynthetic === true && st.compact && SUMMARY_RE.test(text)) {
    return { type: "system", kind: "compact", text: COMPACT_TEXT, ...(st.compact.tidy ? { tidy: st.compact.tidy } : {}), ...(text ? { summary: summaryPreview(text) } : {}) };
  }
  if (LOCAL_OUTPUT_RE.test(text)) return null;
  const line = commandLine(text);
  return line === undefined ? undefined : { type: "user", uuid: str(m.uuid), text: line };
}
