/** What a tool can do at most: look, change things here, send something out, or do what cannot be undone. */
export type Reach = "reads" | "changes" | "sends" | "permanent";

export const TOOL_GROUPS = ["chat", "tasks", "memory", "files", "commands", "web", "communication", "team", "schedule", "protection", "devices", "voice", "skills", "other"] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

export type ToolOrigin = "claude-code" | "cm" | "mcp" | "skill";
export interface ToolWords { en: string; id: string }

/** One tool as the registry describes it; `name` is what the agent calls. */
export interface ToolEntry { name: string; origin: "claude-code" | "cm"; group: ToolGroup; does: ToolWords; reach: Reach[] }

/** One row of `GET /api/tools`. `does` and `reach` are null for a tool nobody described yet. */
export interface ToolRow {
  name: string;
  origin: ToolOrigin;
  /** The MCP server it comes from, for origin "mcp". */
  server?: string;
  group: ToolGroup;
  does: ToolWords | null;
  reach: Reach[] | null;
  roles: { name: string; access: "yes" | "ask" | "no" }[];
  /** The very text the agent is given about the tool, and the names of its inputs, when we know them. */
  told?: string;
  inputs?: string[];
  isNew: boolean;
}

/** One row of `GET /api/tools/use`: real use, from the recorded calls. */
export interface ToolUse {
  name: string;
  total: number;
  last30: number;
  lastAt: string;
  byAgent: { name: string; n: number }[];
  byProject: { name: string; n: number }[];
}
export interface ToolUseReply { since: string | null; tools: ToolUse[] }

/** `GET /api/tools/recent?name=`: the last calls of one tool, newest first (20 at most). */
export interface ToolCall { at: string; agent: string; project: string; session: string }
