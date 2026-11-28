import type { PolicyRequest } from "../policy/policy.types.ts";

/** Manager lifecycle status (PLAN/10 §4.2). */
export type ManagerStatus = "starting" | "working" | "needs_you" | "waiting" | "suspended" | "stuck" | "exited";
/** Why a manager's process ended (PLAN/10 §4.2). */
export type ExitReason = "owner" | "reaped" | "crash" | "crash-loop" | "crash-unsafe" | "startup-failed" | "bg-session" | "host-restart";

/** One manager session the host owns (PLAN/10 §4.2). */
export interface ManagerRecord {
  /** Claude session UUID (also the URL id). */
  id: string;
  cwd: string;
  /** §7.4 key of the git root. */
  projectKey: string;
  /** Main agent, default "manager". */
  agent: string;
  mode: "chat" | "terminal";
  pinned: boolean;
  /** Found once after init. */
  transcriptPath: string | null;
  createdAt: string;
  lastEventAt: string | null;
  pid: number | null;
  exit: { code: number | null; signal: string | null; at: string; reason: ExitReason; detail?: string } | null;
  /** ISO times of automatic resumes, pruned to the crash window. */
  restarts: string[];
  forkedFrom?: string;
}

/** `host/state.json` (PLAN/10 §4.2). */
export interface HostState {
  version: 1;
  managers: ManagerRecord[];
  /** projectKey -> sessionId. */
  pins: Record<string, string>;
}

/** Answer to `ping`. */
export interface PingResult {
  pid: number;
  startedAt: string;
  uptimeMs: number;
  managers: number;
  version: string;
}

/** Agent SDK permission callback result (PLAN/10 §2.1). */
export type PermissionDecision =
  | { behavior: "allow"; updatedInput: Record<string, unknown> }
  | { behavior: "deny"; message: string };

/** Answer to `policy.request`; validation failures come back as an error reply whose message is the tool error. */
export type PolicyRequestReply = { status: "filed"; id: string; message: string } | { status: "answered"; message: string };

type Empty = Record<string, never>;
type ById = { managerId: string };

/**
 * Every host socket verb (PLAN/10 §12) with its args and result. Device verbs are not here: the dashboard owns devices.
 * Payloads typed `unknown` belong to the workers that implement them (approvals, brain); they narrow on their side.
 */
export interface HostVerbs {
  ping: { args: Empty; result: PingResult };
  list: { args: Empty; result: { managers: ManagerRecord[] } };
  start: { args: { cwd: string; prompt?: string; agent?: string; separate?: boolean }; result: ManagerRecord };
  send: { args: ById & { text: string; uuid: string }; result: { accepted: true } };
  interrupt: { args: ById; result: { accepted: true } };
  stop: { args: ById; result: ManagerRecord };
  pin: { args: ById & { pinned?: boolean }; result: ManagerRecord };
  recover: { args: ById & { how: "resume" | "vault" | "brain" }; result: ManagerRecord };
  checkpoint: { args: ById; result: ManagerRecord };
  /** The connection then receives `{ type: "event" }` lines until it closes or unsubscribes. */
  subscribe: { args: ById; result: { subscribed: true } };
  unsubscribe: { args: ById; result: { subscribed: false } };
  approvals: { args: { history?: boolean }; result: { items: unknown[] } };
  "approval.request": {
    args: { sessionId: string | null; toolName: string; input: Record<string, unknown>; toolUseId?: string; agentId?: string };
    result: PermissionDecision;
  };
  "approval.answer": {
    args: { approvalId: string; decision: "allow" | "deny"; message?: string; answers?: Record<string, string>; response?: string; by: string };
    result: unknown;
  };
  "policy.request": {
    args: { managerId: string | null; changes: unknown; reason: string; blocked?: { worker?: string; tool?: string } };
    result: PolicyRequestReply;
  };
  policyRequests: { args: Empty; result: { items: PolicyRequest[] } };
  policyAnswer: { args: { id: string; decision: "approve" | "temporary" | "deny"; message?: string; by: string }; result: PolicyRequest };
  "brain.get": { args: { key: string }; result: unknown };
  "brain.put": { args: { key: string; sections: unknown; etag: string }; result: unknown };
  "brain.item": { args: { key: string; itemId: string; pinned?: boolean; undo?: boolean }; result: unknown };
  continue: { args: { sessionId: string; how: "resume" | "takeover" | "fork"; confirm: true }; result: ManagerRecord };
  /** Graceful stop: the daemon replies, then runs `onShutdown` and exits. */
  shutdown: { args: Empty; result: { stopping: true } };
}

export type HostVerb = keyof HostVerbs;
export type HostArgs<V extends HostVerb> = HostVerbs[V]["args"];
export type HostResult<V extends HostVerb> = HostVerbs[V]["result"];
export const HOST_VERBS = [
  "ping", "list", "start", "send", "interrupt", "stop", "pin", "recover", "checkpoint", "subscribe", "unsubscribe",
  "approvals", "approval.request", "approval.answer", "policy.request", "policyRequests", "policyAnswer",
  "brain.get", "brain.put", "brain.item", "continue", "shutdown",
] as const satisfies readonly HostVerb[];

/** A request as sent by `hostCall` (no id yet). */
export type HostCall = { [V in HostVerb]: { verb: V; args: HostArgs<V> } }[HostVerb];
/** One request line on the socket. */
export type HostRequest = { [V in HostVerb]: { id: string; verb: V; args: HostArgs<V> } }[HostVerb];

/** One reply line; `status` is HTTP-like (400, 404, 409, 413, 500, 501). */
export type HostResponse<V extends HostVerb = HostVerb> =
  | { type: "reply"; id: string; ok: true; result: HostResult<V> }
  | { type: "reply"; id: string | null; ok: false; status: number; error: string };

/** Pushed to subscribers (mirrors the WebSocket frames of PLAN/10 §12). `ev` payloads come from `chat.events.ts`. */
export type HostEvent =
  | { type: "snapshot"; managerId: string; events: unknown[] }
  | { type: "ev"; managerId: string; ev: unknown }
  | { type: "status"; managerId: string; status: ManagerStatus; manager: ManagerRecord }
  | { type: "approval"; managerId: string; approval: unknown }
  | { type: "resolved"; managerId: string; approvalId: string; decision: string; by: string }
  | { type: "inbox"; count: number }
  | { type: "health"; managerId: string; health: unknown };

/** Any line the host writes. */
export type HostWireMessage = HostResponse | { type: "event"; event: HostEvent };
