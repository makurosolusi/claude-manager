/**
 * T-838: the manager drives the owner's open dashboard tab (open, point, click for him), dashboard only.
 * Contract shared by the host verbs (Track A), the server relay (Track B) and the tab executor (Track C).
 * Plan: docs/plans/manager-drives-dashboard-t838.md
 */

export const DRIVE_VERBS = ["ui.drive", "ui.drive.done"] as const;
/** The verbs host.show.ts serves (`ui.drive` rides along there). Kept here, not in host.show.ts, so host.types.ts and the web
 *  bundle that imports it never pull the host's node:fs code. */
export const SHOW_VERBS = ["ui.show", ...DRIVE_VERBS] as const;

export const DRIVE_OPS = ["look", "go", "point", "scroll", "open", "click", "set", "back", "undo", "type", "key", "plan"] as const;
export type DriveOp = (typeof DRIVE_OPS)[number];
/** Ops that only look and move (T-857): a plan made of these alone runs without the owner's Run. */
export const DRIVE_SAFE_OPS: readonly DriveOp[] = ["look", "go", "point", "scroll", "open"];

export const DRIVE_SCROLL = ["up", "down", "top", "bottom"] as const;
export type DriveScroll = (typeof DRIVE_SCROLL)[number];

/** Keys the `key` op presses (#266): no shortcuts, no typing. */
export const DRIVE_KEYS = ["Enter", "Tab", "Escape"] as const;
export type DriveKey = (typeof DRIVE_KEYS)[number];
/** What a submit or key visibly did: the route or a live page URL moved, the field's value changed, or nothing seen. */
export type DriveEffect = "navigated" | "changed" | "none";
/** How long the tab watches for that effect after a submit or key. */
export const DRIVE_EFFECT_WAIT_MS = 1_500;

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
  /** point: highlight this text inside the target. */
  text?: string;
  /** point: the table cell at this row label and column header inside the target. */
  cell?: DriveCell;
  /** plan: the steps, run in order after one confirmation (no nested plan). */
  steps?: DriveStep[];
  /** type: press Enter after the text (a trailing new line in the text means the same). */
  submit?: boolean;
  /** key: the key to press on the target, or on the focused element without one. */
  key?: DriveKey;
};

export type DriveCell = { row: string; col: string };
/** One step of a plan. */
export type DriveStep = Omit<DriveArgs, "managerId" | "steps">;
/** What one plan step did; the plan's single snapshot is on the DriveResult. */
export type DriveStepResult = { op: DriveOp; ok: boolean; done?: string; error?: DriveError; detail?: string; effect?: DriveEffect };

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
  /** After a submit or key: what visibly changed; "none" comes with a detail telling the manager to look. */
  effect?: DriveEffect;
  /** plan: one result per step that ran, in order. */
  steps?: DriveStepResult[];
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
export const DRIVE_PLAN_MAX = 8;
/** Characters one `type` op may write. */
export const DRIVE_TYPE_MAX = 2000;
/** How long the plan card waits for the owner's Run before it counts as Cancel. */
export const DRIVE_PLAN_CONFIRM_MS = 60_000;

/** Whether a plan's steps need the owner's Run first (any step that changes something). */
export const planNeedsConfirm = (steps: readonly Pick<DriveStep, "op">[]): boolean => steps.some((s) => !DRIVE_SAFE_OPS.includes(s.op));

/** How long the tab may take for these args: one tab timeout per plan step, plus the owner's confirm window when asked. */
export function driveTabWaitMs(a: Pick<DriveArgs, "op" | "steps">): number {
  if (a.op !== "plan" || !a.steps?.length) return DRIVE_TAB_TIMEOUT_MS;
  return a.steps.length * DRIVE_TAB_TIMEOUT_MS + (planNeedsConfirm(a.steps) ? DRIVE_PLAN_CONFIRM_MS : 0);
}

/** How long the host (and a host client) waits for these args: the tab's wait plus the host's margin. */
export const driveHostWaitMs = (a: Pick<DriveArgs, "op" | "steps">): number => driveTabWaitMs(a) + DRIVE_HOST_TIMEOUT_MS - DRIVE_TAB_TIMEOUT_MS;
