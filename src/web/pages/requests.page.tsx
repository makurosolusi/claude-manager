import { useRef, useSyncExternalStore } from "react";
import { giveTask, useTaskNotice } from "@/components/tasks.attention.tsx";
import { whyFailed } from "@/lib/tasks.client.ts";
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
import { ALL_PROJECTS, readPageOne, searchKey } from "@/lib/requests.store.ts";
import { rangeParams } from "@/lib/tasks.route.ts";
import { managerFor, taskVerdict } from "@/lib/tasks.verdict.ts";
import { useRecents, useRoots } from "@/lib/workspace.use.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { Task } from "../../tasks/tasks.types.ts";
import type { JourneyRange } from "@/lib/journey.timeline.scale.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import type { ProjectPlace, RequestRow } from "../../tasks/requests.types.ts";
import { taskRef } from "../../tasks/tasks.types.ts";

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
 * The Tasks page's button for a request nobody was told about: give it to the project's manager, else start one. A row from an
 * older host names no project key, so it gets "Start a manager" only while no manager is live anywhere.
 */
export function requestStart(row: AskRow & Pick<RequestRow, "project">, managers: readonly ManagerRow[] | undefined, roots: readonly WorkspaceRoot[] | undefined): { label: string; href: string } | { label: string; managerId: string } | undefined {
  if (!managers || (row.project === undefined && managers.some((m) => managerFor({ project: m.projectKey }, managers)))) return undefined;
  const task = { status: "todo", managerId: null, project: row.project ?? "", updatedAt: 0 } as Task;
  const button = taskVerdict({ task, history: [], runs: [] }, managers, Date.now()).buttons[0];
  if (button?.act === "give") return { label: button.label, managerId: button.managerId! };
  const root = projectRoot(row.place?.root, roots);
  return button?.act === "start" && root ? { label: button.label, href: workspaceHref(root.id) } : undefined;
}

const onHash = (fn: () => void) => (addEventListener("hashchange", fn), () => removeEventListener("hashchange", fn));
const hashNow = () => location.hash;

/** `#/requests`: what the owner asked for, in every project. */
export function RequestsPage() {
  const { roots } = useRoots();
  const readOnly = useWriteMode() === false;
  const { params } = parseHash(useSyncExternalStore(onHash, hashNow, () => ""));
  const recents = useRecents(undefined);
  // A list that could not be read must not offer to start one.
  const chats = recents.loaded && !recents.outage ? recents.all ?? recents.live : undefined;
  const listKey = searchKey(ALL_PROJECTS, params.get("q") ?? "");
  const reread = () => void readPageOne(listKey).catch((e: unknown) => console.warn(`requests: reading the list again failed: ${whyFailed(e)}`));
  const { show, toasts } = useTaskNotice(reread);
  const giving = useRef(new Set<number>());
  const give = async (id: number, to: string) => {
    if (giving.current.has(id)) return;
    giving.current.add(id);
    try {
      show(await giveTask({ id }, to, null, chats!));
      reread();
    } catch (e) {
      show({ ref: taskRef(id), tone: "danger", text: whyFailed(e) });
    } finally {
      giving.current.delete(id);
    }
  };
  const nobodyAct = (row: RequestRow) => {
    const offer = requestStart(row, chats, roots);
    return offer && ("href" in offer ? offer : { label: offer.label, click: () => void give(row.id!, offer.managerId) });
  };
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
      {toasts}
      <StartManager value={readOnly ? undefined : nobodyAct}>
        <RequestsScreen project={ALL_PROJECTS} readOnly={readOnly} askHref={(row) => requestHref(row, roots)} params={params}
          viewHref={(extra) => hashHref("/requests", extra)} projectHref={(place, range) => requestsTimelineHref(place, range, roots)} />
      </StartManager>
    </div>
  );
}
