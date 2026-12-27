import type { ToolboxReach } from "./store.types.ts";

/** How far into the project, least first. */
const PROJECT_ORDER = ["none", "read", "change"] as const satisfies readonly ToolboxReach["project"][];

/** True when `next` goes further than `approved`. */
export function goesBeyond(next: ToolboxReach, approved: ToolboxReach): boolean {
  return (next.network && !approved.network)
    || PROJECT_ORDER.indexOf(next.project) > PROJECT_ORDER.indexOf(approved.project)
    // No host named means any host.
    || (next.network && next.hosts.length === 0 && approved.hosts.length > 0)
    || next.secrets.some((s) => !approved.secrets.includes(s))
    // An approval for any host already covers every named one.
    || (!(approved.network && approved.hosts.length === 0) && next.hosts.some((h) => !approved.hosts.includes(h)));
}
