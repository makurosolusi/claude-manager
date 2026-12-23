import { isAbsolute, relative, resolve, sep } from "node:path";
import type { RoleTime } from "../board/journey.types.ts";
import type { WorkerView } from "../host/workers.types.ts";
import type { Clash, Slow } from "./since.types.ts";

// Two hints about the helpers that run now, by fixed rules: two of them change the same file, and one takes much longer than its role
// usually does. Files come from the helpers' own Edit and Write calls; what a shell command changes is not seen.

/** An edit counts for this long. */
export const CLASH_MS = 10 * 60_000;
/** Fewer measured runs of a role say nothing about its usual time. */
export const USUAL_MIN_RUNS = 5;
/** Past the slowest tenth of its role, this many times the usual time, and at least this long. */
const SLOW_FACTOR = 2;
const SLOW_MIN_MS = 5 * 60_000;

type Helper = Pick<WorkerView, "taskId" | "type" | "status" | "startedAt" | "toolUseId" | "parentToolUseId">;
const running = (workers: readonly Helper[]) => workers.filter((w) => w.status === "running");

/**
 * The files two helpers that run now both changed a moment ago. `edits`: by helper, the paths as it named them and when. One in a
 * worktree of its own has other paths, so it never clashes; a helper and the one that started it work in turns.
 */
export function clashesOf(workers: readonly Helper[], edits: ReadonlyMap<string, Readonly<Record<string, number>>>, cwd: string, now: number): Clash[] {
  const by = new Map<string, Helper[]>();
  for (const w of running(workers)) {
    const files = Object.entries(edits.get(w.taskId) ?? {}).filter(([, at]) => now - at <= CLASH_MS).map(([path]) => resolve(cwd, path));
    for (const file of new Set(files)) by.set(file, [...(by.get(file) ?? []), w]);
  }
  return [...by].flatMap(([file, editors]) => {
    const apart = editors.filter((w) => !w.parentToolUseId || !editors.some((o) => o.toolUseId === w.parentToolUseId));
    return apart.length > 1 ? [{ file: shown(file, cwd), taskIds: apart.map((w) => w.taskId).sort() }] : [];
  });
}

/** The path as people name it: from the chat's folder when it is in there. */
function shown(file: string, cwd: string): string {
  const rel = relative(cwd, file);
  return rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`) ? rel : file;
}

/** The helpers well past the usual time of their role. */
export function slowOf(workers: readonly Helper[], times: ReadonlyMap<string, RoleTime>, now: number): Slow[] {
  return running(workers).flatMap((w) => {
    const usual = times.get(w.type);
    const forMs = now - Date.parse(w.startedAt);
    if (!usual || usual.runs < USUAL_MIN_RUNS || !(forMs >= SLOW_MIN_MS && forMs > usual.p90Ms && forMs > usual.medianMs * SLOW_FACTOR)) return [];
    return [{ taskId: w.taskId, role: w.type, forMs, usualMs: usual.medianMs }];
  });
}
