import type { ToolboxReach } from "./store.types.ts";

/** What the owner wants to say yes to before sharing: send out, delete, a secret, or anything that cannot be confined. */
export const needsOwnerYes = (reach: ToolboxReach, canConfine: boolean): boolean =>
  !canConfine || reach.network || reach.project === "change" || reach.secrets.length > 0;

/** True when `next` goes further than what one yes covered. */
export function goesBeyond(next: ToolboxReach, approved: ToolboxReach): boolean {
  return (next.network && !approved.network)
    || (next.project === "change" && approved.project !== "change")
    || (next.network && next.project !== "none" && approved.project === "none")
    || next.secrets.some((s) => !approved.secrets.includes(s))
    || next.hosts.some((h) => !approved.hosts.includes(h));
}
