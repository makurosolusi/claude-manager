import type { ExitReason, ManagerRecord } from "./host.types.ts";

// The watchdog's eye on managers without a child: one that stays suspended with open tasks, and not by its owner's
// stop or the idle reaper, gets one alert per episode (one suspend = one exit time). Never repeats for the same episode.

/** How long a manager may stay suspended with open tasks before the alert. */
export const SUSPENDED_ALERT_MIN = 10;
const MS_PER_MIN = 60_000;
/**
 * Suspends nobody chose: a host interrupt, the budget, a host restart that was not resumed, a restart that did not start
 * again, and a chat the connection failover parked (every Claude connection out) that is still not resumed.
 */
const WATCHED: readonly ExitReason[] = ["cut", "budget", "host-restart", "restart", "connection"];

export interface SuspendWatchDeps {
  list: () => ManagerRecord[];
  /** Open tasks assigned to the manager. */
  openTasks: (managerId: string) => number;
  /** Sends the alert (owner notification and node report). */
  alert: (rec: ManagerRecord, openTasks: number) => void;
  now?: () => number;
  afterMin?: number;
}

/** Call `tick` on the watchdog cadence; it returns the ids alerted this tick. */
export class SuspendWatch {
  private alerted = new Set<string>();
  constructor(private readonly d: SuspendWatchDeps) {}

  tick(): string[] {
    const now = (this.d.now ?? Date.now)();
    const afterMs = (this.d.afterMin ?? SUSPENDED_ALERT_MIN) * MS_PER_MIN;
    const episodes = new Set<string>();
    const fired: string[] = [];
    for (const m of this.d.list()) {
      if (m.status !== "suspended" || !m.exit || !WATCHED.includes(m.exit.reason)) continue;
      const key = `${m.id}@${m.exit.at}`;
      episodes.add(key);
      // `exit.stillOpen` is the persisted mark of an alert sent (`hostSuspendWatch`): a host restart does not repeat it.
      // An armed automatic resume (`resumeAt`: a crash or cut resume, a parked chat's reset) counts as progress: the grace
      // time runs from it, so a long rate-limit outage that parks and resumes a chat by itself alerts only if a resume is missed.
      const since = Math.max(Date.parse(m.exit.at), m.resumeAt ? Date.parse(m.resumeAt) || 0 : 0);
      if (this.alerted.has(key) || m.exit.stillOpen !== undefined || now - since < afterMs) continue;
      const open = this.d.openTasks(m.id);
      if (open === 0) continue;
      this.alerted.add(key);
      this.d.alert(m, open);
      fired.push(m.id);
    }
    // Episodes that ended (resumed, forgotten, a newer exit) are dropped, so the set never grows without bound.
    this.alerted = new Set([...this.alerted].filter((k) => episodes.has(k)));
    return fired;
  }
}
