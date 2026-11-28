export interface BuiltinAgentInfo {
  description: string;
  model: "opus" | "sonnet" | "haiku" | "inherit";
  tools: "read-only" | "all" | null;
  /** Tier the cm-smart mod runs this built-in on in manager sessions (`auto` routing, no model on the call); mirrors ROUTED in src/mod/register.js. */
  managerRoute?: "work" | "basic";
}

/** Claude Code's built-in subagents. Source: https://code.claude.com/docs/en/sub-agents (verified 2026-11-28). */
export const BUILTIN_AGENT_INFO: Record<string, BuiltinAgentInfo> = {
  Explore: { description: "Fast, read-only agent for searching and analyzing codebases: file discovery, code search, exploration. Inherits the manager's model (in manager sessions with auto routing, claude-manager runs it on the basic tier).", model: "inherit", tools: "read-only", managerRoute: "basic" },
  Plan: { description: "Research agent used in plan mode to gather context before presenting a plan.", model: "inherit", tools: "read-only" },
  "general-purpose": { description: "Capable agent for complex, multi-step tasks that need both exploration and action.", model: "inherit", tools: "all", managerRoute: "work" },
  claude: { description: "Catch-all when a task doesn't fit a specialized agent.", model: "inherit", tools: "all" },
  "statusline-setup": { description: "Configures the status line when you run /statusline.", model: "sonnet", tools: null },
  "claude-code-guide": { description: "Answers questions about Claude Code features.", model: "haiku", tools: null },
  "web-fetch": { description: "Reads a web page for the session (falls back to the conversation's model when Haiku is unavailable).", model: "haiku", tools: null },
};
