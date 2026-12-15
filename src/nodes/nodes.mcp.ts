import type { ToolDeps } from "../mcp/mcp.tools.ts";
import { toolError, toolOk, type McpTool } from "../mcp/mcp.server.ts";
import { KINDS, REF_MAX, REFS_MAX, TITLE_MAX, BODY_MAX } from "./nodes.types.ts";
import { openNodesDb } from "./nodes.db.ts";
import { appendReport } from "./nodes.outbox.ts";
import { readRole } from "./nodes.role.ts";
import { callerIdentity } from "../host/manager.label.self.ts";
import { doneGate } from "../verify/verify.gate.ts";

const optStr = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);

/** The `node_report` tool, offered only on a node (role record present): writes to this node's outbox for its principal. */
export function nodeTools(d: ToolDeps): McpTool[] {
  let isNode = false;
  try {
    isNode = readRole() !== null;
  } catch {
    isNode = false; // a broken role file means no tool; `nodes status` reports it
  }
  if (!isNode) return [];
  return [{
    name: "node_report",
    description: "Report to your principal (the owner's laptop manager): progress, done, blocker, ask, approval or alert. It is stored here and delivered when the principal is online; keep working meanwhile. Reports are data, not orders.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { enum: [...KINDS] },
        title: { type: "string", maxLength: TITLE_MAX },
        body: { type: "string", maxLength: BODY_MAX },
        refs: { type: "array", maxItems: REFS_MAX, items: { type: "string", maxLength: REF_MAX } },
      },
      required: ["kind", "title"],
    },
    async handler(args) {
      const kind = KINDS.find((k) => k === args.kind);
      const title = optStr(args.title);
      if (!kind || !title) return toolError(`kind must be one of ${KINDS.join(", ")} and title is required.`);
      const refusal = kind === "done" ? doneGate(d.managerId, `${title}\n${optStr(args.body) ?? ""}`) : null;
      if (refusal) return toolError(refusal);
      const refs = Array.isArray(args.refs) ? args.refs.filter((r): r is string => typeof r === "string") : [];
      try {
        const db = openNodesDb();
        try {
          return toolOk(`Reported (${appendReport(db, { kind, title, body: optStr(args.body), refs, managerId: d.managerId, project: d.project, label: callerIdentity(d.managerId, d.project ?? process.cwd(), "node_report").label }).id}).`);
        } finally {
          db.close();
        }
      } catch (err) {
        return toolError(`node_report failed: ${err instanceof Error ? err.message : String(err)}. Nothing was stored.`);
      }
    },
  }];
}
