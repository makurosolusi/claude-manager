import type { ToolUse, UiEvent } from "./chat.events.ts";

// A manager's background shells (Bash run_in_background): the command comes from the Bash call, linked to the CLI's task
// event by its toolUseId, else the event's own description. They are not workers, but the chat is not idle while one runs.

/** Longest command a shell row carries, in characters. */
export const SHELL_CMD_MAX = 120;
/** Bash calls remembered while waiting for their task event (a call whose task never starts drops out oldest first). */
const CALLS_KEEP = 50;

export interface ShellRow {
  taskId: string;
  cmd: string;
  /** Epoch ms of the first event. */
  startedAt: number;
}

type Task = Extract<UiEvent, { type: "task" }>;
const cap = (s: string) => (s.length > SHELL_CMD_MAX ? `${s.slice(0, SHELL_CMD_MAX - 1)}…` : s);

export class ShellTracker {
  private readonly calls = new Map<string, string>(); // Bash run_in_background: tool_use id -> command
  private readonly shells = new Map<string, ShellRow & { at: number }>(); // by task id, until its final status

  /** The manager's own Bash calls that run in the background (the command is what the row will show). */
  noteCall(t: ToolUse): void {
    const i = (t.input ?? {}) as { command?: unknown; run_in_background?: unknown };
    if (t.name !== "Bash" || i.run_in_background !== true || typeof i.command !== "string") return;
    this.calls.set(t.id, i.command);
    if (this.calls.size > CALLS_KEEP) this.calls.delete(this.calls.keys().next().value as string);
  }

  /** A task event that is not an Agent call: a final status removes the shell, any other keeps it alive. */
  onTask(ev: Task, now: number): void {
    if (ev.status) {
      this.shells.delete(ev.taskId);
      return;
    }
    const known = this.shells.get(ev.taskId);
    const cmd = (ev.toolUseId && this.calls.get(ev.toolUseId)) || ev.description || ev.summary || known?.cmd || ev.taskId;
    this.shells.set(ev.taskId, { taskId: ev.taskId, cmd: cap(cmd), startedAt: known?.startedAt ?? now, at: now });
    if (ev.toolUseId) this.calls.delete(ev.toolUseId);
  }

  /** A shell had an event within `maxMs` (its end event may be missed). */
  busy(now: number, maxMs: number): boolean {
    return [...this.shells.values()].some((s) => now - s.at < maxMs);
  }

  /** Shells running within `maxMs`, oldest first. */
  list(now: number, maxMs: number): ShellRow[] {
    return [...this.shells.values()].filter((s) => now - s.at < maxMs).map(({ taskId, cmd, startedAt }) => ({ taskId, cmd, startedAt }));
  }
}
