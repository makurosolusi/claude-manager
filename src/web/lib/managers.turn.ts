import type { UiEvent } from "../../host/chat.events.ts";
import type { ChatState } from "./managers.model.ts";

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
  };
}
