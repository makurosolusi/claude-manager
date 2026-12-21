// Claude settings page (v0.8.0) data model, PLAN/17 §3. Shared with the web bundle, so no node imports.

/** Where a Claude Code setting comes from, highest precedence first: managed, local, project, user. */
export type ClaudeScope = "managed" | "user" | "project" | "local";
/** A scope the dashboard may write to; managed settings are never written. */
export type WritableScope = Exclude<ClaudeScope, "managed">;
/** What every masked value is replaced with before it reaches the browser. */
export const MASKED = "[masked]";
/** A project the page may show: a manager cwd or a recent ingest cwd. */
export interface ClaudeProject { cwd: string; path_display: string; name: string; manager: boolean; root: string /* git root or cwd */ }
/** One settings file as read from disk, with its masked parse. */
export interface SettingsSource { scope: ClaudeScope; path: string; exists: boolean; etag: string /* sha256 of raw text, "none" when missing */;
  error: string | null; readOnly: boolean; raw: unknown /* parsed and masked; null on error */ }
/** One effective key after the merge, with the scopes it overrides. */
export interface EffectiveKey { key: string /* dot path */; value: unknown /* masked */; source: ClaudeScope | null /* null: unset */;
  overridden: { scope: ClaudeScope; value: unknown }[]; editable: EditableKind | null; lockedBy: "managed" | "claude-manager" | null;
  /** Why the page can't edit it; set on the server when `editable` is null and nothing locks it. */ why?: string }
/** How an allowlisted key is edited in the UI and validated on the server. */
export type EditableKind = { type: "bool" } | { type: "enum"; values: string[] } | { type: "string"; max: number } | { type: "int"; min: number; max: number }
  /** A list of strings (rules, directories, model names). */
  | { type: "list" }
  /** Any other JSON value, edited as validated JSON text. */
  | { type: "json" }
  /** Write-only env value: set or removed from the UI, and its value is never returned. */
  | { type: "env" };
/** GET/PATCH /api/claude/settings answer. */
export interface SettingsView { project: string | null; sources: SettingsSource[]; effective: EffectiveKey[]; warnings: string[];
  /** ETag of the exact file the server writes per scope; `sources` may list a read-only legacy file first. */
  writableEtags?: Partial<Record<WritableScope, string>> }
/** A markdown file Claude Code loads: skill, command, CLAUDE.md, rule, import or memory. */
export interface MdEntry { id: string /* sha256(path).slice(0,16) */; kind: "skill" | "command" | "claude-md" | "rule" | "import" | "memory";
  name: string; scope: ClaudeScope | "plugin" | "ancestor"; plugin?: string; path_display: string; bytes: number;
  lines: number /* 0 when missing, empty or too large to read */; description: string | null; flags: string[]; override?: string; editable: boolean; depth?: number }
/** One MCP server as configured (never connected to), with masked target, env and headers. */
export interface McpServer { name: string; scope: "local" | "project" | "user" | "plugin"; transport: "stdio" | "http" | "sse" | "ws";
  target: string /* masked command+args or url */; env: Record<string, string>; headers: Record<string, string>;
  status: "configured" | "disabled" | "pending-approval" | "rejected" | "shadowed"; toggle: boolean /* project .mcp.json only */ }
/** Why a server row has no approve/reject switch, or null when it has one (project `.mcp.json` servers only). */
export function mcpWhyReadOnly(s: Pick<McpServer, "name" | "scope" | "status">): string | null {
  if (s.scope === "project") return s.status === "shadowed" ? "A server with the same name in a higher scope wins; change that one." : null;
  if (s.scope === "plugin") return "Comes from a plugin; turn the plugin off on the Plugins tab.";
  return `Remove it with \`claude mcp remove ${s.name.replace(/[^\w.:@-]/g, "")}\`, or manage it with /mcp in a session.`;
}
/** GET/PUT /api/claude/mcp answer; `warnings` name a config file that was too large or didn't parse, so an empty list isn't mistaken for "none configured". */
export interface McpView { servers: McpServer[]; etag: string; warnings: string[] }
/** One hook entry; `group` and `index` locate it in `hooks.<event>` of its file. */
export interface HookRow { event: string; matcher: string | null; type: string; summary: string /* masked command, url or tool */; detail: string /* full masked command, up to 4 KB */;
  scope: ClaudeScope | "plugin"; plugin?: string; group: number; index: number; ours: boolean; removable: boolean }
/** One installed plugin from `claude plugin list --json`. */
export interface PluginRow { id: string; version: string; scope: string; enabled: boolean; errors: string[]; notes: string[]; mcp: string[]; projectPath: string | null }
/** GET /api/claude/plugins answer. */
export interface PluginsView { cli: "ok" | "missing" | "failed"; installed: PluginRow[]; available: { id: string; marketplace: string; description: string | null; version: string | null }[];
  marketplaces: { name: string; source: unknown /* masked */ }[]; cachedAt: string | null }
/** One text file for the side panel or editor; `masked` files are never editable. */
export interface FileView { id: string; text: string; etag: string; editable: boolean; masked: boolean; reason: string | null }
