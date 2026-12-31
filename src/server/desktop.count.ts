import type { createOpened, Opened } from "../desktop/desktop.opened.ts";
import type { WindowId } from "../desktop/desktop.windows.ts";
import type { BrokerDeps } from "./desktop.deps.ts";

// A program an agent just started may bring back a draft of the owner in the very step of cmd+n. The window of that step comes too, so one
// window that nobody recorded means that nobody can say which one the agent's is.

export function createCount(deps: Pick<BrokerDeps, "windows">, opened: ReturnType<typeof createOpened>) {
  /** Programs that a list started, or may have. */
  const young = new Set<number>();
  /** Every window recorded for an agent, also when it is closed: its program may keep it. */
  const ours = new Set<string>();
  /** Windows that were once on the screen. Programs hold others that never are, and those do not count. */
  const shown = new Set<number>();

  /** What is on the screen now, front to back. */
  function seen(): WindowId[] | null {
    const now = deps.windows(true);
    now?.forEach((w) => shown.add(w.id));
    return now;
  }
  const fits = (e: Opened, all: WindowId[]) => all.every((w) => w.pid !== e.pid || !shown.has(w.id) || ours.has(`${e.agent} ${w.id}`));

  return {
    young, seen,
    own: (agent: string, windowId: number) => void ours.add(`${agent} ${windowId}`),
    /** Between two lists: a window too many counts also when it is closed again. */
    count(all: WindowId[]): void {
      seen();
      for (const e of opened.all()) if (e.young && e.made && !fits(e, all)) opened.extra(e.pid);
    },
    /** Nothing too many is there now. To be asked before its window is closed: the question about saving is a window too. */
    counted(e: Opened): boolean {
      if (!e.young) return true;
      const all = seen() && deps.windows(false);
      return !!all && fits(e, all);
    },
  };
}
