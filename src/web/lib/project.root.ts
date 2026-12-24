// The known project a server-sent project root means. Pure.
import type { WorkspaceRoot } from "./workspace.client.ts";

/** A root arrives as the folder's full path (`id`), or masked in privacy mode; `path_display` is the `~/…` form. Letter case is ignored. */
export function projectRoot(root: string | undefined, roots: readonly WorkspaceRoot[] | undefined): WorkspaceRoot | undefined {
  const sought = root?.toLowerCase();
  return sought === undefined ? undefined : roots?.find((r) => r.id.toLowerCase() === sought || r.path_display.toLowerCase() === sought);
}
