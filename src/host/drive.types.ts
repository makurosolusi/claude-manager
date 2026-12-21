/**
 * T-838: the manager drives the owner's open dashboard tab (open, point, click for him), dashboard only.
 * Contract shared by the host verbs (Track A), the server relay (Track B) and the tab executor (Track C).
 * Plan: docs/plans/manager-drives-dashboard-t838.md
 */

export const DRIVE_OPS = ["look", "go", "point", "scroll", "open", "click", "set", "back", "undo"] as const;
export type DriveOp = (typeof DRIVE_OPS)[number];

export const DRIVE_SCROLL = ["up", "down", "top", "bottom"] as const;
export type DriveScroll = (typeof DRIVE_SCROLL)[number];

/** What a manager asks the tab to do. `target` is a ref from a snapshot: a spot id or `role:Label`. */
export type DriveArgs = {
  op: DriveOp;
  path?: string;
  target?: string;
  value?: string | boolean;
  dir?: DriveScroll;
  /** Shown in the toast, e.g. "opened Settings > Voice". */
  label?: string;
  managerId?: string;
};

export type DriveItem = { ref: string; role: string; label: string; state?: string; locked?: "owner" };

/** What the tab sees: at most 60 items, viewport first, no input values beyond on/off/selected, no password fields. */
export type DriveSnapshot = { route: string; title: string; dialogs: string[]; items: DriveItem[]; more: number };

export type DriveError =
  | "no-tab"
  | "hidden"
  | "off"
  | "not-found"
  | "refused"
  | "unsupported"
  | "busy"
  | "timeout"
  | "bad-args";

export type DriveResult = {
  ok: boolean;
  done?: string;
  error?: DriveError;
  detail?: string;
  snapshot?: DriveSnapshot;
  undoable?: boolean;
};

/** Host -> dashboard event (joins HostEvent). */
export type DriveEvent = { type: "drive"; id: string; by: string; managerId?: string; at: number; args: Omit<DriveArgs, "managerId"> };

/** Tab -> server frames (join ClientFrame). */
export type DriveActiveFrame = { type: "dactive"; visible: boolean };
export type DriveResultFrame = { type: "dresult"; id: string; result: DriveResult };

/** Host verbs. */
export type DriveVerbs = {
  "ui.drive": { args: DriveArgs; result: DriveResult };
  "ui.drive.done": { args: { id: string; result: DriveResult }; result: { ok: true } };
};

export const DRIVE_TAB_TIMEOUT_MS = 6_000;
export const DRIVE_HOST_TIMEOUT_MS = 8_000;
export const DRIVE_MIN_GAP_MS = 400;
export const DRIVE_MAX_PER_MIN = 40;
export const DRIVE_UNDO_DEPTH = 10;
export const DRIVE_SNAPSHOT_MAX = 60;
