import type { ModeBack, ModeBackWhy } from "../../host/task.mode.ts";
import { modeLabel } from "./workspace.model.ts";

// The words of "Don't ask" for one task (host/task.mode.ts): the option, its confirm and the one line that says it went back.

export const TASK_MODE_LABEL = "Don't ask, this task";
export const taskModeHint = (back: string | null): string => `For this task only, then back to ${modeLabel(back)}`;
export const TASK_MODE_CONFIRM = "It goes back by itself when this task is done, cancelled or ready to check, when you start another one or press Stop, after 30 quiet minutes, or after 8 hours.";

const WHY: Record<ModeBackWhy, string> = {
  done: "the task is done", cancelled: "the task was cancelled", check: "the task is ready to check", "other-task": "you started another task",
  question: "your question is answered", stopped: "you pressed Stop", quiet: "nothing happened for 30 minutes", time: "8 hours are over",
  picked: "you picked another mode", refused: "Claude Code did not take \"Don't ask\"", unclear: "it could not be told whether the task goes on",
};

/** "Back to Ask first at 14:05: the task is done."; null once he wrote again. */
export function modeBackLine(back: ModeBack | undefined, messages: readonly { role: string; at?: number }[]): string | null {
  if (!back || messages.some((m) => m.role === "user" && (m.at ?? 0) > back.at)) return null;
  const at = new Date(back.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return `Back to ${modeLabel(back.to)} at ${at}: ${WHY[back.why]}.`;
}
