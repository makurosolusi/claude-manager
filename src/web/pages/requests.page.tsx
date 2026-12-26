import { useSyncExternalStore } from "react";
import { PageHeader } from "@/components/page.header.tsx";
import { StartManager } from "@/components/requests.row.tsx";
import { RequestsScreen, type AskRow } from "@/components/requests.screen.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { cn } from "@/lib/cn.ts";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { crumbs } from "@/lib/shell.routes.ts";
import { projectRoot } from "@/lib/project.root.ts";
import { ALL_PROJECTS } from "@/lib/requests.store.ts";
import { rangeParams } from "@/lib/tasks.route.ts";
import { managerFor, taskVerdict } from "@/lib/tasks.verdict.ts";
import { useRecents, useRoots } from "@/lib/workspace.use.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { Task } from "../../tasks/tasks.types.ts";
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

/**
 * The Tasks page's "Start a manager" for a request nobody was told about. A row does not name its project's key, so it is offered
 * only while no manager is live anywhere: then no project has one to give it to.
 */
export function requestStart(row: AskRow, managers: readonly ManagerRow[] | undefined, roots: readonly WorkspaceRoot[] | undefined): { label: string; href: string } | undefined {
  const root = projectRoot(row.place?.root, roots);
  if (!root || !managers || managers.some((m) => managerFor({ project: m.projectKey }, managers))) return undefined;
  const task = { status: "todo", managerId: null, project: "", updatedAt: 0 } as Task;
  const button = taskVerdict({ task, history: [], runs: [] }, managers, Date.now()).buttons.find((b) => b.act === "start");
  return button && { label: button.label, href: workspaceHref(root.id) };
}

const onHash =(fn: () => void) => (addEventListener("hashchange", fn), () => removeEventListener("hashchange", fn));
const hashNow = () => location.hash;

/** `#/requests`: what the owner asked for, in every project. */
export function RequestsPage() {
  const { roots } = useRoots();
  const readOnly = useWriteMode() === false;
  const { params } = parseHash(useSyncExternalStore(onHash, hashNow, () => ""));
  const recents = useRecents(undefined);
  // A list that could not be read must not offer to start one.
  const chats = recents.loaded && !recents.outage ? recents.all ?? recents.live : undefined;
  return (
    // The page header names the page, so the screen's own heading is for screen readers only here. One left edge with it (the -mx-1
    // px-1 only keeps focus rings unclipped), and 44 px buttons on a phone.
    <div className={cn(
      "flex h-full min-h-0 min-w-0 flex-col [&>section>div:first-child>h2]:sr-only [&>section]:-mx-1 [&>section]:px-1 [&_.max-w-5xl]:mx-0",
      "max-sm:[&_[role=group]_button]:min-h-11 max-sm:[&_[role=group]_button]:min-w-11 max-sm:[&_ul_[data-slot=button]]:min-h-11 max-sm:[&_ul_[data-slot=button]]:min-w-11",
      "max-sm:[&_ul_div:has(>[data-slot=button])]:gap-y-2 max-sm:[&_ul_div:has(>[data-slot=button])]:py-1",
    )}>
      <div className="shrink-0">
        <PageHeader title={crumbs("/requests")[0]!.label} icon={NAV_ICON.requests} />
      </div>
      <StartManager value={readOnly ? undefined : (row) => requestStart(row, chats, roots)}>
        <RequestsScreen project={ALL_PROJECTS} readOnly={readOnly} askHref={(row) => requestHref(row, roots)} params={params}
          viewHref={(extra) => hashHref("/requests", extra)} projectHref={(place, range) => requestsTimelineHref(place, range, roots)} />
      </StartManager>
    </div>
  );
}
