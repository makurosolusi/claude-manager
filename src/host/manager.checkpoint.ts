import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { childPaths } from "./chat.stdio.ts";
import { HANDOFF_VERSION, type ChildMeta, type ChildSnapshot, type HandoffFile } from "./host.handoff.types.ts";
import type { LiveChild } from "./manager.types.ts";

// A chat child's handoff, written ahead of time. A graceful restart writes `handoff.json` as the old host stops; a host
// that froze and was killed (autopilot, host.ensure.ts) never gets to. So the host keeps `checkpoint.json` next to it,
// rewritten at spawn and at every turn change, and the next host adopts the child from it the same way: it replays the
// child's output from the checkpoint's offset. The ring stays in: it is the chat history clients get on connect, and
// the replay only rebuilds what came after the offset. Approvals the old host answered in the gap are not raised again
// (`answeredRequests`); a turn end is replayed only if the host froze while that turn's checkpoint was being written.

const CHECKPOINT_FILE = "checkpoint.json";
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const errCode = (err: unknown) => (err as NodeJS.ErrnoException)?.code;

/** `host/chat/<id>/checkpoint.json`. */
export const checkpointPath = (id: string): string => join(childPaths(id).dir, CHECKPOINT_FILE);

/** The `handoff.json` body of `l`'s child at `snap` (shared by the graceful handoff and the checkpoint). */
export function handoffFileOf(id: string, l: LiveChild, snap: ChildSnapshot, approvalIds: Record<string, string>, approvalClocks: HandoffFile["approvalClocks"] = {}): HandoffFile {
  const meta = JSON.parse(readFileSync(childPaths(id).meta, "utf8")) as ChildMeta;
  return {
    ...snap, v: HANDOFF_VERSION, id, pid: meta.pid, startMs: meta.startMs, notified: snap.pending.map((r) => r.requestId), approvalIds, approvalClocks,
    workers: l.workers.save(), turnOpen: l.turnOpen, activeAt: l.activeAt, savedAt: Date.now(),
  };
}

/** Writes `file` to `path` atomically (0600). */
export function writeJsonAtomic(path: string, file: HandoffFile): void {
  writeFileSync(`${path}.tmp`, JSON.stringify(file), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

/** Writes `data` to `path` off the main thread: a temp file, then a rename. Never creates the chat dir (a gone dir is a stopped child). */
export type CheckpointWrite = (path: string, data: string) => Promise<void>;
const writeAsync: CheckpointWrite = async (path, data) => {
  await writeFile(`${path}.tmp`, data, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
};

export interface CheckpointOptions {
  /** False once the child was replaced or the host is closing: nothing is written. */
  current: () => boolean;
  approvalIds: () => Record<string, string>;
  approvalClocks?: () => HandoffFile["approvalClocks"];
  log: (line: string) => void;
  /** Test seam: the file write. */
  write?: CheckpointWrite;
}

/** Per manager: the snapshot waiting for this tick, and the write queue (one in flight; the latest waiting body wins). */
const due = new Map<string, { l: LiveChild; o: CheckpointOptions }>();
const queues = new Map<string, { next: string | null }>();

/**
 * Rewrites the manager's checkpoint. The snapshot is taken once the current read pass is over (a microtask: the out-file
 * offset then matches the state; calls in one tick share it), and written asynchronously, at most one write in flight
 * per manager, the latest snapshot winning. Pipes and Windows have no files and write nothing.
 */
export function scheduleCheckpoint(id: string, l: LiveChild, o: CheckpointOptions): void {
  const queued = due.has(id);
  due.set(id, { l, o });
  if (queued) return;
  queueMicrotask(() => {
    const d = due.get(id)!;
    due.delete(id);
    if (!d.o.current()) return;
    let data: string;
    try {
      const snap = d.l.child.checkpoint();
      if (!snap) return;
      data = JSON.stringify(handoffFileOf(id, d.l, snap, d.o.approvalIds(), d.o.approvalClocks?.()));
    } catch (err) {
      // ENOENT: the child exited between the event and now and its chat dir (meta.json) is gone; nothing to keep.
      if (errCode(err) !== "ENOENT") d.o.log(`manager ${id}: taking its checkpoint failed; a forced host restart would cut it: ${msg(err)}`);
      return;
    }
    enqueue(id, data, d.o);
  });
}

function enqueue(id: string, data: string, o: CheckpointOptions): void {
  const q = queues.get(id);
  if (q) return void (q.next = data); // a write is in flight: this body replaces any older one waiting
  const mine = { next: data as string | null };
  queues.set(id, mine);
  void (async () => {
    for (let body = mine.next; body !== null; body = mine.next) {
      mine.next = null;
      try {
        await (o.write ?? writeAsync)(checkpointPath(id), body);
      } catch (err) {
        // ENOENT: the child exited while the write ran and its chat dir was removed; a checkpoint for it is not wanted.
        if (errCode(err) !== "ENOENT") o.log(`manager ${id}: writing its checkpoint failed; a forced host restart would cut it: ${msg(err)}`);
      }
    }
    queues.delete(id);
  })();
}

/** Request ids of the approvals the host answered on the child's stdin (`stdin.log`); none when the log is gone. */
export function answeredRequests(id: string): Set<string> {
  let log: string;
  try {
    log = readFileSync(childPaths(id).inLog, "utf8");
  } catch (err) {
    if (errCode(err) === "ENOENT") return new Set();
    throw new Error(`read the stdin log of manager ${id}: ${msg(err)}`, { cause: err });
  }
  const ids = new Set<string>();
  // Written by chat.permission.ts / chat.control.ts as `{"type":"control_response","response":{"subtype":…,"request_id":…`.
  for (const m of log.matchAll(/^\{"type":"control_response","response":\{"subtype":"[a-z_]+","request_id":"([^"]+)"/gm)) ids.add(m[1]!);
  return ids;
}

/** Removes the checkpoint once a boot used it, so a later boot never adopts from a stale one. */
export const dropCheckpoint = (id: string): void => rmSync(checkpointPath(id), { force: true });
