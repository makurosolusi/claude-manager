import type { ManagerRecord } from "../../host/host.types.ts";
import type { RowStatus, StatusKey } from "./managers.status.ts";

export type ActionId = "open" | "resume" | "restore" | "fresh" | "stop" | "rename" | "default" | "undefault" | "model" | "mode" | "forget";

export interface RowActions {
  /** The state's main action; the first menu item. */
  primary: ActionId;
  others: ActionId[];
  /** Destructive items, shown in their own menu section. */
  danger: ActionId[];
}

const LIVE: readonly StatusKey[] = ["starting", "working", "needs_you", "stuck"];
const CRASH: readonly StatusKey[] = ["crashed", "crash-loop"];

/** Menu actions for a row by state (docs/ux.md): Open or Resume leads, Forget is always last and apart. */
export function actionsFor(m: Pick<ManagerRecord, "pinned" | "exit">, s: Pick<RowStatus, "key">): RowActions {
  const pin: ActionId = m.pinned ? "undefault" : "default";
  if (s.key === "folder-missing") return { primary: "forget", others: [], danger: [] };
  if (CRASH.includes(s.key)) return { primary: m.exit?.reason === "missing-transcript" ? "restore" : "resume", others: ["fresh", "open"], danger: ["forget"] };
  if (s.key === "ended") return { primary: "resume", others: ["open"], danger: ["forget"] };
  if (LIVE.includes(s.key)) return { primary: "open", others: ["stop", "rename", pin, "model"], danger: ["forget"] };
  if (s.key === "idle") return { primary: "open", others: ["stop", "rename", pin, "model", "mode"], danger: ["forget"] };
  return { primary: "resume", others: ["open", "rename", pin, "model", "mode"], danger: ["forget"] };
}

/** Stopping asks first when it would cut a turn or running workers short; an idle manager stops at once. */
export const stopNeedsConfirm = (m: Pick<ManagerRecord, "status">, workers: number): boolean =>
  workers > 0 || m.status === "working" || m.status === "starting";

export const ACTION_LABEL: Record<ActionId, string> = {
  open: "Open", resume: "Resume", restore: "Restore from backup", fresh: "Start fresh with project memory", stop: "Stop", rename: "Rename",
  default: "Make default", undefault: "Remove default", model: "Model", mode: "Switch mode", forget: "Forget",
};

export const FORGET_TITLE = "Forget this manager?";
export const FORGET_BODY = "Stops it if running and removes it from this list, along with its default-for-project setting and any temporary permissions it gave. Its conversation stays in Sessions, and its decisions and project memory are kept.";
export const FORGET_LABEL = "Forget manager";
export const STOP_TITLE = "Stop this manager?";
export const STOP_LABEL = "Stop manager";
export const stopBody = (workers: number): string =>
  workers > 0
    ? `The current turn ends and its ${workers} running ${workers === 1 ? "worker stops" : "workers stop"}. You can resume it later.`
    : "The current turn ends. You can resume it later.";
