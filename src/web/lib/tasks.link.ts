import { useSyncExternalStore } from "react";
import { parseHash } from "./hash.route.ts";
import { tasksHref } from "./tasks.route.ts";

const onHash = (fn: () => void) => (addEventListener("hashchange", fn), () => removeEventListener("hashchange", fn));
const hashNow = () => (typeof location === "undefined" ? "" : location.hash);

/**
 * A link into the Tasks view from somewhere on the page (the Work card, the Work board, a shell's task). It keeps the project and the
 * chat that are open, so Back / close on Tasks returns to that chat instead of a new one. `extra` are the Tasks params (e.g. `task`).
 */
export function useTasksLink(): (extra?: Record<string, string>) => string {
  const hash = useSyncExternalStore(onHash, hashNow, hashNow);
  return (extra = {}) => {
    const { path, params } = parseHash(hash);
    return tasksHref(params, extra, path);
  };
}
