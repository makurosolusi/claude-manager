import { toolError, toolOk, type McpTool } from "./mcp.server.ts";

/** The `guide` tool: the same text as `claude-manager guide`. The guide loads on first use: the server starts light. */
export function guideTool(d: { managerId: string; project?: string }): McpTool {
  return {
    name: "guide",
    description:
      "Who you are here, your workers and agents, the current state, what you can do yourself, and the correct syntax of any claude-manager command. " +
      "Call it before you suggest or run a claude-manager command, and use exactly its syntax.",
    inputSchema: { type: "object", properties: { topic: { type: "string", maxLength: 80, description: "a topic or command, e.g. grants, blocked, sleep, \"workers status\"; omit for the overview" } } },
    async handler(args) {
      try {
        const words = typeof args.topic === "string" ? args.topic.trim().split(/\s+/).filter(Boolean) : [];
        const { guide } = await import("../guide/guide.service.ts");
        return toolOk((await guide(words, { host: d.managerId, cwd: d.project })).text);
      } catch (err) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  };
}
