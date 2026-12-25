import type { TraceEvent } from "../supervise/worker.trace.ts";
import { TASK_BODY_MAX, TASK_TITLE_MAX } from "./tasks.types.ts";

// The manager's TaskCreate/TaskUpdate calls as task operations (plan §8 as changed by §18). Pure: trace events in, ops out.
// Confirmed format (§18): the TaskCreate result reads "Task #1 created successfully: <subject>"; TaskUpdate input is {taskId, status, …}.

/** A TaskCreate call whose result line was not read yet. */
export interface PendingCreate {
  title: string;
  body: string;
  /** Epoch ms of the call (its transcript timestamp), when known. */
  at?: number;
}

/** The mirror's per-manager state, kept in task_cursors (epoch, created_n, pending). */
export interface MirrorState {
  managerId: string;
  epoch: number;
  /** The highest TaskCreate number seen in this epoch; the fallback id when a result does not carry one. */
  createdN: number;
  /** Unpaired TaskCreate calls by tool_use id. */
  pending: Record<string, PendingCreate>;
}

/** A parent named in a TaskCreate description: `parent: T-n` (a DB id) or `parent: #n` (this scope). */
export type ParentRef = { id: number } | { ext: string };
export type MirrorStatus = "todo" | "in_progress" | "completed" | "deleted";

export type MirrorOp =
  /** `at`: when the manager made it (the call's timestamp), when known; a Telegram origin depends on it. */
  | { op: "create"; scope: string; extId: string; title: string; body: string; parent: ParentRef | null; at?: number }
  /** `to` maps to machine events: todo/in_progress = E8 mirror, completed = E7, deleted = E9. */
  | { op: "status"; scope: string; extId: string; to: MirrorStatus }
  /** `extId` cannot start until `waitsFor` is done. TaskUpdate can add such a relation, never take one away. */
  | { op: "link"; scope: string; extId: string; waitsFor: string }
  | { op: "fields"; scope: string; extId: string; patch: { title?: string; body?: string; assigneeName?: string } };

/** Mirror scope of a manager's epoch. */
export const scopeOf = (managerId: string, epoch: number) => `${managerId}:${epoch}`;

/** A new epoch (the task list restarts at 1): after /clear or resume changed the transcript path, or a reused TaskCreate number. */
export const nextEpoch = (s: MirrorState): MirrorState => ({ managerId: s.managerId, epoch: s.epoch + 1, createdN: 0, pending: {} });

const CREATED_RE = /Task #(\S+?) created/;
const PARENT_T = /\bparent:\s*T-(\d+)\b/i;
const PARENT_HASH = /\bparent:\s*#(\w+)\b/i;
const STATUS_MAP: Readonly<Record<string, MirrorStatus>> = { pending: "todo", in_progress: "in_progress", completed: "completed", deleted: "deleted" };
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

/** The parent a description names, or null. */
export function parentOf(description: string): ParentRef | null {
  const t = PARENT_T.exec(description);
  if (t) return { id: Number(t[1]) };
  const h = PARENT_HASH.exec(description);
  return h ? { ext: h[1]! } : null;
}

/**
 * Folds one read of the manager transcript. A TaskCreate becomes a create once its result is read (an error result drops it);
 * the id is the number in the result text, else the next counter value. A number that already exists in the scope (`exists`, or
 * created earlier in this read) starts a new epoch. A TaskUpdate's id is taskId ?? id ?? task_id; ids unknown to the DB are the
 * caller's to ignore.
 */
export function mirrorOps(events: readonly TraceEvent[], state: MirrorState, exists: (scope: string, extId: string) => boolean): { ops: MirrorOp[]; state: MirrorState } {
  let s: MirrorState = { ...state, pending: { ...state.pending } };
  const ops: MirrorOp[] = [];
  const made = new Set<string>();
  const known = (extId: string) => made.has(`${s.epoch}:${extId}`) || exists(scopeOf(s.managerId, s.epoch), extId);
  for (const e of events) {
    if (e.kind === "call" && e.name === "TaskCreate") {
      const i = e.input ?? {};
      const title = (str(i.subject) || str(i.description)).slice(0, TASK_TITLE_MAX);
      if (title) s.pending[e.id] = { title, body: str(i.description).slice(0, TASK_BODY_MAX), ...(e.ts !== null ? { at: e.ts } : {}) };
    } else if (e.kind === "result" && s.pending[e.id]) {
      const p = s.pending[e.id]!;
      delete s.pending[e.id];
      if (e.isError) continue;
      const got = CREATED_RE.exec(e.text)?.[1];
      let extId = got ?? String(s.createdN + 1);
      if (known(extId)) {
        s = { ...nextEpoch(s), pending: s.pending };
        if (!got) extId = "1";
      }
      s.createdN = /^\d+$/.test(extId) ? Math.max(s.createdN, Number(extId)) : s.createdN + 1;
      made.add(`${s.epoch}:${extId}`);
      ops.push({ op: "create", scope: scopeOf(s.managerId, s.epoch), extId, title: p.title, body: p.body, parent: parentOf(p.body), ...(p.at !== undefined ? { at: p.at } : {}) });
    } else if (e.kind === "call" && e.name === "TaskUpdate") {
      const i = e.input ?? {};
      const extId = str(i.taskId) || str(i.id) || str(i.task_id);
      if (!extId) continue;
      const scope = scopeOf(s.managerId, s.epoch);
      const patch: Extract<MirrorOp, { op: "fields" }>["patch"] = {};
      if (str(i.subject)) patch.title = str(i.subject).slice(0, TASK_TITLE_MAX);
      if (str(i.description)) patch.body = str(i.description).slice(0, TASK_BODY_MAX);
      if (str(i.owner)) patch.assigneeName = str(i.owner);
      if (Object.keys(patch).length) ops.push({ op: "fields", scope, extId, patch });
      for (const waitsFor of ids(i.addBlockedBy)) ops.push({ op: "link", scope, extId, waitsFor });
      for (const waiting of ids(i.addBlocks)) ops.push({ op: "link", scope, extId: waiting, waitsFor: extId });
      const to = STATUS_MAP[str(i.status)];
      if (to) ops.push({ op: "status", scope, extId, to });
    }
  }
  return { ops, state: s };
}
