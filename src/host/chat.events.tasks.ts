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
  return {
    type: "task", phase, taskId,
    ...(str(m.run_id) ? { runId: m.run_id } : {}),
    ...(str(m.tool_use_id) ? { toolUseId: m.tool_use_id } : {}),
    ...(agentId ? { agentId } : {}),
    ...(status ? { status } : {}),
    ...(str(m.summary) ? { summary: cap(m.summary, TASK_SUMMARY_MAX) } : {}),
  };
}

/** `system/compact_boundary`: opens a compaction (its post-compact size feeds the next result's `contextPct`). */
export function mapCompactBoundary(m: Json, st: MapState): UiEvent {
  const post = m.compact_metadata?.post_tokens;
  st.compact = typeof post === "number" && Number.isFinite(post) ? { postTokens: post } : {};
  return { type: "system", kind: "compact", text: COMPACT_TEXT };
}

const COMMAND_RE = /^\s*<command-name>([^<]*)<\/command-name>/;
const ARGS_RE = /<command-args>([^<]*)<\/command-args>/;

/**
 * The user lines `/compact` (or another local slash command) emits, or undefined for any other line:
 * - the first `isSynthetic` line after a boundary → the compact row with a capped summary preview;
 * - a `<local-command-stdout|stderr>` replay → null (hook chatter, never raw XML);
 * - the `<command-name>` replay of the owner's message → that message as the slash command it was ("/compact").
 */
export function mapCommandUser(m: Json, text: string, st: MapState): UiEvent | null | undefined {
  // Only the first synthetic line after a boundary is the summary; a later one is a replayed message and falls through to a normal row.
  if (m.isSynthetic === true && st.compact && !st.compact.summarized) {
    st.compact.summarized = true;
    return { type: "system", kind: "compact", text: COMPACT_TEXT, ...(text ? { summary: cap(text, COMPACT_SUMMARY_MAX) } : {}) };
  }
  if (/^\s*<local-command-(stdout|stderr)>/.test(text)) return null;
  const cmd = COMMAND_RE.exec(text);
  if (!cmd) return undefined;
  const line = `${cmd[1]!.trim()} ${(ARGS_RE.exec(text)?.[1] ?? "").trim()}`.trim();
  return { type: "user", uuid: str(m.uuid), text: line };
}
