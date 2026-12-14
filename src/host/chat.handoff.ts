import type { MapState } from "./chat.events.ts";
import type { PermissionRequest } from "./chat.permission.ts";
import type { OpenCalls, Ring } from "./chat.ring.ts";
import type { ChildSnapshot } from "./host.handoff.types.ts";

// A ChatProcess's state as a host handoff carries it (`ChatProcess.handoff` writes it, `ChatProcess.reattach` loads it).

/** The plain fields of a chat child that a handoff carries. */
export interface ChildScalars {
  capabilities: string[] | null;
  sessionId: string;
  permissionMode: string;
  stderrTail: string;
}

/** A chat child's state: its own collections (filled in place on restore) and its plain fields. */
export interface ChildState {
  ring: Ring;
  mapState: MapState;
  calls: OpenCalls;
  pending: Map<string, PermissionRequest>;
  /** User turns written and not yet echoed: uuid -> text. */
  unechoed: Map<string, string>;
  scalars: ChildScalars;
}

/** The snapshot at the given byte offsets of the child's out and err files. */
export function snapshotOf(off: { out: number; err: number }, s: ChildState): ChildSnapshot {
  return {
    offset: off.out, errOffset: off.err, ring: s.ring.snapshot(), mapState: { ...s.mapState }, openCalls: s.calls.list(), pending: [...s.pending.values()],
    ...s.scalars, unechoed: [...s.unechoed].map(([uuid, text]) => ({ uuid, text })),
  };
}

/** Loads `snap` into `s`'s collections without publishing anything (clients and the budget saw it already); returns the plain fields to assign. */
export function restoreState(s: ChildState, snap: ChildSnapshot): ChildScalars {
  for (const e of snap.ring) s.ring.push(e);
  s.calls.track({ type: "message", msgId: "", text: "", toolUses: snap.openCalls }); // re-opens the calls without a result
  Object.assign(s.mapState, snap.mapState);
  for (const r of snap.pending) s.pending.set(r.requestId, r);
  for (const u of snap.unechoed) s.unechoed.set(u.uuid, u.text);
  return { capabilities: snap.capabilities, sessionId: snap.sessionId, permissionMode: snap.permissionMode, stderrTail: snap.stderrTail };
}
