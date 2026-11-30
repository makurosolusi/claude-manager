import { parseHash } from "./hash.route.ts";

/** Tabs of a manager's rail, in order; `?tab=` in its address opens one (`claude-manager open manager <id> --tab rules`). */
export const MANAGER_TABS = ["workers", "rules", "decisions", "brain"] as const;
export type ManagerTab = (typeof MANAGER_TABS)[number];

/** The tab an address names, or null. */
export function tabOf(hash: string): ManagerTab | null {
  const tab = parseHash(hash).params.get("tab");
  return MANAGER_TABS.find((t) => t === tab) ?? null;
}
