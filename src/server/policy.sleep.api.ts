import type { Database } from "bun:sqlite";
import { home } from "../app.paths.ts";
import { isAbsolute } from "node:path";
import { CliError } from "../cli.error.ts";
import type { Caller } from "../control/control.caller.ts";
import { sleepRoot } from "../commands/policy.command.apply.ts";
import { countDecisions } from "../policy/decisions.log.ts";
import { sleepCounts } from "../db/policy.sleep.repository.ts";
import type { PolicyApplyResult } from "../policy/policy.apply.ts";
import { changeSleep } from "../policy/sleep.control.ts";
import { HOUR_MS, SLEEP_SESSION_RE, SLEEP_SUMMARY_HOURS } from "../policy/policy.sleep.constants.ts";
import { listReports, readReport, REPORT_READ_MAX } from "../policy/sleep.store.ts";
import type { PolicyConfig, SleepScope } from "../policy/policy.types.ts";
import { bad, HTTP, HttpError } from "./filter.params.ts";
import type { SleepReport, SleepView } from "./policy.types.ts";
import { maskPaths } from "./privacy.state.ts";

/** PUT/DELETE target and the read-only report endpoint. */
export const SLEEP_PATH = "/api/policy/sleep";
export const SLEEP_REPORT_PATH = "/api/policy/sleep/report";
const INPUT_KEYS = new Set(["until", "for", "maxContinues", "scope", "confirm", "projectDir", "reason"]);

/** The current sleep (asleep/expired), else a `lastSleep` ended under SLEEP_SUMMARY_HOURS ago, else null. */
export function sleepView(db: Database, policy: PolicyConfig | undefined, now: Date = new Date()): SleepView | null {
  const t = now.getTime();
  const last = policy?.lastSleep;
  const recent = !!last && t - Date.parse(last.endedAt) < SLEEP_SUMMARY_HOURS * HOUR_MS;
  const win = policy?.sleep ?? (recent ? last : undefined);
  if (!win) return null;
  const endedAt = policy?.sleep ? undefined : last!.endedAt;
  const state = endedAt ? "ended" : t >= Date.parse(win.until) ? "expired" : "asleep";
  return {
    state, since: win.since, until: win.until, ...(endedAt ? { endedAt } : {}), projectDir: win.projectDir, maxContinues: win.maxContinues,
    ...(win.by ? { by: win.by } : {}), ...(win.reason ? { reason: maskPaths(win.reason) } : {}),
    counts: { ...sleepCounts(db, win.since, endedAt ?? null), managerDecisions: countDecisions(win.since, endedAt ?? now.toISOString()) },
    sessions: listReports(win.since).map((r) => r.sessionId),
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Validates a PUT body (400s): only until/for/maxContinues/scope/projectDir (and a legacy, ignored confirm). Ranges are the service's 400s. */
function sleepInput(body: unknown): { until?: string; for?: string; maxContinues?: number; scope?: SleepScope; projectDir?: string; reason?: string } {
  if (!isObject(body)) throw new CliError("body must be a JSON object");
  const unknown = Object.keys(body).find((k) => !INPUT_KEYS.has(k));
  if (unknown) throw new CliError(`unknown field "${unknown}"`);
  if (body.until !== undefined && typeof body.until !== "string") throw new CliError("until: expected HH:MM or an ISO time");
  if (body.for !== undefined && typeof body.for !== "string") throw new CliError("for: expected a length like 90m, 8h or 3d");
  if (body.maxContinues !== undefined && !Number.isInteger(body.maxContinues)) throw new CliError("maxContinues: expected an integer");
  if (body.scope !== undefined && body.scope !== "managers" && body.scope !== "all") throw new CliError('scope: expected "managers" or "all"');
  if (body.projectDir !== undefined && (typeof body.projectDir !== "string" || !isAbsolute(body.projectDir))) throw new CliError("projectDir: expected an absolute folder path");
  if (body.reason !== undefined && typeof body.reason !== "string") throw new CliError("reason: expected text");
  return { reason: body.reason as string | undefined, until: body.until as string | undefined, for: body.for as string | undefined, maxContinues: body.maxContinues as number | undefined, scope: body.scope as SleepScope | undefined, projectDir: body.projectDir as string | undefined };
}

/** PUT → sleep on or longer in the `projectDir` the page names (an existing folder), else the home folder, never the dashboard's own working folder; DELETE → sleep off (also ends an expired sleep; the body may carry a `reason`). Both go through `changeSleep`. Guards ran already. */
export async function sleepWrite(method: string, body: unknown, expectedEtag: string, caller?: Caller): Promise<PolicyApplyResult> {
  if (method === "DELETE") {
    const reason = isObject(body) && typeof body.reason === "string" ? body.reason : undefined;
    return (await changeSleep({ action: "off", reason, caller, expectedEtag })).result;
  }
  const { projectDir, reason, ...input } = sleepInput(body);
  return (await changeSleep({ action: "on", input: { ...input, projectDir: sleepRoot(projectDir ?? home()) }, reason, caller, expectedEtag })).result;
}

/** `since` param as a canonical ISO time (400), else the current or last sleep's start (404 when there is none). */
function reportSince(url: URL, policy: PolicyConfig | undefined): string {
  const raw = url.searchParams.get("since");
  if (raw !== null) {
    if (Number.isNaN(Date.parse(raw))) throw bad(`invalid since "${raw.slice(0, 40)}": use an ISO time`);
    return new Date(raw).toISOString();
  }
  const since = (policy?.sleep ?? policy?.lastSleep)?.since;
  if (!since) throw new HttpError(HTTP.notFound, "no sleep to report");
  return since;
}

/** GET report: each session's text (shared REPORT_READ_MAX budget, in session id order); `session` filters to one. */
export function sleepReport(url: URL, policy: PolicyConfig | undefined): SleepReport {
  const since = reportSince(url, policy);
  const session = url.searchParams.get("session");
  if (session !== null && !SLEEP_SESSION_RE.test(session)) throw bad("invalid session: expected 1-128 letters, digits, '-' or '_'");
  const list = listReports(since).filter((r) => session === null || r.sessionId === session);
  if (session !== null && !list.length) throw new HttpError(HTTP.notFound, `no report for session ${session}`);
  let room = REPORT_READ_MAX;
  return {
    sessions: list.map(({ sessionId, bytes }) => {
      const text = readReport(since, sessionId, room);
      // ponytail: a cut inside a UTF-8 char decodes to U+FFFD, so the total may overshoot by a few bytes.
      room = Math.max(0, room - Buffer.byteLength(text));
      return { id: sessionId, text: maskPaths(text), bytes };
    }),
  };
}
