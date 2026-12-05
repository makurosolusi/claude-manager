import type { Database } from "bun:sqlite";
import { biggestSession, sessionDays, sessionTotals } from "../db/sessions.repository.ts";
import { sessionFilter, sessionQuery } from "./dashboard.params.ts";
import type { SessionsSummary } from "./dashboard.types.ts";
import { HttpError } from "./filter.params.ts";
import { STATUS } from "./policy.api.ts";
import { configured, listRow } from "./sessions.rows.ts";

/** Biggest the viewer's UTC offset can be, in minutes (UTC+14). */
const MAX_TZ_MINUTES = 14 * 60;

/** `?tz=` (minutes east of UTC, as `-new Date().getTimezoneOffset()`); 0 when absent. */
function tzParam(url: URL): number {
  const raw = url.searchParams.get("tz");
  const tz = Number(raw ?? 0);
  if (!Number.isInteger(tz) || Math.abs(tz) > MAX_TZ_MINUTES) throw new HttpError(STATUS.badRequest, `invalid tz "${raw}": use whole minutes between -${MAX_TZ_MINUTES} and ${MAX_TZ_MINUTES}`);
  return tz;
}

/**
 * GET /api/sessions/summary: totals with the same filters as the list and the previous same-length window (one scan), the
 * most expensive session (one ORDER BY cost LIMIT 1 query) and true per-day totals.
 */
export function sessionsSummaryResponse(db: Database, url: URL, now = Date.now()): SessionsSummary {
  const { archiveEmpty, storePromptText } = configured();
  const f = sessionFilter(url, archiveEmpty);
  const { q } = sessionQuery(url);
  const since = Date.parse(f.since);
  const { current, prev } = sessionTotals(db, f, q, now, since > 0 ? new Date(since - (now - since)).toISOString() : undefined);
  const top = biggestSession(db, f, q, now, { titles: storePromptText });
  return { current, prev, biggest: top && listRow(top, storePromptText), days: sessionDays(db, f, q, tzParam(url), now) };
}
