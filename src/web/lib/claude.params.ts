import { settingsHref } from "./settings.routes.ts";

/** Tabs of the Claude page, in display order; ids stay stable so old links open the same tab. */
export const CLAUDE_TABS = [
  { id: "settings", label: "Settings" },
  { id: "memory", label: "CLAUDE.md" },
  { id: "skills", label: "Skills" },
  { id: "commands", label: "Commands" },
  { id: "plugins", label: "Plugins" },
  { id: "mcp", label: "MCP" },
  { id: "hooks", label: "Hooks" },
] as const;

export type ClaudeTab = (typeof CLAUDE_TABS)[number]["id"];

/** The tab named by `?tab=`; anything unknown opens Settings. */
export const parseTab = (v: string | null): ClaudeTab => CLAUDE_TABS.find((t) => t.id === v)?.id ?? "settings";

/** The project cwd named by `?project=`, or undefined for "User (all projects)". */
export const parseProject = (v: string | null): string | undefined => v || undefined;

/** The search text named by `?q=`, trimmed; "" when absent. */
export const parseQuery = (v: string | null): string => (v ?? "").trim();

/** Hash link to a tab of Settings › Claude Code; the default tab, an empty project and an empty search are left out of the URL. */
export const claudeHref = (tab: ClaudeTab, project?: string, q?: string): string =>
  settingsHref("claude-code", { tab: tab === "settings" ? undefined : tab, project, q: q?.trim() || undefined });

/** True when every word of `q` appears (case-insensitive) in one of `texts`; an empty `q` matches everything. */
export function matchesQuery(q: string, ...texts: (string | null | undefined)[]): boolean {
  const hay = texts.filter(Boolean).join(" ").toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}
