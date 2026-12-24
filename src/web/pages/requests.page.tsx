import { useSyncExternalStore } from "react";
import { RequestsScreen, type AskRow } from "@/components/requests.screen.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { ALL_PROJECTS } from "@/lib/requests.store.ts";
import { rangeParams } from "@/lib/tasks.route.ts";
import { useRoots } from "@/lib/workspace.use.ts";
import type { JourneyRange } from "@/lib/journey.timeline.scale.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import type { ProjectPlace } from "../../tasks/requests.types.ts";

const rootAt = (place: ProjectPlace | undefined, roots: readonly WorkspaceRoot[] | undefined) => roots?.find((r) => r.path_display === place?.root);

/** A request's own chat while it is there, else its project's workspace; undefined when it has neither. */
export function requestHref(row: AskRow, roots: readonly WorkspaceRoot[] | undefined): string | undefined {
  if (row.managerId && row.chatOpen) return workspaceHref(undefined, row.managerId);
  const root = rootAt(row.place, roots);
  return root && workspaceHref(root.id);
}

/** A project's own "My requests" timeline, on the same stretch; undefined for a folder that is not a known project. */
export function requestsTimelineHref(place: ProjectPlace, range: JourneyRange, roots: readonly WorkspaceRoot[] | undefined): string | undefined {
  const root = rootAt(place, roots);
  return root && workspaceHref(root.id, undefined, { view: "requests", mode: "timeline", ...rangeParams(range) });
}

const onHash = (fn: () => void) => (addEventListener("hashchange", fn), () => removeEventListener("hashchange", fn));
const hashNow = () => location.hash;

/** `#/requests`: what the owner asked for, in every project. */
export function RequestsPage() {
  const { roots } = useRoots();
  const readOnly = useWriteMode() === false;
  const { params } = parseHash(useSyncExternalStore(onHash, hashNow, () => ""));
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <RequestsScreen project={ALL_PROJECTS} readOnly={readOnly} askHref={(row) => requestHref(row, roots)} params={params}
        viewHref={(extra) => hashHref("/requests", extra)} projectHref={(place, range) => requestsTimelineHref(place, range, roots)} />
    </div>
  );
}
