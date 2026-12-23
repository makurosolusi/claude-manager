// Plain words for texts the host writes for its log and its managers. The page shows these and keeps the raw text under Details.

const CUT = /^suspended mid-work by (.+?)(?:; no person rejected it)?$/;
/** What cut a turn (`cutRule` in src/host/crash.cut.ts), first match wins. */
const CUT_WORDS: readonly [RegExp, string][] = [
  [/^the budget guard/, "Stopped: the spending limit was reached"],
  [/^a new message sent with/, "Stopped to take your new message"],
  [/^a restart of the session/, "Stopped by a restart of the chat"],
  [/^the connection failover/, "Stopped: no connection to Claude works right now"],
];

/** A turn the host cut, in plain words (`cutError` in src/host/crash.cut.ts); null for any other message. */
export function cutWords(message: string): string | null {
  const by = CUT.exec(message)?.[1];
  return by === undefined ? null : CUT_WORDS.find(([re]) => re.test(by))?.[1] ?? "Stopped by claude-manager, not by you";
}

/** Why a task stands still, in plain words, when the host wrote it for itself (`track` in src/tasks/tasks.sync.ts); any other reason as it is. */
const TASK_WHY: Record<string, string> = {
  // The host writes this for every stop of its own: a silent or looping helper, and one cut off by a restart.
  "stopped by the watchdog": "claude-manager stopped the helper, which hung or was cut off",
  "watchdog escalated": "The helper seems to hang",
  "worker failed": "The helper ended with an error",
};
export const taskWhy = (why: string): string => TASK_WHY[why] ?? why;

/** The host gave up starting itself for a while (src/host/host.ensure.ts). */
export const isStartCap = (cause: string): boolean => cause.includes("host restart cap reached");
