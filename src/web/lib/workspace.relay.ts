import type { WorkerView } from "../../host/workers.types.ts";

// Messaging one running worker: Claude Code has no outside API for it (only its TUI can), so the owner's words go to the
// chat's main session as a normal turn that asks it to relay them with SendMessage. Same path as the composer: a send
// during a running turn waits in the session's input and is read when that turn ends.

/** Why the box is off for a session a terminal runs: only that terminal can reach its workers. */
export const TERMINAL_RELAY_NOTE = "This session runs in a terminal. Message the worker there (select it in the agents panel).";

/** The turn the manager gets for one message to a worker. */
export function relayText(w: Pick<WorkerView, "name" | "type" | "agentId">, text: string): string {
  return `[Owner → ${w.name || w.type} (agentId ${w.agentId})] ${text.trim()}\n\nRelay this to that worker with SendMessage (to: "${w.agentId}"). Don't stop or restart it, and reply to me only if it answers.`;
}

/** Why the relay box can't send, or null when it can: a worker it can address that still runs, in a chat the host runs. */
export function relayBlock(w: Pick<WorkerView, "status" | "agentId">, o: { terminal: boolean; readOnly: boolean }): string | null {
  if (o.terminal) return TERMINAL_RELAY_NOTE;
  if (o.readOnly) return "This dashboard is read-only, so messages cannot be sent here.";
  if (w.status !== "running") return "The worker is not running.";
  return w.agentId ? null : "The worker has no agent id yet; try again in a moment.";
}
