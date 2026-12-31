import type { Database } from "bun:sqlite";
import type { CostRefs } from "../board/journey.types.ts";
import { costRefsOf } from "../board/journey.cost.ts";
import { workedMs } from "./tasks.size.ts";
import { runsOf, subtasksOf, getTask } from "./tasks.store.ts";
import { requestKind, type UsualSample } from "./tasks.usual.kind.ts";

// What finished requests of a project took (S8): read from tasks.db, priced by the dashboard server (src/server/request.usual.ts).

export type HostSample = Omit<UsualSample, "usd"> & { costRefs?: CostRefs };

/** Older work was done by other models and another team. */
const WINDOW_MS = 180 * 86_400_000;
const SAMPLES_MAX = 60;

/** The newest finished requests of `project` that say what kind they are and whose helpers were all measured. */
export function usualSamples(db: Database, project: string, now: number): HostSample[] {
  const ids = db.query<{ id: number }, [string, number, number]>(`SELECT id FROM tasks WHERE project = ? AND kind = 'request' AND source = 'owner' AND status = 'done' AND done_at > ?
    ORDER BY done_at DESC LIMIT ?`).all(project, now - WINDOW_MS, SAMPLES_MAX);
  return ids.flatMap(({ id }) => {
    const t = getTask(db, id)!;
    const kind = requestKind(t.title);
    const runs = [t, ...subtasksOf(db, id)].flatMap((x) => runsOf(db, x.id));
    if (!kind || !runs.length || runs.some((r) => r.endedAt === null)) return [];
    const ms = workedMs(runs as { startedAt: number; endedAt: number }[], t.createdAt);
    const costRefs = t.managerId ? costRefsOf(db, t.managerId, [t.managerId], t) : undefined;
    return ms > 0 ? [{ kind, ms, ...(costRefs ? { costRefs } : {}) }] : [];
  });
}
