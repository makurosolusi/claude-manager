// Where the Workspace Tasks view shows, read from and written to the URL: off, a panel beside the chat (`tasks=1`), or the
// full view (`view=tasks`, also the target of older links). Both keep `chat=`, so closing returns to that chat. Pure, no React.
import { parseTaskRef, taskRef } from "../../tasks/tasks.types.ts";
import { hashHref } from "./hash.route.ts";
import { SCALES, type JourneyRange, type TimelineScale } from "./journey.timeline.scale.ts";

/** Latest moment a link may name (end of the year 9999); later ones are no date. */
const AT_MAX = 253_402_214_400_000;

/** The timeline's unit and centre from the page params (`scale`, `at`); anything bad is the default: days, with today in view. */
export function rangeOf(p: URLSearchParams): JourneyRange {
  const scale = p.get("scale") as TimelineScale;
  const at = p.get("at") ?? "";
  return { scale: SCALES.includes(scale) ? scale : "day", at: /^\d+$/.test(at) && Number(at) <= AT_MAX ? Number(at) : null };
}

/** The params that carry them; defaults are left out. */
export const rangeParams = ({ scale, at }: JourneyRange): Record<string, string> =>
  ({ ...(scale === "day" ? {} : { scale }), ...(at === null ? {} : { at: String(at) }) });

export type TasksPlace = "off" | "panel" | "full";

/** The params the Tasks view owns (its filters, open task and where it shows); closing drops them all. */
const TASK_KEYS = ["view", "tasks", "tab", "mode", "scope", "machines", "manager", "agent", "status", "q", "task", "scale", "at"] as const;
const FILTER_KEYS = TASK_KEYS.filter((k) => k !== "view" && k !== "tasks");

/** Whether the page's params ask for "My requests" as a timeline; the shell lays the window out by the same rule. */
export const isRequestsTimeline = (params: URLSearchParams): boolean => params.get("mode") === "timeline";

/** The task a link opens:`task=T-42`, or the plain `task=42` that notes write; null without one. */
export function taskOf(p: URLSearchParams): number | null {
  const ref = p.get("task") ?? "";
  return parseTaskRef(/^\d+$/.test(ref) ? taskRef(Number(ref)) : ref);
}

/** Where Tasks shows for these page params. */
export function tasksPlace(p: URLSearchParams): TasksPlace {
  if (p.get("view") === "tasks") return "full";
  return p.get("tasks") === "1" ? "panel" : "off";
}

const base = (p: URLSearchParams) => ({ root: p.get("root") ?? undefined, chat: p.get("chat") ?? undefined });
const marker = (place: Exclude<TasksPlace, "off">) => (place === "full" ? { view: "tasks" } : { tasks: "1" });
const filters = (p: URLSearchParams) => Object.fromEntries(FILTER_KEYS.map((k) => [k, p.get(k) ?? undefined]));

/** Back to the chat (or new chat) Tasks was opened from. */
export const closeHref = (p: URLSearchParams): string => hashHref("/workspace", base(p));

/** Leaves Tasks for that chat, replacing the history entry so browser Back does not reopen Tasks. */
export const closeTasks = (p: URLSearchParams, loc: Pick<Location, "replace"> = location): void => loc.replace(closeHref(p));

/** Whether the header offers the chat's Rename, Delete and technical view: not on the full Tasks view, where that chat is not on screen. */
export const chatActionsShown = (place: TasksPlace): boolean => place !== "full";

/** Tasks in `place`, keeping the chat and the current filters. */
export const placeHref = (p: URLSearchParams, place: Exclude<TasksPlace, "off">): string => hashHref("/workspace", { ...base(p), ...marker(place), ...filters(p) });

/** The sidebar entry: opens the panel beside the chat (in the default Board view); when Tasks shows, closes it back to the chat. */
export const toggleHref = (p: URLSearchParams): string => (tasksPlace(p) === "off" ? hashHref("/workspace", { ...base(p), tasks: "1" }) : closeHref(p));

/** The page with the tasks of all projects. */
export const TASKS_ROUTE = "/tasks";

/**
 * A Tasks link with the view's own `extra` params (filters, open task; any `view` in it is replaced by the current place).
 * With `path` = TASKS_ROUTE it stays on the all-projects page, which has no project, chat, place or scope to carry.
 */
export function tasksHref(p: URLSearchParams, extra: Record<string, string>, path?: string): string {
  const { view: _view, ...rest } = extra;
  if (path === TASKS_ROUTE) {
    const { scope: _scope, ...own } = rest;
    return hashHref(TASKS_ROUTE, own);
  }
  const place = tasksPlace(p);
  return hashHref("/workspace", { ...base(p), ...marker(place === "off" ? "full" : place), ...rest });
}

/** Whether Esc closes Tasks: a plain Esc nothing else used, no dialog or menu open, and not typed in a field outside Tasks (the composer keeps its Esc). */
export function escClosesTasks(e: { key: string; defaultPrevented: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }, overlayOpen: boolean, typingOutside: boolean): boolean {
  if (e.key !== "Escape" || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
  return !overlayOpen && !typingOutside;
}

/** What gets Esc before Tasks: a modal dialog, an open menu/popover (tooltips are `popover="manual"` and do not count), or a panel
 * drawn over the page (`data-overlay`: the Work board, a worker's live view), so one Esc closes only the topmost layer. */
export const OVERLAY_OPEN = "dialog[open], [data-overlay], [popover=auto]:popover-open";
