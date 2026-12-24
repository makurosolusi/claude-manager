import { RequestsScreen } from "@/components/requests.screen.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { ALL_PROJECTS } from "@/lib/requests.store.ts";
import { useRoots } from "@/lib/workspace.use.ts";
import type { RequestRow } from "../../tasks/requests.types.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";

/** A request's own chat while it is there, else its project's workspace; undefined when it has neither. */
export function requestHref(row: RequestRow, roots: readonly WorkspaceRoot[] | undefined): string | undefined {
  if (row.managerId && row.chatOpen) return workspaceHref(undefined, row.managerId);
  const root = roots?.find((r) => r.path_display === row.place?.root);
  return root && workspaceHref(root.id);
}

/** `#/requests`: what the owner asked for, in every project. */
export function RequestsPage() {
  const { roots } = useRoots();
  const readOnly = useWriteMode() === false;
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <RequestsScreen project={ALL_PROJECTS} readOnly={readOnly} askHref={(row) => requestHref(row, roots)} />
    </div>
  );
}
