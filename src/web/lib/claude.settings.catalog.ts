// Known Claude Code settings keys with a label, a group, one line of help, and the type, allowed values and default the page
// edits them with (from src/claude/settings.schema.ts; docs: https://code.claude.com/docs/en/settings-reference.md, formerly
// https://docs.claude.com/en/docs/claude-code/settings). Unknown keys land in "Other" and are edited as JSON.
import { defaultText, SETTING_SPECS, type SettingSpec } from "../../claude/settings.schema.ts";

export const SETTING_GROUPS = [
  "Model and output", "Permissions", "Memory and context", "Interface", "Hooks and automation", "Environment", "Plugins and MCP", "Other",
] as const;
export type SettingGroup = (typeof SETTING_GROUPS)[number];

interface Labels { label: string; group: SettingGroup; description: string }
export interface CatalogEntry extends Labels, SettingSpec {}

const e = (group: SettingGroup, label: string, description: string): Labels => ({ group, label, description });
const MODEL = "Model and output", PERM = "Permissions", MEM = "Memory and context", UI = "Interface", HOOK = "Hooks and automation", ENV = "Environment", EXT = "Plugins and MCP";

/** Dot path -> labels. A key not listed here takes its nearest listed parent's group (`hooks.PreToolUse` -> hooks). */
const LABELS: Readonly<Record<string, Labels>> = {
  model: e(MODEL, "Model", "Model Claude Code starts with."),
  effortLevel: e(MODEL, "Effort level", "How much reasoning effort the model spends by default."),
  outputStyle: e(MODEL, "Output style", "Output style applied to replies."),
  language: e(MODEL, "Response language", "Language Claude replies in."),
  alwaysThinkingEnabled: e(MODEL, "Extended thinking", "Turn on extended thinking for every request."),
  fallbackModel: e(MODEL, "Fallback model", "Model used when the main one is overloaded."),
  availableModels: e(MODEL, "Available models", "Models offered in the model picker."),
  includeCoAuthoredBy: e(MODEL, "Co-authored-by line", "Deprecated: add a Claude co-author line to commits and pull requests."),
  "attribution.commit": e(MODEL, "Commit attribution", "Text added to commit messages."),
  "attribution.pr": e(MODEL, "Pull request attribution", "Text added to pull request descriptions."),
  permissions: e(PERM, "Permissions", "Tool permission rules."),
  "permissions.allow": e(PERM, "Allowed tools", "Tool rules that run without asking."),
  "permissions.deny": e(PERM, "Denied tools", "Tool rules that are always refused."),
  "permissions.ask": e(PERM, "Ask first", "Tool rules that always ask before running."),
  "permissions.defaultMode": e(PERM, "Default permission mode", "Permission mode a session starts in."),
  "permissions.additionalDirectories": e(PERM, "Extra directories", "Directories outside the project Claude may work in."),
  autoMode: e(PERM, "Auto mode", "Rules for running without prompts."),
  sandbox: e(PERM, "Sandbox", "Sandboxing for shell commands."),
  "sandbox.enabled": e(PERM, "Sandbox shell commands", "Run shell commands inside the sandbox (macOS, Linux, WSL2)."),
  "sandbox.autoAllowBashIfSandboxed": e(PERM, "Auto-allow sandboxed commands", "Run sandboxed shell commands without asking."),
  "sandbox.excludedCommands": e(PERM, "Commands outside the sandbox", "Command patterns that run outside the sandbox."),
  skipDangerousModePermissionPrompt: e(PERM, "Skip bypass-mode warning", "Skip the confirmation before bypassPermissions mode."),
  autoMemoryEnabled: e(MEM, "Auto memory", "Let Claude save memories on its own."),
  respectGitignore: e(MEM, "Respect .gitignore", "Leave git-ignored files out of file search."),
  autoUpdatesChannel: e("Other", "Update channel", "Release channel Claude Code updates from: latest, or stable (about a week behind)."),
  cleanupPeriodDays: e(MEM, "Keep transcripts (days)", "How long session transcripts are kept."),
  claudeMdExcludes: e(MEM, "CLAUDE.md excludes", "CLAUDE.md files that are never loaded."),
  theme: e(UI, "Theme", "Color theme of the terminal interface."),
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

/** Dot path -> entry: the labels plus the schema's type, options, suggestions, default and range. */
export const SETTINGS_CATALOG: Readonly<Record<string, CatalogEntry>> = Object.fromEntries(
  Object.entries(LABELS).map(([key, labels]) => [key, { ...labels, ...SETTING_SPECS[key]! }]),
);

/** Labels for keys the page shows but has no spec of their own (leaves of a JSON parent, claude-manager's env vars). */
const LEAF_LABELS: Readonly<Record<string, string>> = {
  "statusLine.command": "Status line command",
  "statusLine.refreshInterval": "Status line refresh (seconds)",
  "statusLine.type": "Status line type",
  "env.ANTHROPIC_DEFAULT_OPUS_MODEL": "Model for Opus",
  "env.ANTHROPIC_DEFAULT_SONNET_MODEL": "Model for Sonnet",
  "env.ANTHROPIC_DEFAULT_HAIKU_MODEL": "Model for Haiku",
};

const labelAt = (key: string): string | undefined => LEAF_LABELS[key] ?? SETTINGS_CATALOG[key]?.label;
/** "refreshInterval" -> "refresh interval". */
const words = (part: string): string => part.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();

/**
 * Human name of a key: its label, else the nearest labelled parent and the rest in words ("Status line · refresh interval").
 * An env var without a label keeps its own name.
 */
export function settingLabel(key: string): string {
  if (LEAF_LABELS[key]) return LEAF_LABELS[key];
  if (key.startsWith("env.")) return key.slice(4);
  const parts = key.split(".");
  for (let i = parts.length; i > 0; i--) {
    const label = labelAt(parts.slice(0, i).join("."));
    if (label) return [label, ...parts.slice(i).map(words)].join(" · ");
  }
  const text = parts.map(words).join(" · ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "Default: X" line for a spec. */
export const defaultLine = (spec: Pick<SettingSpec, "default" | "defaultNote">): string => `Default: ${defaultText(spec)}`;

/** The default in plain words for a row: "Default: X", "If not set: <note>", or null when the docs give nothing to say. */
export function defaultHint(spec: Pick<SettingSpec, "default" | "defaultNote">): string | null {
  if (spec.default !== null) return defaultLine(spec);
  return spec.defaultNote ? `If not set: ${spec.defaultNote}` : null;
}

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
