import type { LucideIcon } from "lucide-react";
import { NAV_ICON } from "./icon.map.ts";

export interface NavItem { path: string; label: string; icon: LucideIcon; /** The count it shows: what waits for the owner, unread notices, or reminders that are due. */ badge?: "needs" | "notices" | "reminders" }
export interface NavGroup { id: string; label: string; items: NavItem[] }
/** One breadcrumb; a crumb without `path` is the current page. */
export interface Crumb { label: string; path?: string }

/** Sidebar and drawer destinations, grouped by what the owner does there: start work, the team that does it, what happened. */
export const NAV_GROUPS: NavGroup[] = [
  { id: "work", label: "Work", items: [
    { path: "/", label: "Home", icon: NAV_ICON.home },
    { path: "/workspace", label: "Workspace", icon: NAV_ICON.workspace },
    { path: "/notes", label: "Notes", icon: NAV_ICON.notes },
    { path: "/browser", label: "Browser", icon: NAV_ICON.browser },
  ] },
  { id: "team", label: "Team", items: [
    { path: "/managers", label: "Managers", icon: NAV_ICON.managers, badge: "needs" },
    { path: "/agents", label: "Agents", icon: NAV_ICON.agents },
    { path: "/divisions", label: "Divisions", icon: NAV_ICON.divisions },
    { path: "/market", label: "Market", icon: NAV_ICON.market },
  ] },
  { id: "activity", label: "Activity", items: [
    { path: "/logs", label: "Logs", icon: NAV_ICON.logs, badge: "notices" },
    { path: "/reminders", label: "Reminders", icon: NAV_ICON.reminders, badge: "reminders" },
    { path: "/jobs", label: "Jobs", icon: NAV_ICON.jobs },
    { path: "/memory", label: "Memory", icon: NAV_ICON.memory },
  ] },
  { id: "analytics", label: "Analytics", items: [
    { path: "/analytics", label: "Usage", icon: NAV_ICON.overview },
    { path: "/projects", label: "Projects", icon: NAV_ICON.projects },
    { path: "/sessions", label: "Sessions", icon: NAV_ICON.sessions },
  ] },
  { id: "system", label: "System", items: [
    { path: "/machine", label: "Machine", icon: NAV_ICON.machine },
    { path: "/remotes", label: "Remotes", icon: NAV_ICON.nodes },
    { path: "/contacts", label: "Contacts", icon: NAV_ICON.contacts },
    { path: "/messages", label: "Messages", icon: NAV_ICON.messages },
    { path: "/telegram", label: "Telegram", icon: NAV_ICON.telegram },
  ] },
];

/** Settings: pinned in the sidebar footer and the drawer, outside the groups. */
export const SETTINGS_NAV: NavItem = { path: "/settings", label: "Settings", icon: NAV_ICON.settings };

/** Routed pages kept out of the sidebar groups on purpose (reached from elsewhere and the palette); they keep their title. `hint` and `keywords` are for the palette. */
export const OFF_NAV_PAGES: { path: string; label: string; hint?: string; keywords?: string }[] = [
  { path: "/faces", label: "Bot faces", hint: "Agents" },
  { path: "/whatsnew", label: "What's new", keywords: "changelog release notes updates" },
];

const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

/** Nav item path that `path` belongs to (detail pages belong to their list; /live belongs to Managers, /roles to Agents); undefined for unknown paths. */
export function activeNav(path: string): string | undefined {
  if (path === "/") return "/";
  if (under(path, "/live")) return "/managers";
  if (path === "/roles") return "/agents";
  if (path === "/nodes") return "/remotes";
  if (under(path, SETTINGS_NAV.path)) return SETTINGS_NAV.path;
  return NAV_GROUPS.flatMap((g) => g.items).find((i) => i.path !== "/" && under(path, i.path))?.path;
}

/** Pages whose data is filtered by the time range; the top bar shows the picker only there. */
const RANGE_PATHS = ["/analytics", "/projects", "/sessions", "/roles"];
/** The Agents page filters its usage tab by range too; Logs only on its notices source (the others are not time-filtered). */
export const showRange = (path: string, params?: URLSearchParams): boolean =>
  RANGE_PATHS.includes(path) || (path === "/agents" && params?.get("tab") === "usage")
  || (path === "/logs" && !["decisions", "answers", "reminders"].includes(params?.get("source") ?? ""));

/** Pages that show estimated costs; the shell's cost note appears only there. */
export const showsCost = (path: string, params?: URLSearchParams): boolean =>
  ["/analytics", "/projects", "/sessions", "/roles"].some((p) => under(path, p)) || (path === "/agents" && params?.get("tab") === "usage");

const MANAGERS: Crumb = { label: "Managers", path: "/managers" };
const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

/** Breadcrumb trail for a route: detail pages link to their parent, the last crumb is the current page. */
export function crumbs(path: string): Crumb[] {
  const sub = (base: string) => path.startsWith(`${base}/`) ? decode(path.slice(base.length + 1)) : undefined;
  const session = sub("/sessions"), agent = sub("/agents");
  if (session) return [{ label: "Sessions", path: "/sessions" }, { label: session }];
  if (agent) return [{ label: "Agents", path: "/agents" }, { label: agent }];
  const division = sub("/divisions");
  if (division) return [{ label: "Divisions", path: "/divisions" }, { label: division }];
  if (sub(SETTINGS_NAV.path)) return crumbs(SETTINGS_NAV.path);
  if (path === "/managers/work") return [MANAGERS, { label: "Work overview" }];
  if (path === "/managers/needs-you") return [MANAGERS, { label: "Needs you" }];
  if (path.startsWith("/managers/brain/")) return [MANAGERS, { label: "Brain" }];
  const manager = sub("/managers");
  if (manager) return [MANAGERS, { label: manager }];
  if (path === "/live") return [MANAGERS, { label: "Live" }];
  if (path === "/roles") return [{ label: "Agents", path: "/agents" }, { label: "Roles" }];
  const job = sub("/jobs");
  if (job) return [{ label: "Jobs", path: "/jobs" }, { label: job }];
  const memory = sub("/memory");
  if (memory) return [{ label: "Memory", path: "/memory" }, { label: memory === "_global" ? "Global" : "Notes" }];
  if (path === "/nodes") return crumbs("/remotes");
  const item = [...NAV_GROUPS.flatMap((g) => g.items), SETTINGS_NAV, ...OFF_NAV_PAGES].find((i) => i.path === path);
  return [{ label: item?.label ?? "Not found" }];
}

/** True when the trail says more than the page title: detail pages, not top-level lists (whose h1 already names them). */
export const showCrumbs = (path: string): boolean => crumbs(path).length > 1;

type KeyLike = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;
type TargetLike = { tagName?: string; isContentEditable?: boolean } | null;
/** App-wide shortcut a key press means: ⌘, / Ctrl+, opens Settings, ⌘\ / Ctrl+\ toggles the sidebar. Never inside a text field (its own keys win). */
export function shellShortcut(e: KeyLike, target: TargetLike): "settings" | "sidebar" | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return null;
  if (target?.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName ?? "")) return null;
  return e.key === "," ? "settings" : e.key === "\\" ? "sidebar" : null;
}
