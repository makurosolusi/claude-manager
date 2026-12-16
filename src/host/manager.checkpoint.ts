import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { childPaths } from "./chat.stdio.ts";
import { HANDOFF_VERSION, type ChildMeta, type ChildSnapshot, type HandoffFile } from "./host.handoff.types.ts";
import type { LiveChild } from "./manager.types.ts";

// A chat child's handoff, written ahead of time. A graceful restart writes `handoff.json` as the old host stops; a host
// that froze and was killed (autopilot, host.ensure.ts) never gets to. So the host keeps `checkpoint.json` next to it,
// rewritten at spawn and at every turn change, and the next host adopts the child from it the same way (it replays the
// child's output from the checkpoint's offset, so the gap's events are handled, some of them a second time).

const CHECKPOINT_FILE = "checkpoint.json";
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** `host/chat/<id>/checkpoint.json`. */
export const checkpointPath = (id: string): string => join(childPaths(id).dir, CHECKPOINT_FILE);

/** The `handoff.json` body of `l`'s child at `snap` (shared by the graceful handoff and the checkpoint). */
export function handoffFileOf(id: string, l: LiveChild, snap: ChildSnapshot, approvalIds: Record<string, string>): HandoffFile {
  const meta = JSON.parse(readFileSync(childPaths(id).meta, "utf8")) as ChildMeta;
  return {
    ...snap, v: HANDOFF_VERSION, id, pid: meta.pid, startMs: meta.startMs, notified: snap.pending.map((r) => r.requestId), approvalIds,
    workers: l.workers.save(), turnOpen: l.turnOpen, activeAt: l.activeAt, savedAt: Date.now(),
  };
}

/** Writes `file` to `path` atomically (0600). */
export function writeJsonAtomic(path: string, file: HandoffFile): void {
  writeFileSync(`${path}.tmp`, JSON.stringify(file), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

/**
 * Rewrites the manager's checkpoint once the current read pass is over (a microtask: the out-file offset then matches
 * the state). Skipped when `current()` is false by then (the child was replaced or stopped) or the child has no files
 * (pipes, Windows). A failed write is logged: the child keeps running, a forced restart then cuts and resumes it.
 */
export function scheduleCheckpoint(id: string, l: LiveChild, o: { current: () => boolean; approvalIds: () => Record<string, string>; log: (line: string) => void }): void {
  queueMicrotask(() => {
    if (!o.current()) return;
    try {
      const snap = l.child.checkpoint();
      if (snap) writeJsonAtomic(checkpointPath(id), handoffFileOf(id, l, snap, o.approvalIds()));
    } catch (err) {
      o.log(`manager ${id}: writing its checkpoint failed; a forced host restart would cut it: ${msg(err)}`);
    }
  });
}

/** Removes the checkpoint once a boot used it, so a later boot never adopts from a stale one. */
export const dropCheckpoint = (id: string): void => rmSync(checkpointPath(id), { force: true });
