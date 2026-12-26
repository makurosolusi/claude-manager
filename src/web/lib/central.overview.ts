import { useCallback, useEffect, useState } from "react";
import { OVERVIEW_REFRESH_MS } from "../../board/board.types.ts";
import type { CentralHandoff, CentralOverview, CentralProject } from "../../host/host.types.ts";
import type { NeedItem } from "../../needs/needs.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { TASK_STATUSES, type TaskStatus } from "../../tasks/tasks.types.ts";
import { CENTRAL_API } from "./central.ts";
import { useHeld } from "./held.use.ts";
import { managerStatus, type StatusKey } from "./managers.status.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { apiJson, FilesError } from "./workspace.files.ts";

// The data of Central's own page (#490, docs/plans/central-page.md): GET /api/central read while the tab is visible, and what
// each project and each piece of handed-out work is doing now.

/** "down": the background service is stopped; "error": any other failed read. */
export type OverviewProblem = "down" | "error";
/** `data` is the last answer that could be read: a later failure keeps it and sets `problem`. */
export interface OverviewState {
  data: CentralOverview | null;
  problem: OverviewProblem | null;
  /** `data` is from an earlier visit: no read of this one landed yet. */
  unchecked?: boolean;
}

export async function readCentralOverview(
  previous: CentralOverview | null,
  get: () => Promise<CentralOverview> = () => apiJson<CentralOverview>("GET", CENTRAL_API),
): Promise<OverviewState> {
  try {
    return { data: await get(), problem: null };
  } catch (err) {
    const down = err instanceof FilesError && err.code === "host-down";
    if (!down) console.warn(`central overview: GET ${CENTRAL_API} failed: ${err instanceof Error ? err.message : String(err)}`);
    return { data: previous, problem: down ? "down" : "error" };
  }
}

const reloaders = new Set<() => void>();
/** Every mounted overview reads again now (the host was just started). */
export const reloadCentralOverviews = (): void => reloaders.forEach((reload) => reload());

export function useCentralOverview(): OverviewState & { retry: () => void } {
  const { data = null, hold } = useHeld<CentralOverview>("page:central.overview");
  const [read, setRead] = useState<{ fresh: boolean; problem: OverviewProblem | null }>({ fresh: false, problem: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    const load = async () => {
      const next = await readCentralOverview(null);
      if (!live) return;
      if (next.data) hold(next.data);
      setRead((r) => ({ fresh: r.fresh || !next.problem, problem: next.problem }));
    };
    void load();
    const stop = startVisiblePoll(load, OVERVIEW_REFRESH_MS);
    return () => { live = false; stop(); };
  }, [tick, hold]);
  const retry = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    reloaders.add(retry);
    return () => void reloaders.delete(retry);
  }, [retry]);
  return { data, problem: read.problem, unchecked: !!data && !read.fresh, retry };
}

/** In the order the page lists them. */
export const PROJECT_STATES = ["stuck", "needs_you", "working", "idle", "off"] as const;
export type ProjectState = (typeof PROJECT_STATES)[number];

type AnyStatus = StatusKey | NonNullable<CentralProject["manager"]>["status"];
const STATE_OF: Record<AnyStatus, ProjectState> = {
  stuck: "stuck", crashed: "stuck", "crash-loop": "stuck", "folder-missing": "stuck",
  needs_you: "needs_you",
  starting: "working", working: "working",
  idle: "idle", waiting: "idle", paused: "idle", sleeping: "idle", suspended: "idle",
  stopped: "off", ended: "off", exited: "off",
};

/** The live row wins over the answer's status, which is as old as the last read; anything on the "Needs you" list counts too. */
export function projectState(p: CentralProject, rows: readonly ManagerRow[], needs: readonly NeedItem[], now: number): ProjectState {
  if (!p.manager) return "off";
  const id = p.manager.id;
  const row = rows.find((r) => r.id === id);
  const state = STATE_OF[row ? managerStatus(row, now).key : p.manager.status];
  if (state === "stuck") return state;
  return needs.some((n) => n.managerId === id) ? "needs_you" : state;
}

/** Most urgent first: the one that speaks for a handoff filed as several tasks. */
const TASK_URGENCY: Record<TaskStatus, number> = { blocked: 0, review: 1, in_progress: 2, todo: 3, backlog: 4, done: 5, cancelled: 6 };
const isTaskStatus = (s: string): s is TaskStatus => (TASK_STATUSES as readonly string[]).includes(s);

export type HandoffState = TaskStatus | "reported" | "sent" | "held";

export function handoffState(h: CentralHandoff): HandoffState {
  const task = h.tasks.map((t) => t.status).filter(isTaskStatus).sort((a, b) => TASK_URGENCY[a] - TASK_URGENCY[b])[0];
  if (task) return task;
  if (h.report) return "reported";
  return h.delivered === "held" ? "held" : "sent";
}
