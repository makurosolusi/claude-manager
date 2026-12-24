// What the last view may keep in this browser (docs/plans/fast-dashboard.md D2, F5): names and numbers only. Both lists are
// allow-lists, so a new endpoint is not kept and a new text field is blanked until it is added here.

const PATHS: ReadonlySet<string> = new Set([
  "/api/projects", "/api/agents", "/api/agent-use", "/api/tiers", "/api/roles", "/api/overview", "/api/usage/teams",
  "/api/sessions/summary", "/api/market/installed",
]);

/** Query keys that only choose a window or an order. Anything else (a search, say) is text somebody typed. */
const QUERY: ReadonlySet<string> = new Set(["since", "range", "page", "pageSize", "tz", "hidden"]);

/** Fields whose text is a name, an id, a date or a fixed word. */
const TEXT: ReadonlySet<string> = new Set([
  "key", "day", "since", "name", "id", "session_id", "project", "path_display", "parent", "repo", "kind", "source", "status", "state",
  "scope", "path", "role", "agent", "main_agent", "project_cwd", "model", "models", "alias", "pin", "model_id", "env", "latest",
  "tier", "effort", "color", "icon", "skills", "tools", "disallowed_tools", "known_tools", "customized", "plugin", "ref", "version",
  "sha256", "etag", "display_name", "lifecycle", "sources", "manager", "last_ts", "first_ts", "created_at", "checked_at", "hired_at",
]);

/** Fields that hold a whole record with free text in it. */
const DROPPED: ReadonlySet<string> = new Set(["biggest"]);

export const mayKeep = (path: string): boolean => PATHS.has(path);

/** True when the whole URL may be stored: an allowed path with harmless query keys. */
export function mayKeepUrl(url: string): boolean {
  const at = url.indexOf("?");
  if (at < 0) return mayKeep(url);
  return mayKeep(url.slice(0, at)) && [...new URLSearchParams(url.slice(at + 1)).keys()].every((k) => QUERY.has(k));
}

/** `value` without any text the list above does not name: such a field becomes "", such a list item is left out. */
export function namesAndNumbers(value: unknown, field = ""): unknown {
  if (typeof value === "string") return TEXT.has(field) ? value : "";
  if (Array.isArray(value)) return value.filter((v) => typeof v !== "string" || TEXT.has(field)).map((v) => namesAndNumbers(v, field));
  if (value === null || typeof value !== "object") return value;
  // `tiers` is either a list of records or a map from tier to model name.
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, DROPPED.has(k) ? null : namesAndNumbers(v, field === "tiers" ? "model" : k)]));
}
