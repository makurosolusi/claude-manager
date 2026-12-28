import type { LucideIcon } from "lucide-react";
import { hashHref, withParams } from "./hash.route.ts";
import { NAV_ICON } from "./icon.map.ts";
import { words } from "../../lang/lang.ts";

/** The left bar's own names, in the page's language when drawn. */
const SAY = words(
  { work: "Work", workspace: "Workspace", central: "Central", tasks: "Tasks", myRequests: "My requests", inbox: "Inbox", manage: "Manage", team: "Team", schedule: "Schedule", knowledge: "Knowledge", insight: "Insight", activity: "Activity", usage: "Usage", devices: "Devices", settings: "Settings", managers: "Managers", agents: "Agents", divisions: "Divisions", tools: "Tools", hire: "Hire",
    reminders: "Reminders", jobs: "Scheduled jobs", notes: "Notes", memory: "Memory", overview: "Overview", projects: "Projects", sessions: "Sessions", machine: "Machine", remotes: "Remotes",
    connect: "Connect a device", faces: "Bot faces", whatsnew: "What's new", workOverview: "Work overview", needsYou: "Needs you", brain: "Brain", global: "Global", live: "Live sessions", roles: "Roles", market: "Market", notFound: "Not found", chat: "Chat", manager: "Manager", job: "Scheduled job", desktop: "Mouse & keyboard" },
  {
    // Menu and tab names are English in both languages (docs/plans/indonesian-interface.md, section 10); only what names no place is translated.
    // Except Mouse & keyboard, which the owner asked for in both (docs/plans/desktop-build-t2081.md, section 12, rule 19).
    desktop: "Mouse dan keyboard",
    reminders: "Reminders", jobs: "Scheduled jobs", notes: "Notes", memory: "Memory", overview: "Overview", projects: "Projects", sessions: "Sessions", machine: "Machine", remotes: "Remotes",
    connect: "Hubungkan perangkat", faces: "Bot faces", whatsnew: "What's new", workOverview: "Work overview", needsYou: "Menunggu Anda", brain: "Brain", global: "Global", live: "Live sessions", roles: "Roles", market: "Market", notFound: "Tidak ditemukan", chat: "Chat", manager: "Manager", job: "Scheduled job",
    work: "Work", workspace: "Workspace", central: "Central", tasks: "Tasks", myRequests: "My requests", inbox: "Inbox", manage: "Manage", team: "Team", schedule: "Schedule", knowledge: "Knowledge", insight: "Insight", activity: "Activity", usage: "Usage", devices: "Devices", settings: "Settings", managers: "Managers", agents: "Agents", divisions: "Divisions", tools: "Tools", hire: "Hire" },
);

/** The Indonesian names these places had: the quick search still finds them by these. */
const OLD_ID_NAMES: Partial<Record<keyof ReturnType<typeof SAY>, string>> = {
  work: "Kerja", workspace: "Ruang kerja", tasks: "Tugas", myRequests: "Permintaan saya", inbox: "Kotak masuk", manage: "Kelola", team: "Tim", schedule: "Jadwal", knowledge: "Pengetahuan", insight: "Wawasan",
  activity: "Aktivitas", usage: "Pemakaian", devices: "Perangkat", settings: "Pengaturan", agents: "Agen", divisions: "Divisi", tools: "Alat", hire: "Rekrut", reminders: "Pengingat", jobs: "Tugas terjadwal",
  notes: "Catatan", memory: "Ingatan", overview: "Ringkasan", projects: "Proyek", sessions: "Sesi", machine: "Komputer", remotes: "Jarak jauh", faces: "Wajah bot", whatsnew: "Yang baru",
  workOverview: "Ringkasan kerja", brain: "Otak", live: "Langsung", roles: "Peran", market: "Pasar",
};

