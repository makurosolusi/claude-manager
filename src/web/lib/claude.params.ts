import { hashHref } from "./hash.route.ts";

/** Tabs of the Claude page, in display order. */
export const CLAUDE_TABS = [
  { id: "settings", label: "Settings" },
  { id: "skills", label: "Skills" },
  { id: "plugins", label: "Plugins" },
  { id: "commands", label: "Commands" },
  { id: "mcp", label: "MCP" },
  { id: "hooks", label: "Hooks" },
  { id: "memory", label: "CLAUDE.md" },
] as const;

export type ClaudeTab = (typeof CLAUDE_TABS)[number]["id"];

/** The tab named by `?tab=`; anything unknown opens Settings. */
export const parseTab = (v: string | null): ClaudeTab => CLAUDE_TABS.find((t) => t.id === v)?.id ?? "settings";

/** The project cwd named by `?project=`, or undefined for "All projects (user)". */
export const parseProject = (v: string | null): string | undefined => v || undefined;

/** Hash link to a tab of the Claude page; the default tab and an empty project are left out of the URL. */
export const claudeHref = (tab: ClaudeTab, project?: string): string => hashHref("/claude", { tab: tab === "settings" ? undefined : tab, project });
