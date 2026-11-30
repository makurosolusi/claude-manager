import { CliError } from "../cli.error.ts";
import type { Subscribers } from "./host.dispatch.ts";
import type { HostHandlers } from "./host.socket.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { ManagerRegistry } from "./manager.registry.ts";

// Terminal-mode verbs (v0.6.2): `mode`, `term.*` and the PTY hook's `approval.request` relay. Bytes travel base64 on the
// NDJSON socket. Viewing never spawns; only taking the keyboard wakes a suspended terminal manager.

/** Largest decoded `term.input` chunk (one PTY write). */
export const TERM_INPUT_MAX_BYTES = 64 * 1024;
export const TERM_COLS_MAX = 500;
export const TERM_ROWS_MAX = 200;
/** Relay approvals one manager may have waiting at once; past it the hook prints nothing and the TUI dialog decides. */
export const RELAY_PENDING_MAX = 8;
const TOO_MANY_REQUESTS = 429;

export type TermRegistry = Pick<ManagerRegistry, "status" | "terminal" | "setMode" | "resume" | "relayApproval" | "resolveTerminal">;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const conflict = (m: string) => new CliError(m, 1, "conflict");

function str(args: unknown, key: string): string {
  const v = isRecord(args) ? args[key] : undefined;
  if (typeof v !== "string" || !v) throw new CliError(`${key} must be a non-empty string`);
  return v;
}

function int(args: Record<string, unknown>, key: string, max: number): number {
  const v = args[key];
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > max) throw new CliError(`${key} must be an integer from 1 to ${max}`);
  return v;
}

/**
 * `mode`, `term.*` and `approval.request`. `subscribers` are the term viewers (they get `pty.keyboard` broadcasts);
 * `stopping` is true once the host shuts down, so a relay cut off by the socket closing is not audited as a terminal answer.
 */
export function termHandlers(reg: TermRegistry, subscribers: Subscribers, stopping: () => boolean = () => false): HostHandlers {
  /** 404 unknown, 409 chat mode. */
  const terminalRecord = (args: unknown): ManagerRecord => {
    const rec = reg.status(str(args, "managerId")).manager;
    if (rec.mode !== "terminal") throw conflict(`manager ${rec.id} is not in terminal mode`);
    return rec;
  };
  /** The live PTY, else 409. */
  const live = (rec: ManagerRecord) => {
    const t = reg.terminal(rec.id);
    if (!t) throw conflict(`manager ${rec.id} has no live terminal`);
    return t;
  };
  /** 409 unless `by` holds the keyboard. */
  const holding = (rec: ManagerRecord, by: string) => {
    const t = live(rec);
    const holder = t.keyboardHolder();
    if (holder !== by) throw conflict(holder ? `keyboard held by ${holder}` : "take the keyboard first");
    return t;
  };

  /** In-flight `approval.request`s per manager. */
  const relaying = new Map<string, number>();

  return {
    mode: async (args) => {
      if (args.mode !== "chat" && args.mode !== "terminal") throw new CliError('mode must be "chat" or "terminal"');
      return reg.setMode(str(args, "managerId"), args.mode, str(args, "by"), args.force === true);
    },
    "term.subscribe": (args, ctx) => {
      const rec = terminalRecord(args);
      const t = live(rec);
      const snap = t.snapshot();
      ctx.push({ type: "pty.snapshot", managerId: rec.id, ...snap });
      const offData = t.onData((data) => ctx.push({ type: "pty", managerId: rec.id, data }));
      const offExit = t.onExit((reason) => ctx.push({ type: "pty.exit", managerId: rec.id, reason }));
      const offKeys = subscribers.add(rec.id, ctx.push);
      ctx.onClose(() => (offData(), offExit(), offKeys()));
      return { subscribed: true, cols: snap.cols, rows: snap.rows };
    },
    "term.input": (args) => {
      const rec = terminalRecord(args);
      const by = str(args, "by");
      const data = Buffer.from(str(args, "data"), "base64");
      if (data.byteLength > TERM_INPUT_MAX_BYTES) throw new CliError(`data is over ${TERM_INPUT_MAX_BYTES} bytes`);
      // False = the hold queue is full or the PTY closed (the holder was checked above).
      return { accepted: holding(rec, by).write(data, by) };
    },
    "term.resize": (args) => {
      const rec = terminalRecord(args);
      const by = str(args, "by");
      const cols = int(args, "cols", TERM_COLS_MAX);
      const rows = int(args, "rows", TERM_ROWS_MAX);
      return { ok: holding(rec, by).resize(cols, rows, by) };
    },
    "term.keyboard": async (args) => {
      const rec = terminalRecord(args);
      const by = str(args, "by");
      if (typeof args.take !== "boolean") throw new CliError("take must be a boolean");
      // Taking the keyboard of a suspended terminal manager resumes it (409 at the cap); releasing never spawns.
      if (args.take && !reg.terminal(rec.id)) await reg.resume(rec.id);
      const t = live(rec);
      const before = t.keyboardHolder();
      const holder = t.take(by, args.take);
      if (holder !== before) subscribers.emit({ type: "pty.keyboard", managerId: rec.id, holder });
      return { holder };
    },
    "approval.request": async (args, ctx) => {
      const managerId = str(args, "sessionId");
      terminalRecord({ managerId }); // 404 unknown, 409 chat mode
      const open = relaying.get(managerId) ?? 0;
      if (open >= RELAY_PENDING_MAX) throw new CliError(`manager ${managerId} has ${open} approvals waiting`, TOO_MANY_REQUESTS, "conflict");
      const toolName = str(args, "toolName");
      const input = isRecord(args.input) ? args.input : {};
      const agentId = typeof args.agentId === "string" && args.agentId ? args.agentId : undefined;
      const agentType = typeof args.agentType === "string" && args.agentType ? args.agentType : undefined;
      const permissionMode = typeof args.permissionMode === "string" && args.permissionMode ? args.permissionMode : undefined;
      const { approval, wait } = reg.relayApproval(managerId, { toolName, input, ...(agentId ? { agentId } : {}), ...(agentType ? { agentType } : {}), ...(permissionMode ? { permissionMode } : {}) });
      // The hook drops the connection when the TUI's own dialog answered first: that answer wins.
      let settled = false;
      ctx.onClose(() => !settled && reg.resolveTerminal(approval.id, stopping()));
      relaying.set(managerId, open + 1);
      try {
        return await wait;
      } finally {
        settled = true;
        const left = (relaying.get(managerId) ?? 1) - 1;
        if (left > 0) relaying.set(managerId, left);
        else relaying.delete(managerId);
      }
    },
  };
}
