import { projectState, type WorkReason, type WorkView } from "../../board/work.state.ts";
import { modelShort } from "./workspace.model.ts";
import type { ChatLine } from "./workspace.sidebar.model.ts";

// What the sidebar says about a state (board/work.state.ts decides it): a few plain words where they matter, and a mark for the
// three states that mean something at a glance. An idle or sleeping chat says nothing.

export type Mark = "working" | "waiting" | "failed";
export const MARKS: readonly Mark[] = ["waiting", "failed", "working"]; // the most urgent first
export const markOf = (v: WorkView): Mark | null => MARKS.find((m) => m === v.state) ?? null;

const PAUSED: Partial<Record<WorkReason, string>> = {
  budget: "Paused: daily limit", connection: "Paused: no connection", resuming: "Paused: starts again soon",
};
export const WAITING = "Waiting on you";
export const FAILED = "Stopped by an error";

/** The words of one chat, "" when there is nothing to say. */
export function chatWords(v: WorkView): string {
  if (v.state === "waiting") return WAITING;
  if (v.state === "failed") return FAILED;
  if (v.state === "working") return v.asks > 0 ? "Working, has a question" : "Working";
  return v.state === "paused" ? v.reason === "stopped" ? "Stopped by you" : PAUSED[v.reason] ?? "" : "";
}

/** What hovering a chat tells, a line each: its title, its robot and who runs it, the model, which workers are at it, and the Work board's summary. */
export function chatHint(c: ChatLine, o: { /** "Run by Max · Default" */ by?: string; workers: readonly string[]; board?: string }): string {
  const robot = [c.call ?? c.animal, o.by].filter(Boolean).join(" · ");
  return [c.title, robot, c.model && modelShort(c.model), o.workers.length > 0 && `${o.workers.join(", ")} working`, o.board].filter(Boolean).join("\n");
}

/** The words of a project out of its chats: the most urgent state (with its number from two on), and how many work beside it. */
export function projectWords(chats: readonly WorkView[]): string {
  const count = (state: WorkView["state"]) => chats.filter((c) => c.state === state).length;
  const working = count("working") ? `${count("working")} working` : "";
  const top = projectState(chats).state;
  if (top === "waiting" || top === "failed") {
    const n = count(top);
    const words = top === "waiting" ? (n > 1 ? `${n} waiting on you` : WAITING) : n > 1 ? `${n} stopped by an error` : FAILED;
    return working ? `${words}, ${working}` : words;
  }
  return working || (chats.map((c) => (c.state === "paused" ? PAUSED[c.reason] : undefined)).find(Boolean) ?? "");
}
