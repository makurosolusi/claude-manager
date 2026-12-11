import type { ToolDeps } from "../mcp/mcp.tools.ts";
import { toolError, toolOk, type McpTool } from "../mcp/mcp.server.ts";
import { sendFeedback } from "./feedback.send.ts";
import { BODY_MAX, FEEDBACK_KINDS, TITLE_MAX } from "./feedback.types.ts";

/** The `feedback_send` tool: a bug, idea or question about claude-manager itself, redacted and queued before any network call. */
export function feedbackTools(d: ToolDeps): McpTool[] {
  return [{
    name: "feedback_send",
    description: "Report a claude-manager bug, idea or question to its maintainers. Secrets, absolute paths and project names are removed before it is stored. Never include client code. Returns whether it was sent or is waiting in the queue.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { enum: [...FEEDBACK_KINDS] },
        title: { type: "string", maxLength: TITLE_MAX },
        body: { type: "string", maxLength: BODY_MAX },
      },
      required: ["kind", "title"],
    },
    async handler(args) {
      const kind = FEEDBACK_KINDS.find((k) => k === args.kind);
      const title = typeof args.title === "string" ? args.title.trim() : "";
      if (!kind || !title) return toolError(`kind must be one of ${FEEDBACK_KINDS.join(", ")} and title is required.`);
      try {
        const r = await sendFeedback({ kind, title, body: typeof args.body === "string" ? args.body : undefined, project: d.project });
        return toolOk(r.pending === 0 ? `Sent (${r.id}).` : `Saved (${r.id}); ${r.pending} waiting to be sent${r.hint ? ` (${r.hint})` : ""}.`);
      } catch (err) {
        return toolError(`feedback_send failed: ${err instanceof Error ? err.message : String(err)}. Nothing was stored.`);
      }
    },
  }];
}
