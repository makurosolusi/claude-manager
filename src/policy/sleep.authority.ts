import type { Config } from "../config/config.store.ts";
import type { Caller } from "../control/control.caller.ts";
import { conflict } from "./policy.service.ts";
import { HOUR_MS, SLEEP_AGENT_MAX_HOURS, SLEEP_MIN_MINUTES, SLEEP_NO_END } from "./policy.sleep.constants.ts";
import type { SleepConfig } from "./policy.types.ts";

// What a main manager may do to sleep mode (owner order 2026-12-18). Pure: `assertOwnerLoosens` runs it on every write
// route (CLI, API, MCP), so none can skip it. A worker never gets here: the hook denies its toggle at every protection level.
//
//  on      managers scope only (`--all` writes the owner's own Claude settings), an end within SLEEP_AGENT_MAX_HOURS, a reason
//  extend  only a sleep a manager started, the end within the same limit, nothing else changed
//  off     any sleep: waking restores asking, the safe direction

const MINUTE_MS = 60_000;
/** Slack for the clock moving between building the change and checking it. */
const CLOCK_SLACK_MS = SLEEP_MIN_MINUTES * MINUTE_MS;
const HELP = 'Ask the owner, or run "claude-manager sleep on --reason ..." for up to 24 h.';

const startedByManager = (s: SleepConfig): boolean => !!s.by?.startsWith("manager:");

function assertEnd(until: string, now: Date): void {
  const limit = now.getTime() + SLEEP_AGENT_MAX_HOURS * HOUR_MS + CLOCK_SLACK_MS;
  if (until === SLEEP_NO_END || Date.parse(until) > limit) conflict(`Only the owner can sleep longer than ${SLEEP_AGENT_MAX_HOURS} h or without an end. ${HELP}`);
}

/** 409 unless `caller` (an agent) may change the sleep from `before` to `next`; a no-op for no change. */
export function assertAgentSleep(before: Config, next: Config, caller: Caller, now: Date): void {
  const [was, will] = [before.policy?.sleep, next.policy?.sleep];
  if (!was && !will) return;
  if (was && !will) return; // off
  if (!will) return;
  if (!was) {
    if ((will.scope ?? "all") !== "managers") conflict("Only the owner can make sleep cover every Claude Code session (--all): it writes the owner's own settings. Use managers scope.");
    if (!will.reason?.trim()) conflict("A manager must give a reason to turn sleep on. Pass --reason \"why\".");
    if (will.by !== caller.by) conflict("Sleep mode must be started in your own name; nothing else is allowed.");
    assertEnd(will.until, now);
    return;
  }
  if (!startedByManager(was)) conflict(`Only the owner can change a sleep the owner started. A manager may turn it off. ${HELP}`);
  const { until: _a, ...kept } = was;
  const { until, ...rest } = will;
  if (JSON.stringify(kept) !== JSON.stringify(rest)) conflict("A manager may only change the end of a sleep, nothing else.");
  assertEnd(until, now);
}