/** `labels` (as drawn now) in both languages and by their old Indonesian names, so the quick search finds a page by any of them. */
export function bothNames(...labels: string[]): string {
  const now = SAY(), en = SAY("en"), id = SAY("id");
  const keys = Object.keys(now) as (keyof typeof now)[];
  return labels.flatMap((label) => keys.filter((k) => now[k] === label).flatMap((k) => [...new Set([en[k], id[k], OLD_ID_NAMES[k]])])).filter(Boolean).join(" ");
}

/** Facts the shell asks once: a remote machine exists (its tab hides when false; unknown shows it), this computer reads feedback reports. */
export type PresenceKey = "remotes" | "feedback";
export type NavPresence = Partial<Record<PresenceKey, boolean>>;
/** A page inside a section. `also` are other paths that belong to it (a path or the start of one). */
export interface NavTab { path: string; label: string; also?: string[]; /** The tab hides when this fact is false. */ hideWhenEmpty?: PresenceKey }
/** A link at the end of a section strip. With `params` it is a shortcut into a page that lives in another section, so it claims no path. */
export interface NavAction { label: string; path: string; params?: Record<string, string> }
/** The path of a tabbed item is its first tab's. `badge` is the count it shows: what waits for the owner, or reminders that are due. */
export interface NavItem { path: string; label: string; icon: LucideIcon; badge?: "needs" | "reminders"; tabs?: NavTab[]; action?: NavAction }
export interface NavGroup { id: string; label: string; items: NavItem[] }
/** One breadcrumb; a crumb without `path` is the current page. */
export interface Crumb { label: string; path?: string }

/** The Inbox: one page, always in the sidebar; conversations that need the owner are counted on it. */
export const INBOX_PATH = "/inbox";
/** The pages the Inbox replaced, and what shows each one there now. */
export const INBOX_PARTS: Readonly<Record<string, { label: string; params: Record<string, string>; keywords?: string }>> = {
  "/messages": { label: "Messages", params: { show: "needs" } },
  "/contacts": { label: "Contacts", params: { people: "1" }, keywords: "people connect link pair device computer friend" },
  "/telegram": { label: "Telegram", params: { c: "telegram" } },
  "/feedback": { label: "Feedback", params: { show: "feedback" } },
};
/** The Inbox link that shows one of its parts, by the part's old path. */
export const inboxPartHref = (path: string): string => hashHref(INBOX_PATH, INBOX_PARTS[path]!.params);

/** Where an old Inbox address lives now, its own params kept (`join` and `add` of Contacts); null when `path` is not one. */
export function inboxRedirect(path: string, params: URLSearchParams): string | null {
  const part = INBOX_PARTS[path];
  return part ? withParams({ path: INBOX_PATH, params }, part.params) : null;
}

