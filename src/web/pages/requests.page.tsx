import { useSyncExternalStore } from "react";
import { PageHeader } from "@/components/page.header.tsx";
import { RequestsScreen, type AskRow } from "@/components/requests.screen.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { crumbs } from "@/lib/shell.routes.ts";
import { projectRoot } from "@/lib/project.root.ts";
import { ALL_PROJECTS } from "@/lib/requests.store.ts";
import { rangeParams } from "@/lib/tasks.route.ts";
import { useRoots } from "@/lib/workspace.use.ts";
import type { JourneyRange } from "@/lib/journey.timeline.scale.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import type { ProjectPlace } from "../../tasks/requests.types.ts";

/** A request's own chat while it is there, else its project's workspace; undefined when it has neither. */
export function requestHref(row: AskRow, roots: readonly WorkspaceRoot[] | undefined): string | undefined {
  if (row.managerId && row.chatOpen) return workspaceHref(undefined, row.managerId);
  const root = projectRoot(row.place?.root, roots);
  return root && workspaceHref(root.id);
}

/** A project's own "My requests" timeline, on the same stretch; undefined for a folder that is not a known project. */
export function requestsTimelineHref(place: ProjectPlace, range: JourneyRange, roots: readonly WorkspaceRoot[] | undefined): string | undefined {
  const root = projectRoot(place.root, roots);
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
    // The page header names the page, so the screen's own heading is for screen readers only here.
    <div className="flex h-full min-h-0 min-w-0 flex-col [&>section>div:first-child>h2]:sr-only">
      <div className="shrink-0 px-3">
        <PageHeader title={crumbs("/requests")[0]!.label} icon={NAV_ICON.requests} />
      </div>
      <RequestsScreen project={ALL_PROJECTS} readOnly={readOnly} askHref={(row) => requestHref(row, roots)} params={params}
        viewHref={(extra) => hashHref("/requests", extra)} projectHref={(place, range) => requestsTimelineHref(place, range, roots)} />
    </div>
  );
}
