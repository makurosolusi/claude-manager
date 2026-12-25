import type { ToolboxReach } from "./store.types.ts";

export const PROJECT_LEVELS = ["none", "read", "change"] as const;

export const NO_REACH: ToolboxReach = { project: "none", network: false, hosts: [], secrets: [] };
export const WIDEST_REACH: ToolboxReach = { project: "change", network: true, hosts: [], secrets: ["*"] };

const merge = (a: string[], b: string[]) => [...new Set([...a, ...b])].sort();

/** The union of several reaches (declaration, scan, reviewer's list): it can only widen. */
export const unionReach = (...all: ToolboxReach[]): ToolboxReach =>
  all.reduce<ToolboxReach>(
    (u, r) => ({
      project: PROJECT_LEVELS.indexOf(r.project) > PROJECT_LEVELS.indexOf(u.project) ? r.project : u.project,
      network: u.network || r.network,
      hosts: merge(u.hosts, r.hosts),
      secrets: merge(u.secrets, r.secrets),
    }),
    NO_REACH,
  );
