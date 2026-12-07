import type { AgentRow } from "../src/server/agents.types.ts";
import type { AgentCardProps } from "../src/web/components/agent.card.tsx";
import type { AgentOps } from "../src/web/components/agent.ops.tsx";
import type { MarketByName } from "../src/web/lib/agents.facets.ts";

/** Ops that record each call as [op, ...args], so a test can see what a control asked for. */
export function recordOps(): { ops: AgentOps; calls: unknown[][] } {
  const calls: unknown[][] = [];
  const rec = (op: string) => (...args: unknown[]) => { calls.push([op, ...args]); };
  return { calls, ops: { setEnabled: rec("setEnabled"), duplicate: rec("duplicate"), askRemove: rec("askRemove"), askDisable: rec("askDisable"), askDivisions: rec("askDivisions"), exportAgent: rec("exportAgent"), applyRoster: rec("applyRoster") } };
}

/** Writable card props with no market state, no divisions and a no-op compare. */
export const cardProps = (row: AgentRow, market: MarketByName = new Map()): AgentCardProps => ({
  row, write: true, ops: recordOps().ops, market, divisions: [], compare: { on: false, full: false, toggle: () => {} },
});

// Agents shared by the owner and card tests (test-only).
export const usage = { requests: 0, cost_usd: 0, unpriced: 0, last_ts: null, rerouted_pct: null };
export const mk = (o: Partial<AgentRow> & { name: string }): AgentRow => ({
  default_changed: false, kind: "external", source: null, status: "enabled", description: "Does things", color: null, tier: null, pin: null, alias: null, model_id: null,
  tools: null, disallowed_tools: null, scopes: [], main_agent: false, usage, customized: [], ...o,
});
export const installed: AgentRow["scopes"] = [{ scope: "user", path: "/u/a.md", state: "installed" }];
export const cost = (cost_usd: number, unpriced = 0) => ({ ...usage, requests: 4, cost_usd, unpriced });
export const preset = mk({ name: "coder", kind: "preset", tier: "work", alias: "sonnet", model_id: "claude-sonnet-5-5", scopes: installed, usage: cost(5) });
export const custom = mk({ name: "ui-ux", kind: "custom", tier: "work", scopes: installed });
export const builtin = mk({ name: "general-purpose", source: "builtin", usage: cost(98) });
export const plugin = mk({ name: "acme:lint", source: "plugin", origin: { plugin: "acme", path: "/p/lint.md" } });
export const pluginGone = mk({ name: "old:lint", source: "plugin" });
export const project = mk({ name: "cart", source: "file", origin: { project: "shop", path: "/w/shop/.claude/agents/cart.md" } });
export const own = mk({ name: "mine", source: "file", origin: { path: "/h/.claude/agents/mine.md" } });
export const ghost = mk({ name: "ghost", source: "unknown", description: null });
export const all = [preset, custom, builtin, plugin, pluginGone, project, own, ghost];
