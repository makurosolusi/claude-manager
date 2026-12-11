import { hashHref } from "./hash.route.ts";
import type { ProjectNode } from "./workspace.sidebar.model.ts";

/**
 * Where the page goes when the open project is removed from the Workspace, and the hash that Undo goes back to.
 * `null` when another project is open: nothing moves. `away` is the next listed project (none: the bare Workspace).
 */
export function forgetRoute(shown: readonly ProjectNode[], id: string, open: { root: string | undefined; chat: string | undefined }): { away: string; back: string } | null {
  if (open.root !== id) return null;
  const next = shown.find((p) => p.root.id !== id);
  return { away: hashHref("/workspace", { root: next?.root.id }), back: hashHref("/workspace", { root: id, chat: open.chat }) };
}
