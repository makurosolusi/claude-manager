// What the last view may keep in this browser (docs/plans/fast-dashboard.md D2, F5): names and numbers only. Both lists are
// allow-lists, so a new endpoint is not kept and a new text field is blanked until it is added here.
import type { ManagerRow, ManagersList } from "../../server/managers.types.ts";
import type { SidebarDoc } from "../../server/workspace.sidebar.types.ts";
import { emptySidebar } from "./workspace.sidebar.ops.ts";

// Not divisions (an old roster can start a wrong copy) and not whatsnew (an old answer repeats its toast).
const PATHS: ReadonlySet<string> = new Set([
  "/api/projects", "/api/agents", "/api/agent-use", "/api/tiers", "/api/roles", "/api/overview", "/api/usage/teams",
  "/api/sessions/summary", "/api/market/installed", "/api/workspace/roots", "/api/workspace/sidebar", "/api/managers",
]);

/** Says which chats exist and where they run: kept only when the reader is this computer itself. */
const THIS_COMPUTER_ONLY = "/api/managers";

// No chat name, call name, title or label: an ssh tunnel on the dashboard's own port looks exactly like this computer, so none is
// kept at all.
const ROW = [
  "id", "cwd", "projectKey", "brainKey", "agent", "mode", "pinned", "createdAt", "lastEventAt", "sessionId", "central",
  "workspace", "animal", "division", "model",
] as const satisfies readonly (keyof ManagerRow)[];

const pick = <T,>(from: T, fields: readonly (keyof T)[]) => Object.fromEntries(fields.flatMap((f) => (from[f] === undefined ? [] : [[f, from[f]]])));

const strings = (from: unknown, ...fields: string[]) => fields.every((f) => typeof (from as Record<string, unknown> | null)?.[f] === "string");
const kindOf = (v: unknown) => (Array.isArray(v) ? "array" : v === null ? "null" : typeof v);

/**
 * Answers the Workspace draws from directly: kept only in the shape it can draw, by their own field list. A row from memory
 * says nothing about what it does now: it reads as idle.
 */
const SHAPES: Record<string, (data: unknown) => unknown> = {
  "/api/workspace/roots": (data) => {
    const { roots } = data as { roots?: unknown };
    return Array.isArray(roots) && roots.every((r) => strings(r, "id", "name", "path_display")) ? namesAndNumbers(data) : undefined;
  },
  "/api/managers": (data) => {
    const { managers, max } = data as Partial<ManagersList>;
    if (!Array.isArray(managers) || !managers.every((m) => strings(m, "id", "cwd"))) return undefined;
    const neutral = { status: "waiting", pid: null, exit: null, transcriptPath: null, restarts: [] };
    return { managers: managers.map((m) => ({ ...pick(m, ROW), ...neutral })), others: [], max };
  },
  // Without the etag: nothing is ever written against a document from memory.
  "/api/workspace/sidebar": (data) => {
    const { doc } = data as { doc?: SidebarDoc };
    if (!doc || Object.entries(emptySidebar()).some(([k, v]) => kindOf(doc[k as keyof SidebarDoc]) !== kindOf(v))) return undefined;
    const groups = doc.groups.map((g) => pick(g, ["id", "name", "color", "bg"]));
    return { doc: { ...pick(doc, ["v", "order", "chatOrder", "member", "pins", "pinnedChats", "hidden", "alias", "removed", "seen"]), groups } };
  },
};

/** What of `data` may be stored for `path`; undefined = nothing. */
export function keptData(path: string, data: unknown): unknown {
  try {
    return SHAPES[path] ? SHAPES[path](data) : namesAndNumbers(data);
  } catch (err) {
    console.warn(`last view: an answer of ${path} has an unknown shape: ${String(err)}`);
    return undefined;
  }
}

/** Query keys that only choose a window or an order. Anything else (a search, say) is text somebody typed. */
const QUERY: ReadonlySet<string> = new Set(["since", "range", "page", "pageSize", "tz", "hidden"]);

/** Fields whose text is a name, an id, a date or a fixed word. */
const TEXT: ReadonlySet<string> = new Set([
  "key", "day", "since", "name", "id", "session_id", "project", "path_display", "parent", "repo", "kind", "source", "status", "state",
  "scope", "path", "role", "agent", "main_agent", "project_cwd", "model", "models", "alias", "pin", "model_id", "env", "latest",
  "tier", "effort", "color", "icon", "skills", "tools", "disallowed_tools", "known_tools", "customized", "plugin", "ref", "version",
  "sha256", "etag", "display_name", "lifecycle", "sources", "manager", "last_ts", "first_ts", "created_at", "checked_at", "hired_at",
  "openedAt",
]);

/** Fields that hold a whole record with free text in it. */
const DROPPED: ReadonlySet<string> = new Set(["biggest"]);

/** `paired`: the reader is another device; unsaid counts as one. */
export const mayKeep = (path: string, paired = true): boolean => PATHS.has(path) && !(paired && path === THIS_COMPUTER_ONLY);

/** True when the whole URL may be stored: an allowed path with harmless query keys. */
export function mayKeepUrl(url: string, paired = true): boolean {
  const at = url.indexOf("?");
  if (at < 0) return mayKeep(url, paired);
  return mayKeep(url.slice(0, at), paired) && [...new URLSearchParams(url.slice(at + 1)).keys()].every((k) => QUERY.has(k));
}

/** `value` without any text the list above does not name: such a field becomes "", such a list item is left out. */
export function namesAndNumbers(value: unknown, field = ""): unknown {
  if (typeof value === "string") return TEXT.has(field) ? value : "";
  if (Array.isArray(value)) return value.filter((v) => typeof v !== "string" || TEXT.has(field)).map((v) => namesAndNumbers(v, field));
  if (value === null || typeof value !== "object") return value;
  // `tiers` is either a list of records or a map from tier to model name.
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, DROPPED.has(k) ? null : namesAndNumbers(v, field === "tiers" ? "model" : k)]));
}
