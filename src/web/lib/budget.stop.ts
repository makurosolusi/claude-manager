// What a chat the spending limit stopped says, from the budget as the host has it. Pure.
import { BUDGET_OVERRIDE_STEP_USD } from "../../config/config.smart.ts";
import type { BudgetState, ManagerRecord } from "../../host/host.types.ts";
import { isPaused, levelFor } from "./budget.model.ts";
import { fmtUsd } from "./format.ts";

type Chat = Pick<ManagerRecord, "status" | "exit" | "lastError">;

/** The spending limit stopped this chat, and nothing has woken it since. */
export const stoppedByBudget = (m: Chat): boolean => m.status === "suspended" && m.exit?.reason === "budget";
/** It was cut in the middle of its work, so there is something to go on with. */
export const cutMidWork = (m: Chat): boolean => stoppedByBudget(m) && m.exit?.problem === "interrupted";

/** Which limit holds the chat and whether "+$5 today" ends it: that raises the daily limits only. */
export function budgetStopText(state: BudgetState | undefined, managerId: string): { text: string; canAdd: boolean } {
  if (!state || !isPaused(levelFor(state, managerId))) return { text: "Stopped: the spending limit was reached.", canAdd: false };
  const own = state.perManager[managerId];
  const over = [
    { what: "today's limit", spent: state.spentTodayUsd, limit: state.limitTodayUsd },
    { what: "this chat's limit for today", spent: own?.spentTodayUsd ?? 0, limit: own?.limitTodayUsd ?? 0 },
  ].filter((l) => l.limit > 0 && l.spent >= l.limit).sort((a, b) => b.spent - b.limit - (a.spent - a.limit))[0];
  if (!over) return { text: "Stopped: the limit for 7 days is used up.", canAdd: false };
  const times = Math.floor((over.spent - over.limit) / BUDGET_OVERRIDE_STEP_USD) + 1;
  return {
    text: `Stopped: ${over.what} of ${fmtUsd(over.limit)} is used up (${fmtUsd(over.spent)} spent). $${times * BUDGET_OVERRIDE_STEP_USD} more is ${times > 1 ? `needed (press ${times} times)` : "enough"} and holds until midnight.`,
    canAdd: true,
  };
}

/** It started again by itself after the pause; the host forgets the time at his next message. */
export const wentOnLine = (at: number | undefined): string | null =>
  at ? `Went on at ${new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}, after the spending limit.` : null;

/** The limit holds a cut chat no more; `extraUsd` = what he added for today. */
export const budgetFreeText = (extraUsd: number): string =>
  `${extraUsd > 0 ? `${fmtUsd(extraUsd)} more for today, until midnight.` : "The spending limit no longer holds this chat."} Claude was stopped in the middle of its work.`;
