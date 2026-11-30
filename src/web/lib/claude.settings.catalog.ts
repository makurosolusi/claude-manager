// Known Claude Code settings keys with a label, a group and one line of help. Unknown keys land in "Other".

export const SETTING_GROUPS = [
  "Model and output", "Permissions", "Memory and context", "Interface", "Hooks and automation", "Environment", "Plugins and MCP", "Other",
] as const;
export type SettingGroup = (typeof SETTING_GROUPS)[number];

export interface CatalogEntry { label: string; group: SettingGroup; description: string }

const e = (group: SettingGroup, label: string, description: string): CatalogEntry => ({ group, label, description });
const MODEL = "Model and output", PERM = "Permissions", MEM = "Memory and context", UI = "Interface", HOOK = "Hooks and automation", ENV = "Environment", EXT = "Plugins and MCP";

/** Dot path -> entry. A key not listed here takes its nearest listed parent's group (`hooks.PreToolUse` -> hooks). */
export const SETTINGS_CATALOG: Readonly<Record<string, CatalogEntry>> = {
  model: e(MODEL, "Model", "Model Claude Code starts with."),
  effortLevel: e(MODEL, "Effort level", "How much reasoning effort the model spends by default."),
  outputStyle: e(MODEL, "Output style", "Output style applied to replies."),
  language: e(MODEL, "Response language", "Language Claude replies in."),
  alwaysThinkingEnabled: e(MODEL, "Extended thinking", "Turn on extended thinking for every request."),
  fallbackModel: e(MODEL, "Fallback model", "Model used when the main one is overloaded."),
  availableModels: e(MODEL, "Available models", "Models offered in the model picker."),
  includeCoAuthoredBy: e(MODEL, "Co-authored-by line", "Add a Claude co-author line to commits and pull requests."),
  permissions: e(PERM, "Permissions", "Tool permission rules."),
  "permissions.allow": e(PERM, "Allowed tools", "Tool rules that run without asking."),
  "permissions.deny": e(PERM, "Denied tools", "Tool rules that are always refused."),
  "permissions.ask": e(PERM, "Ask first", "Tool rules that always ask before running."),
  "permissions.defaultMode": e(PERM, "Default permission mode", "Permission mode a session starts in."),
  "permissions.additionalDirectories": e(PERM, "Extra directories", "Directories outside the project Claude may work in."),
  autoMode: e(PERM, "Auto mode", "Rules for running without prompts."),
  sandbox: e(PERM, "Sandbox", "Sandboxing for shell commands."),
  autoMemoryEnabled: e(MEM, "Auto memory", "Let Claude save memories on its own."),
  respectGitignore: e(MEM, "Respect .gitignore", "Leave git-ignored files out of file search."),
  cleanupPeriodDays: e(MEM, "Keep transcripts (days)", "How long session transcripts are kept."),
  claudeMdExcludes: e(MEM, "CLAUDE.md excludes", "CLAUDE.md files that are never loaded."),
  spinnerTipsEnabled: e(UI, "Spinner tips", "Show tips while Claude works."),
  prefersReducedMotion: e(UI, "Reduced motion", "Fewer animations in the terminal."),
  statusLine: e(UI, "Status line", "Custom status line command."),
  spinnerVerbs: e(UI, "Spinner verbs", "Words shown on the spinner."),
  companyAnnouncements: e(UI, "Announcements", "Messages shown at startup."),
  hooks: e(HOOK, "Hooks", "Commands that run on session events."),
  disableAllHooks: e(HOOK, "Disable all hooks", "Turn every hook off."),
  env: e(ENV, "Environment variables", "Variables set for every session."),
  apiKeyHelper: e(ENV, "API key helper", "Script that prints the API key."),
  awsAuthRefresh: e(ENV, "AWS auth refresh", "Command that refreshes AWS credentials."),
  otelHeadersHelper: e(ENV, "Telemetry headers helper", "Script that prints OpenTelemetry headers."),
  enabledPlugins: e(EXT, "Enabled plugins", "Plugins turned on or off."),
  extraKnownMarketplaces: e(EXT, "Extra marketplaces", "Plugin marketplaces added by this file."),
  enableAllProjectMcpServers: e(EXT, "Trust project MCP servers", "Approve every server in the project's .mcp.json."),
  enabledMcpjsonServers: e(EXT, "Approved MCP servers", "Servers from .mcp.json that are approved."),
  disabledMcpjsonServers: e(EXT, "Rejected MCP servers", "Servers from .mcp.json that are rejected."),
};

/** The catalog entry for `key` (or its nearest listed parent, keeping the parent's group); null when unknown. */
export function catalogEntry(key: string): (CatalogEntry & { exact: boolean }) | null {
  const parts = key.split(".");
  for (let i = parts.length; i > 0; i--) {
    const hit = SETTINGS_CATALOG[parts.slice(0, i).join(".")];
    if (hit) return { ...hit, exact: i === parts.length };
  }
  return null;
}

/** Group of `key`; unknown keys are "Other". */
export const groupOf = (key: string): SettingGroup => catalogEntry(key)?.group ?? "Other";

/** `items` bucketed by group in SETTING_GROUPS order; every group is present (maybe empty), input order kept inside. */
export function groupSettings<T extends { key: string }>(items: T[]): { group: SettingGroup; items: T[] }[] {
  return SETTING_GROUPS.map((group) => ({ group, items: items.filter((i) => groupOf(i.key) === group) }));
}
