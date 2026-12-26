import { loadConfigSync } from "../config/config.store.ts";
import { clockOf, inSleepDir } from "../policy/policy.sleep.ts";
import type { SleepScope } from "../policy/policy.types.ts";
import type { SleepEvent } from "../policy/sleep.events.ts";
import { callNameOf } from "../web/lib/manager.callname.ts";
import { realOr } from "./host.sleep.ts";
import type { ManagerRecord } from "./manager.record.ts";

// The live sleep notice: when sleep turns on, off, is extended or ends by its timer, every live manager it covers gets one
// "[claude-manager] ..." app turn at once (an idle one is woken by it), instead of learning it only at its next spawn.
// It rides on the host's one `sleep` event (host.sleep.ts `sleepVerbs`, once per log line, never replayed after a host
// restart). The per-spawn sleep hooks are `--settings` of the child and cannot change in a running session; the notice and
// the per-call checks (PreToolUse hook, approvals relay) cover a running manager until its next spawn.

/** The sleep window a change is about: whom it covers. */
export interface SleepWindow { projectDir: string; scope?: SleepScope }

export interface SleepNoticeDeps {
  managers: () => ManagerRecord[];
  /** One app turn to a manager (registry.send); spawns nothing for a live child, wakes an idle one. */
  send: (managerId: string, text: string) => Promise<void>;
  /** The window of the change: the current sleep for on/extend, the last ended one for off/expire; null = unknown. */
  window?: () => SleepWindow | null;
  /** True while the budget pauses the manager: it gets no turn. */
  paused?: (managerId: string) => boolean;
  log: (line: string) => void;
}

const MANAGER_PREFIX = "manager:";
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Who started the change, as the notice says it: "owner", "manager <call name>", or words for one that is gone. */
export function starterOf(by: string, managers: readonly ManagerRecord[]): string {
  if (!by.startsWith(MANAGER_PREFIX)) return "owner";
  const m = managers.find((r) => r.id === by.slice(MANAGER_PREFIX.length));
  return m ? `manager ${callNameOf(m)}` : "a manager that is gone";
}

/** The notice text for one sleep change. */
export function sleepNoticeText(e: SleepEvent, starter: string): string {
  const until = e.until ? clockOf(e.until) : "";
  const rules = "don't ask him anything; decide reversible steps yourself, queue the rest, write a sleep report before you stop.";
  switch (e.action) {
    case "on":
      return `[claude-manager] The owner turned sleep mode ON until ${until} (started by ${starter}): ${rules}`;
    case "extend":
      return `[claude-manager] The owner's sleep mode was extended until ${until} (by ${starter}): still ${rules}`;
    case "off":
      return "[claude-manager] The owner turned sleep mode OFF: he is awake; send him the sleep report summary and ask what is queued.";
    case "expire":
      return `[claude-manager] Sleep mode ended on its own at ${until} (its timer ran out): the owner may be awake; send him the sleep report summary and ask what is queued.`;
  }
}

/** The window from config.json: `policy.sleep` while asleep, else `policy.lastSleep`. */
export function configWindow(e: SleepEvent): SleepWindow | null {
  const policy = loadConfigSync().policy;
  const w = e.action === "on" || e.action === "extend" ? policy?.sleep : policy?.lastSleep;
  return w ? { projectDir: w.projectDir, ...(w.scope ? { scope: w.scope } : {}) } : null;
}

/** True when a sleep with window `w` covers a manager in `cwd`: every manager for scope "all", else those in its project. */
export const coversManager = (w: SleepWindow, cwd: string, log: (line: string) => void): boolean =>
  (w.scope ?? "all") === "all" || inSleepDir(realOr(cwd, log), w.projectDir);

/**
 * The notifier the host calls with each `sleep` event: one notice per change (a repeat of the same action, end and time is
 * dropped), to each live manager the sleep covers, except the manager that made the change. Never throws; returns the ids told.
 */
export function sleepNotifier(d: SleepNoticeDeps): (e: SleepEvent) => Promise<string[]> {
  let last: string | null = null;
  return async (e) => {
    const key = `${e.action}|${e.until ?? ""}|${e.at}`;
    if (key === last) return [];
    last = key;
    let w: SleepWindow | null;
    try {
      w = d.window ? d.window() : configWindow(e);
    } catch (err) {
      d.log(`sleep notice: config unreadable, no manager told of sleep ${e.action}: ${msg(err)}`);
      return [];
    }
    if (!w) return void d.log(`sleep notice: no sleep window for ${e.action}, no manager told`), [];
    const all = d.managers();
    const text = sleepNoticeText(e, starterOf(e.by, all));
    const told: string[] = [];
    for (const m of all) {
      if (m.pid === null || `${MANAGER_PREFIX}${m.id}` === e.by || !coversManager(w, m.cwd, d.log)) continue;
      if (all.some((n) => n.id === m.continuedIn)) continue; // the chat it goes on in is told; a turn here would do the work twice
      if (d.paused?.(m.id)) {
        d.log(`manager ${m.id}: budget-paused, not told of sleep ${e.action}`);
        continue;
      }
      try {
        await d.send(m.id, text);
        told.push(m.id);
      } catch (err) {
        d.log(`manager ${m.id}: sleep ${e.action} notice not delivered: ${msg(err)}`);
      }
    }
    return told;
  };
}
