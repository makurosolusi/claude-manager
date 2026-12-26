// Which links open a task in the window over the Workspace, and the list such a link stands in. Pure.
import { parseHash } from "./hash.route.ts";
import { TASKS_ROUTE, taskOf, tasksPlace } from "./tasks.route.ts";

/** The task a link leads to; null for any other link. */
export function taskOfLink(href: string | null): number | null {
  if (!href?.startsWith("#/")) return null;
  const { path, params } = parseHash(href);
  if (path !== TASKS_ROUTE && !(path === "/workspace" && tasksPlace(params) !== "off")) return null;
  return taskOf(params);
}

/** The tasks Previous and Next walk, from a `data-task-walk="3 7 9"` attribute; only the opened one when there is no such list. */
export function walkOf(attr: string | null | undefined, id: number): number[] {
  const ids = [...new Set((attr ?? "").split(" ").map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  return ids.includes(id) ? ids : [id];
}
