import type { AgentRow } from "../src/server/agents.types.ts";
import type { AgentCardProps } from "../src/web/components/agent.card.tsx";
import type { AgentOps } from "../src/web/components/agent.ops.tsx";
import type { MarketByName } from "../src/web/lib/agents.facets.ts";

/** Ops that record each call as [op, ...args], so a test can see what a control asked for. */
export function recordOps(): { ops: AgentOps; calls: unknown[][] } {
  const calls: unknown[][] = [];
  const rec = (op: string) => (...args: unknown[]) => { calls.push([op, ...args]); };
  return { calls, ops: { setEnabled: rec("setEnabled"), duplicate: rec("duplicate"), askRemove: rec("askRemove"), askDisable: rec("askDisable"), askDivisions: rec("askDivisions"), applyRoster: rec("applyRoster") } };
}

/** Writable card props with no market state, no divisions and a no-op compare. */
export const cardProps = (row: AgentRow, market: MarketByName = new Map()): AgentCardProps => ({
  row, write: true, ops: recordOps().ops, market, divisions: [], compare: { on: false, full: false, toggle: () => {} },
});
