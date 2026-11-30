import type { LucideIcon } from "lucide-react";
import { NAV_ICON } from "./icon.map.ts";

export interface NavItem { path: string; label: string; icon: LucideIcon; /** The count it shows: what waits for the owner, or unread notices. */ badge?: "needs" | "notices" }
export interface NavGroup { id: string; label: string; items: NavItem[] }
/** One breadcrumb; a crumb without `path` is the current page. */
export interface Crumb { label: string; path?: string }

/** Sidebar and drawer destinations, grouped by what the owner does there. */
export const NAV_GROUPS: NavGroup[] = [
  { id: "monitor", label: "Monitor", items: [
    { path: "/", label: "Overview", icon: NAV_ICON.overview },
    { path: "/projects", label: "Projects", icon: NAV_ICON.projects },
    { path: "/sessions", label: "Sessions", icon: NAV_ICON.sessions },
    { path: "/roles", label: "Roles", icon: NAV_ICON.roles },
  ] },
  { id: "control", label: "Control", items: [
    { path: "/managers", label: "Managers", icon: NAV_ICON.managers, badge: "needs" },
    { path: "/agents", label: "Agents", icon: NAV_ICON.agents },
    { path: "/policy", label: "Protection", icon: NAV_ICON.policy, badge: "notices" },
  ] },
  { id: "system", label: "System", items: [
    { path: "/claude", label: "Claude", icon: NAV_ICON.claude },
    { path: "/machine", label: "Machine", icon: NAV_ICON.machine },
  ] },
];

const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

/** Nav item path that `path` belongs to (detail pages belong to their list; /live belongs to Managers); undefined for unknown paths. */
export function activeNav(path: string): string | undefined {
  if (path === "/") return "/";
  if (under(path, "/live")) return "/managers";
  return NAV_GROUPS.flatMap((g) => g.items).find((i) => i.path !== "/" && under(path, i.path))?.path;
}

/** Pages whose data is filtered by the time range; the top bar shows the picker only there. */
const RANGE_PATHS = ["/", "/projects", "/sessions", "/roles", "/policy"];
export const showRange = (path: string): boolean => RANGE_PATHS.includes(path);

const MANAGERS: Crumb = { label: "Managers", path: "/managers" };
const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

/** Breadcrumb trail for a route: detail pages link to their parent, the last crumb is the current page. */
export function crumbs(path: string): Crumb[] {
  const sub = (base: string) => path.startsWith(`${base}/`) ? decode(path.slice(base.length + 1)) : undefined;
  const session = sub("/sessions"), agent = sub("/agents");
  if (session) return [{ label: "Sessions", path: "/sessions" }, { label: session }];
  if (agent) return [{ label: "Agents", path: "/agents" }, { label: agent }];
  if (sub("/policy")) return crumbs("/policy");
  if (path === "/managers/needs-you") return [MANAGERS, { label: "Needs you" }];
  if (path === "/managers/budget") return [MANAGERS, { label: "Budget" }];
  if (path.startsWith("/managers/brain/")) return [MANAGERS, { label: "Brain" }];
  const manager = sub("/managers");
  if (manager) return [MANAGERS, { label: manager }];
  if (path === "/live") return [MANAGERS, { label: "Live" }];
  const item = NAV_GROUPS.flatMap((g) => g.items).find((i) => i.path === path);
  return [{ label: item?.label ?? "Not found" }];
}
