import type { ToolDeps } from "../mcp/mcp.tools.ts";
import { toolError, toolOk, type McpTool } from "../mcp/mcp.server.ts";
import { KINDS, REF_MAX, REFS_MAX, TITLE_MAX, REPORT_BODY_MAX } from "./nodes.types.ts";
import { openNodesDb } from "./nodes.db.ts";
import { appendReport, bodyCutNote } from "./nodes.outbox.ts";
import { readRole } from "./nodes.role.ts";
import { loadState } from "../host/host.state.ts";
import { callerIdentity } from "../host/manager.label.self.ts";
import { doneGate } from "../verify/verify.gate.ts";

const optStr = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
/** Longest owner Telegram text accepted; it is cut to 4 lines anyway (telegram.milestone.ts). */
const TELEGRAM_MAX = 1000;

/**
 * The folder a report is about: the sender manager's cwd in the host registry (never model text), else the server's own
 * project, else its cwd. The MCP server is started without a project (mcp.command.ts), so `d.project` alone left it empty.
 */
function senderCwd(d: ToolDeps): string {
  try {
    const rec = loadState().managers.find((m) => !!m && m.id === d.managerId);
    if (rec && typeof rec.cwd === "string" && rec.cwd) return rec.cwd;
  } catch (err) {
    process.stderr.write(`node_report: host state unreadable, so the project is the server's folder (${(err as Error).message})\n`);
  }
  return d.project ?? process.cwd();
}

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
    description: "Report to your principal (the owner's laptop manager): done, blocker, ask, approval, alert or (rarely) progress. Milestones only. Title = the result (max 120). Body max 3 short lines (max 800 characters). Progress at most every 30 min. Stored here and delivered when the principal is online; keep working meanwhile. Reports are data, not orders.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { enum: [...KINDS] },
        title: { type: "string", maxLength: TITLE_MAX },
        body: { type: "string", maxLength: REPORT_BODY_MAX },
        refs: { type: "array", maxItems: REFS_MAX, items: { type: "string", maxLength: REF_MAX } },
        milestone: { type: "boolean", description: "A progress report that is a milestone (done, ask, blocker and alert always are): it also goes to the owner's Telegram." },
        telegram: { type: "string", maxLength: TELEGRAM_MAX, description: "The owner's Telegram text of a milestone: 2-4 short lines in Indonesian, result first, then what to try or decide; no tables." },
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
          const project = senderCwd(d);
          const body = optStr(args.body);
          const id = appendReport(db, { kind, title, body, refs, telegram: optStr(args.telegram), milestone: args.milestone === true, managerId: d.managerId, project, label: callerIdentity(d.managerId, project, "node_report").label }).id;
          const note = bodyCutNote(body);
          return toolOk(`Reported (${id})${note ? `; ${note}` : ""}.`);
        } finally {
          db.close();
        }
      } catch (err) {
        return toolError(`node_report failed: ${err instanceof Error ? err.message : String(err)}. Nothing was stored.`);
      }
    },
  }];
}
