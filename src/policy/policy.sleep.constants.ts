// Sleep mode constants. Node-free on purpose: the browser bundle imports this file.
import type { SleepScope } from "./policy.types.ts";

/** Who a new sleep covers when the owner doesn't say: host-started managers only (nothing machine-wide is written). */
export const SLEEP_DEFAULT_SCOPE: SleepScope = "managers";

/** Default sleep length when no end time is given. */
export const SLEEP_DEFAULT_HOURS = 8;
/** `until` of a sleep with no end (`--until off`): a far-future ISO time, so every `Date.parse(until)` comparison keeps working. */
export const SLEEP_NO_END = "9999-12-31T00:00:00.000Z";
/** What `clockOf` says for it, so "asleep until ..." reads "asleep until you wake it". */
export const SLEEP_NO_END_TEXT = "you wake it";
/** Shortest allowed sleep window. */
export const SLEEP_MIN_MINUTES = 10;
/** Default Stop-hook continuations per manager session and local day. */
export const SLEEP_DEFAULT_CONTINUES = 50;
/** Upper bound for continuations per manager session and local day. */
export const SLEEP_MAX_CONTINUES = 50;
/** The deny text on a node nobody sits at: the sleep wording, told to decide or queue and to report blockers. */
export const SLEEP_UNATTENDED_DENY =
  'This node is unattended: nobody answers prompts here. Don\'t wait for an answer: decide yourself or queue it under "Queued for the owner" in your report, and report blockers with `claude-manager nodes report --kind blocker --title "..."`, then continue.';
/** Line that ends a sleep report and lets the session stop. */
export const SLEEP_DONE_MARKER = "SLEEP-REPORT: DONE";
/** A finished sleep stays in the wake summary for this many hours. */
export const SLEEP_SUMMARY_HOURS = 24;
/** Newest sleeps kept by `pruneSleeps`. */
export const SLEEP_KEEP = 5;
/** One hour in ms. */
export const HOUR_MS = 3_600_000;
/** Longest sleep a manager may start or extend to, counted from now (the owner may sleep longer or without an end). */
export const SLEEP_AGENT_MAX_HOURS = 24;
/** Manager-made sleep changes (on, off, extend) allowed per rolling hour, counted from the sleep events log. */
export const SLEEP_AGENT_CHANGES_PER_HOUR = 3;
/** Longest reason stored with a sleep change. */
export const SLEEP_REASON_MAX = 200;
/** Shape of a session id accepted as a report file name. */
export const SLEEP_SESSION_RE = /^[A-Za-z0-9_-]{1,128}$/;