/** Sidebar and drawer destinations, grouped by what the owner does there: start work, run the team, see what happened. Workspace is the landing page. */
export const NAV_GROUPS: NavGroup[] = [
  { id: "work", get label() { return SAY().work; }, items: [
    { path: "/workspace", get label() { return SAY().workspace; }, icon: NAV_ICON.workspace },
    { path: "/central", get label() { return SAY().central; }, icon: NAV_ICON.central },
    { path: "/tasks", get label() { return SAY().tasks; }, icon: NAV_ICON.tasks },
    { path: "/requests", get label() { return SAY().myRequests; }, icon: NAV_ICON.requests },
    { path: "/browser", label: "Browser", icon: NAV_ICON.browser },
    { path: "/desktop", get label() { return SAY().desktop; }, icon: NAV_ICON.desktop },
    { path: INBOX_PATH, get label() { return SAY().inbox; }, icon: NAV_ICON.messages },
  ] },
  { id: "manage", get label() { return SAY().manage; }, items: [
    { path: "/managers", get label() { return SAY().team; }, icon: NAV_ICON.agents, badge: "needs", action: { get label() { return SAY().hire; }, path: "/market" }, tabs: [
      { path: "/managers", get label() { return SAY().managers; }, also: ["/managers/needs-you"] },
      { path: "/live", get label() { return SAY().live; } },
      { path: "/managers/work", get label() { return SAY().workOverview; } },
      { path: "/agents", get label() { return SAY().agents; }, also: ["/roles"] },
      { path: "/divisions", get label() { return SAY().divisions; } },
      { path: "/tools", get label() { return SAY().tools; } },
    ] },
    { path: "/reminders", get label() { return SAY().schedule; }, icon: NAV_ICON.reminders, badge: "reminders", tabs: [
      { path: "/reminders", get label() { return SAY().reminders; } },
      { path: "/jobs", get label() { return SAY().jobs; } },
    ] },
    { path: "/notes", get label() { return SAY().knowledge; }, icon: NAV_ICON.notes, tabs: [
      { path: "/notes", get label() { return SAY().notes; } },
      { path: "/memory", get label() { return SAY().memory; }, also: ["/managers/brain"] },
    ] },
  ] },
  { id: "insight", get label() { return SAY().insight; }, items: [
    { path: "/logs", get label() { return SAY().activity; }, icon: NAV_ICON.logs },
    { path: "/analytics", get label() { return SAY().usage; }, icon: NAV_ICON.overview, tabs: [
      { path: "/analytics", get label() { return SAY().overview; } },
      { path: "/projects", get label() { return SAY().projects; } },
      { path: "/sessions", get label() { return SAY().sessions; } },
    ] },
    { path: "/machine", get label() { return SAY().devices; }, icon: NAV_ICON.machine, action: { get label() { return SAY().connect; }, path: INBOX_PATH, params: { people: "1", add: "1" } }, tabs: [
      { path: "/machine", get label() { return SAY().machine; } },
      { path: "/remotes", get label() { return SAY().remotes; }, also: ["/nodes"], hideWhenEmpty: "remotes" },
    ] },
  ] },
];

/** Every sidebar page by path: untabbed items and the tabs of tabbed ones (a tabbed item's own name is not here; its first tab holds the path). */
export const NAV_PAGES: { path: string; label: string }[] = NAV_GROUPS.flatMap((g) => g.items).flatMap((i): { path: string; label: string }[] => i.tabs ?? [i]).map((t) => ({ path: t.path, get label() { return t.label; } }));

/** Settings: pinned in the sidebar footer and the drawer, outside the groups. */
export const SETTINGS_NAV: NavItem = { path: "/settings", get label() { return SAY().settings; }, icon: NAV_ICON.settings };

/** Routed pages kept out of the sidebar groups on purpose (reached from elsewhere and the palette); they keep their title. `hint` and `keywords` are for the palette. */
export const OFF_NAV_PAGES: { path: string; label: string; icon: LucideIcon; hint?: string; keywords?: string }[] = [
  { path: "/faces", icon: NAV_ICON.faces, get label() { return SAY().faces; }, get hint() { return SAY().agents; }, keywords: "bot faces" },
  { path: "/whatsnew", icon: NAV_ICON.whatsnew, get label() { return SAY().whatsnew; }, keywords: "what's new changelog release notes updates" },
];

const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

interface Place { group: NavGroup; item: NavItem; tab?: NavTab }
/** Where a path lives (`/` lands in Workspace). The most specific match wins: an exact path or `also` beats the start of one, and a longer start beats a shorter. */
export function navPlace(route: string): Place | undefined {
  const path = route === "/" ? "/workspace" : route;
  let best: { place: Place; score: number } | undefined;
  const offer = (place: Place, base: string) => {
    const score = path === base ? Infinity : under(path, base) ? base.length : -1;
    if (score > (best?.score ?? -1)) best = { place, score };
  };
  for (const group of NAV_GROUPS) for (const item of group.items) {
    if (!item.tabs) { offer({ group, item }, item.path); continue; }
    for (const tab of item.tabs) for (const base of [tab.path, ...(tab.also ?? [])]) offer({ group, item, tab }, base);
    if (item.action && !item.action.params) offer({ group, item }, item.action.path);
  }
  return best?.place;
}

