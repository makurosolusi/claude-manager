import { appendDecision, DECISIONS, PROVENANCE_MAX, RISKS, REASON_MAX, REASON_MIN, SUMMARY_MAX } from "../policy/decisions.log.ts";
import { recordGrant } from "../policy/policy.grant.ts";
import { toolError, toolOk, type McpTool } from "./mcp.server.ts";
import type { ToolDeps } from "./mcp.tools.ts";

// The manager's decision log over MCP: `grant_worker` records each grant (mcp.tools.ts calls `recordAfterGrant`), and
// `record_decision` records the other outcomes. Both write the append-only log (policy/decisions.log.ts).

export const RISK_CHECK_SCHEMA = {
  type: "object",
  description: "Your check of the action before deciding.",
  properties: {
    reversible: { type: "boolean" },
    outsideProject: { type: "boolean", description: "touches files outside the project" },
    touchesSecrets: { type: "boolean" },
    risk: { enum: [...RISKS] },
    note: { type: "string", maxLength: SUMMARY_MAX },
  },
  required: ["reversible", "outsideProject", "touchesSecrets", "risk"],
};
export const SUMMARY_SCHEMA = { type: "string", maxLength: SUMMARY_MAX, description: "what the worker wanted to run, in a line (no secrets)" };
const NOT_GRANTED = DECISIONS.filter((x) => x !== "granted");

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const base = (d: ToolDeps, args: Record<string, unknown>) => ({
  project: d.project ?? process.cwd(), managerId: d.managerId, summary: args.summary, reason: args.reason, riskCheck: args.riskCheck,
});

/** Appends the `granted` record after a grant went through; a failed append is said in the reply, the grant stands. */
export function recordAfterGrant(
  d: ToolDeps, g: { worker: string; args: Record<string, unknown>; caps: unknown[]; ttlMin: unknown; overlayIds: string[] }, granted: string,
): string {
  const { project, managerId, summary, reason, riskCheck } = base(d, g.args);
  return recordGrant({ project, managerId }, { ...g, summary, reason, riskCheck }, granted);
}

/** `record_decision`: a decline, a step done yourself, or an escalation, with the reason and risk check. */
export function decisionTool(d: ToolDeps): McpTool {
  return {
    name: "record_decision",
    description:
      "Record a decision on a worker's permission need that was not a grant: declined, did-it-myself or escalated-to-owner. " +
      "Check what the command does, whether it fits the brief, is reversible, touches files outside the project or secrets, then record it with the reason. Grants are recorded by grant_worker.",
    inputSchema: {
      type: "object",
      properties: {
        worker: { type: "string", description: "worker type, e.g. coder" },
        decision: { enum: NOT_GRANTED },
        reason: { type: "string", minLength: REASON_MIN, maxLength: REASON_MAX },
        riskCheck: RISK_CHECK_SCHEMA,
        summary: SUMMARY_SCHEMA,
        by: { type: "string", maxLength: PROVENANCE_MAX, description: "who established the claim: me, worker:<type>/<model> or unverified" },
        ver: { type: "string", maxLength: PROVENANCE_MAX, description: "the report id (r-…) the decision rests on" },
      },
      required: ["worker", "decision", "reason", "riskCheck"],
    },
    async handler(args) {
      if (args.decision === "granted") return toolError("use grant_worker to grant; it records the grant itself.");
      try {
        const rec = appendDecision({ ...base(d, args), worker: args.worker, decision: args.decision, by: args.by, ver: args.ver });
        return toolOk(`Recorded: ${rec.decision} for ${rec.worker} (${rec.id}).`);
      } catch (err) {
        return toolError(`record_decision failed: ${msg(err)}. Nothing was recorded.`);
      }
    },
  };
}
