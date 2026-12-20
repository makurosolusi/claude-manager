import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hostDir } from "./host.paths.ts";
import type { CarriedWorker } from "./workers.types.ts";
import { writeWorkersJson } from "./workers.unsafe.ts";

// The resumable (stopped or paused) workers of a manager saved across host restarts:
// `hostDir()/workers/<managerId>.carried.json` (0600) = `{ version: 1, workers: { view, brief }[] }`, newest last, capped.

/** Max brief prompt; below USER_MESSAGE_MAX_BYTES so a re-launch message with it still fits. */
export const WORKER_PROMPT_MAX_BYTES = 16 * 1024;
/** Resumable workers (stopped or paused by the owner or the host, not resumed yet) carried on; newest kept. */
export const WORKERS_CARRY_MAX = 20;
const SAFE_ID = /^[\w-]+$/;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Cuts `s` to at most `max` UTF-8 bytes without splitting a character. */
export const capBytes = (s: string, max: number) => s.slice(0, new TextEncoder().encodeInto(s, new Uint8Array(max)).read);

function carriedPath(managerId: string): string {
  if (!SAFE_ID.test(managerId)) throw new Error(`carried workers: invalid manager id ${JSON.stringify(managerId)}`);
  return join(hostDir(), "workers", `${managerId}.carried.json`);
}

const isCarried = (w: unknown): w is CarriedWorker => {
  const { view, brief } = (w ?? {}) as Partial<CarriedWorker>;
  return typeof view?.taskId === "string" && typeof view.status === "string" && typeof brief?.prompt === "string" && typeof brief.type === "string";
};

/** The saved workers of `managerId` (none when there is no file); throws with the path on an unreadable or bad file. */
export function loadCarried(managerId: string): CarriedWorker[] {
  const path = carriedPath(managerId);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`read carried workers ${path}: ${msg(err)}`, { cause: err });
  }
  let data: { version?: unknown; workers?: unknown };
  try {
    data = JSON.parse(text) as typeof data;
  } catch (err) {
    throw new Error(`parse carried workers ${path}: ${msg(err)}`, { cause: err });
  }
  if (data?.version !== 1 || !Array.isArray(data.workers)) throw new Error(`carried workers ${path}: not a version 1 file`);
  return data.workers.filter(isCarried).slice(-WORKERS_CARRY_MAX);
}

/** Saves the newest `WORKERS_CARRY_MAX` of `list` (prompts capped) atomically; an empty list removes the file. */
export function saveCarried(managerId: string, list: CarriedWorker[]): void {
  const workers = list.slice(-WORKERS_CARRY_MAX).map((w) => ({ view: w.view, ...(w.noted ? { noted: true } : {}), brief: { ...w.brief, prompt: capBytes(w.brief.prompt, WORKER_PROMPT_MAX_BYTES) } }));
  writeWorkersJson(carriedPath(managerId), workers.length ? { version: 1, workers } : null);
}