/** The section strip for a page: its item and tab. Undefined on record pages (`/x/:id`, which keep their breadcrumb) and on items without tabs. */
export function stripFor(path: string): { item: NavItem; tab?: NavTab } | undefined {
  const place = navPlace(path);
  if (!place?.item.tabs) return undefined;
  const exact = place.tab ? [place.tab.path, ...(place.tab.also ?? [])].includes(path) : path === place.item.action?.path;
  return exact ? { item: place.item, tab: place.tab } : undefined;
}

/** The tabs to show: those not hidden for being empty. The current page's tab always stays. */
export function shownTabs(item: NavItem, p: NavPresence, path: string): NavTab[] {
  const here = navPlace(path)?.tab;
  return (item.tabs ?? []).filter((t) => t === here || !t.hideWhenEmpty || p[t.hideWhenEmpty] !== false);
}

/** An item hides only when all its tabs do; the current page's item always shows. */
export const itemShown = (item: NavItem, p: NavPresence, path: string): boolean =>
  !item.tabs || shownTabs(item, p, path).length > 0 || navPlace(path)?.item === item;

/** Nav item path that `path` belongs to (detail pages belong to their list; `/` is Workspace); undefined for unknown paths. */
export function activeNav(path: string): string | undefined {
  if (under(path, SETTINGS_NAV.path)) return SETTINGS_NAV.path;
  return navPlace(path)?.item.path;
}

/** Pages whose data is filtered by the time range; the top bar shows the picker only there. */
const RANGE_PATHS = ["/analytics", "/projects", "/sessions", "/roles"];
/** The Agents page filters its usage tab by range too; Logs only on its notices source (the others are not time-filtered). */
export const showRange = (path: string, params?: URLSearchParams): boolean =>
  RANGE_PATHS.includes(path) || (path === "/agents" && params?.get("tab") === "usage")
  || (path === "/logs" && params?.get("source") === "notices");

/** Pages that show estimated costs; the shell's cost note appears only there. */
export const showsCost = (path: string, params?: URLSearchParams): boolean =>
  ["/analytics", "/projects", "/sessions", "/roles"].some((p) => under(path, p)) || (path === "/agents" && params?.get("tab") === "usage");

const MANAGERS: Crumb = { get label() { return SAY().managers; }, path: "/managers" };
const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

/** Breadcrumb trail for a route: detail pages link to their parent, the last crumb is the current page. A chat, manager or job is never shown by its id. */
export function crumbs(path: string): Crumb[] {
  const sub = (base: string) => path.startsWith(`${base}/`) ? decode(path.slice(base.length + 1)) : undefined;
  const session = sub("/sessions"), agent = sub("/agents");
  const t = SAY();
  if (session) return [{ label: t.sessions, path: "/sessions" }, { label: t.chat }];
  if (agent) return [{ label: t.agents, path: "/agents" }, { label: agent }];
  const division = sub("/divisions");
  if (division) return [{ label: t.divisions, path: "/divisions" }, { label: division }];
  if (sub(SETTINGS_NAV.path)) return crumbs(SETTINGS_NAV.path);
  if (path === "/managers/needs-you") return [MANAGERS, { label: t.needsYou }];
  if (path.startsWith("/managers/brain/")) return [{ label: t.memory, path: "/memory" }, { label: t.brain }];
  if (path === "/") return crumbs("/workspace");
  // `/managers/work` is a page of its own, not a manager.
  if (path !== "/managers/work" && sub("/managers")) return [MANAGERS, { label: t.manager }];
  if (path === "/roles") return [{ label: t.agents, path: "/agents" }, { label: t.roles }];
  if (sub("/jobs")) return [{ label: t.jobs, path: "/jobs" }, { label: t.job }];
  const memory = sub("/memory");
  if (memory) return [{ label: t.memory, path: "/memory" }, { label: memory === "_global" ? t.global : t.notes }];
  if (path === "/nodes") return crumbs("/remotes");
  const item = [...NAV_PAGES, { path: "/market", label: t.market }, SETTINGS_NAV, ...OFF_NAV_PAGES].find((i) => i.path === path);
  return [{ label: item?.label ?? t.notFound }];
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
