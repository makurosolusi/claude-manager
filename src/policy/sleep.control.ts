import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { withFileLock } from "../storage/file.lock.ts";
import type { Caller } from "../control/control.caller.ts";
import { hostCall, HostDownError } from "../host/host.client.ts";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { type PolicyApplyResult, sleepOff, sleepOn, type SleepOnInput } from "./policy.apply.ts";
import { conflict } from "./policy.service.ts";
import { HOUR_MS, SLEEP_AGENT_CHANGES_PER_HOUR, SLEEP_REASON_MAX } from "./policy.sleep.constants.ts";
import { appendSleepEvent, managerChangesSince, type SleepEvent } from "./sleep.events.ts";

// The one entry point that changes sleep mode for the CLI, the dashboard API and the MCP tool: checks the manager's
// reason and rate limit, applies the change (`assertAgentSleep` runs inside the write), logs it, then pokes the host,
// which sends the one `sleep` event (live page, Telegram notice).

export interface SleepChange {
  action: "on" | "off";
  /** For "on": the end (`until` or `for`), scope and project. While asleep, "on" changes the end (an extension). */
  input?: Omit<SleepOnInput, "by" | "reason">;
  reason?: string;
  caller?: Caller;
  expectedEtag?: string;
  devHook?: boolean;
  now?: Date;
}

export interface SleepChanged { result: PolicyApplyResult; event: SleepEvent; /** Set when the host answered with an error: the change stands, the live page and Telegram may miss it. Not set when no host runs. */ notice?: string }

const WHO_DASHBOARD = "dashboard";
/** Lock file that makes one sleep change run at a time; in the protected `sleep` state folder (policy.three.ts STATE), so a worker cannot hold or remove it. */
const SLEEP_LOCK = join("sleep", "change.lock");

/** Validates a manager's reason (required, trimmed, at most SLEEP_REASON_MAX characters); the owner's is optional. */
export function reasonOf(raw: string | undefined, caller: Caller | undefined): string {
  const reason = raw?.trim() ?? "";
  if (reason.length > SLEEP_REASON_MAX) throw new CliError(`sleep: the reason is ${reason.length} characters; the limit is ${SLEEP_REASON_MAX}`);
  if (caller?.agent && !reason) throw new CliError('sleep: a manager must give a reason. Pass --reason "why"');
  return reason;
}

/** Applies one sleep change as `caller` (absent = the owner's dashboard) and records it; see the module comment. */
export async function changeSleep(c: SleepChange): Promise<SleepChanged> {
  const now = c.now ?? new Date();
  const reason = reasonOf(c.reason, c.caller);
  const by = c.caller?.by ?? WHO_DASHBOARD;
  // One change at a time across processes: the rate-limit check, the write and the log line are one step, so managers acting
  // together cannot pass the limit, and a change is never left without its log line.
  const { result, event } = await withFileLock(join(appDir(), SLEEP_LOCK), async () => {
    if (c.caller?.agent && managerChangesSince(now.getTime() - HOUR_MS) >= SLEEP_AGENT_CHANGES_PER_HOUR) {
      conflict(`Managers may change sleep mode ${SLEEP_AGENT_CHANGES_PER_HOUR} times an hour and that is used up. Wait, or ask the owner.`);
    }
    const extending = c.action === "on" && !!(await loadConfig()).policy?.sleep;
    const opts = { expectedEtag: c.expectedEtag, devHook: c.devHook, now, caller: c.caller };
    const done = c.action === "off"
      ? await sleepOff(opts)
      : await sleepOn({ ...c.input!, by, ...(reason ? { reason } : {}) }, opts);
    const sleep = done.config.policy?.sleep;
    try {
      const logged = appendSleepEvent({
        action: c.action === "off" ? "off" : extending ? "extend" : "on", by, reason,
        ...(sleep ? { until: sleep.until, scope: sleep.scope } : {}),
      }, now);
      return { result: done, event: logged };
    } catch (err) {
      // No audit line means no count and no notice: a new sleep is taken back so nothing stands unlogged.
      if (c.action === "on" && !extending) await sleepOff({ ...opts, expectedEtag: undefined, caller: undefined }).catch(() => undefined);
      throw new Error(`sleep: the change was not logged (${(err as Error).message})${c.action === "on" && !extending ? "; sleep was turned back off" : "; check the sleep state"}`, { cause: err });
    }
  });
  const notice = await pokeHost();
  return notice ? { result, event, notice } : { result, event };
}

/** Tells the host to send the one `sleep` event for the last logged change; a notice when the host answered with an error. */
async function pokeHost(): Promise<string | undefined> {
  try {
    await hostCall({ verb: "sleep.changed", args: {} }, { gapRetry: false });
  } catch (err) {
    // No host running: nobody listens, no Telegram to tell, and the page reads the state itself. Any other failure is told.
    if (err instanceof HostDownError) return undefined;
    return `Sleep changed, but the host was not told, so the dashboard and Telegram may not show it yet: ${(err as Error).message}`;
  }
  return undefined;
}

/**
 * A sleep ended by its timer: logs it as an `expire` event (by "auto") and pokes the host, so the live page and Telegram
 * hear it like any other change. Without it only the sync loop knew, and a page that shows the sleep stayed on it.
 * `poke` is injectable for tests; returns a notice when the host answered with an error (the sleep is already over).
 */
export async function announceSleepEnded(until: string, now: Date, poke: () => Promise<string | void> = pokeHost): Promise<string | undefined> {
  appendSleepEvent({ action: "expire", by: "auto", reason: "", until }, now);
  return (await poke()) || undefined;
}
