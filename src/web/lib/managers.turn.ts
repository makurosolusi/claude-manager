import type { UiEvent } from "../../host/chat.events.ts";
import type { ChatMessage, ChatState } from "./managers.model.ts";

// Pending owner turns (PLAN/13 §2.2): `lifecycle` opens and closes them, a `turn_end` closes its own and idles the chat once none is left.

type TurnEnd = Extract<UiEvent, { type: "turn_end" }>;

/** `queued`/`started` opens an owner turn; any other state (`completed`, `cancelled`) closes it. The turn flag is left to `turn_end`. */
export function applyLifecycle(s: ChatState, ev: Extract<UiEvent, { type: "lifecycle" }>): ChatState {
  const open = ev.state === "queued" || ev.state === "started";
  const has = s.pending.includes(ev.commandUuid);
  if (open === has || !ev.commandUuid) return s;
  return { ...s, pending: open ? [...s.pending, ev.commandUuid] : s.pending.filter((u) => u !== ev.commandUuid) };
}

/** A terminal manager's ledger `stop` (manager.terminal.ts): the TUI reports no cost or duration, so both are 0. */
export const isSyntheticTurnEnd = (ev: Pick<TurnEnd, "costUsd" | "durationMs">): boolean => ev.costUsd === 0 && ev.durationMs === 0;

/**
 * Closes the turn: the chat idles unless another owner turn is still open. A 0 cost keeps the running total, so a terminal
 * manager's synthetic turn end never reads as a process restart (which would zero the header and the next footer's base).
 */
export function applyTurnEnd(s: ChatState, ev: TurnEnd): ChatState {
  const pending = s.pending.filter((u) => u !== ev.userMessageUuid);
  return {
    ...s,
    turn: pending.length ? "running" : "idle",
    pending,
    retry: null,
    costUsd: ev.costUsd > 0 ? ev.costUsd : s.costUsd,
    contextPct: ev.contextPct ?? s.contextPct,
    streaming: {},
    ...(pending.length ? {} : { rested: true as const }),
  };
}

// Claude Code begins a turn of its own when a helper or a command ended, and sends no message for it: only this event, before the turn
// or while another one is at work. The transcript has a line for it. Each waits here for the message after it, so the chat on screen
// knows what the stored one knows (answer.topic.pieces.ts).

/** A helper or a command ended. */
export const applyEnded = (s: ChatState, ev: Extract<UiEvent, { type: "task" }>): ChatState => ({
  ...s, woke: [...(s.woke ?? []), { run: ev.taskId, ...(ev.toolUseId ? { call: ev.toolUseId } : {}), ...(s.turn === "running" ? { mid: true as const } : {}) }],
});

/** Adds the rows of one message; the first takes along what ended before it, and that it begins a turn by itself. */
export function withOpening({ woke, rested, ...s }: ChatState, rows: ChatMessage[]): ChatState {
  const [first, ...rest] = rows;
  if (!first) return { ...s, ...(woke ? { woke } : {}), ...(rested ? { rested } : {}) };
  return { ...s, messages: [...s.messages, { ...first, ...(woke ? { woke } : {}), ...(rested && first.role === "assistant" ? { opens: true as const } : {}) }, ...rest] };
}
