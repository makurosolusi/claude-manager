import { parseHash } from "./hash.route.ts";

/** A manager page's panels, in order. Chat joins them as a tab below 1024px; above, it has its own column. */
export const MANAGER_PANELS = ["team", "timeline", "memory", "abilities"] as const;
export type ManagerPanel = (typeof MANAGER_PANELS)[number];
export type PageTab = "chat" | ManagerPanel;

/** The names the panels had before 3.0; links that use them still work. */
const OLD_TABS = { workers: "team", rules: "abilities", decisions: "timeline", brain: "memory" } as const;

/** What `?tab=` accepts (`claude-manager open manager <id> --tab abilities`). Chat is first: it is the page's default, so its link needs no tab. */
export const MANAGER_TABS = ["chat", ...MANAGER_PANELS, "workers", "rules", "decisions", "brain"] as const;
export type ManagerTab = (typeof MANAGER_TABS)[number];

/** The tab an address names, or null. */
export function tabOf(hash: string): ManagerTab | null {
  const tab = parseHash(hash).params.get("tab");
  return MANAGER_TABS.find((t) => t === tab) ?? null;
}

/** The tab to open for an address: an old name maps to its panel, none or an unknown one to Chat. */
export function pageTabOf(hash: string): PageTab {
  const tab = tabOf(hash) ?? "chat";
  return tab in OLD_TABS ? OLD_TABS[tab as keyof typeof OLD_TABS] : (tab as PageTab);
}

/** The selected tab at a width: a wide page always shows the chat, so its default is Team. */
export const shownTab = (tab: PageTab, wide: boolean): PageTab => (wide && tab === "chat" ? "team" : tab);

/** The tab an arrow, Home or End key moves to (wraps around); null for any other key. */
export function nextTab(tabs: readonly PageTab[], current: PageTab, key: string): PageTab | null {
  const i = tabs.indexOf(current);
  const n = tabs.length;
  if (key === "ArrowRight") return tabs[(i + 1) % n]!;
  if (key === "ArrowLeft") return tabs[(i - 1 + n) % n]!;
  if (key === "Home") return tabs[0]!;
  if (key === "End") return tabs[n - 1]!;
  return null;
}
