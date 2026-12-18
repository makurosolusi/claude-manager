import { LEDGER_PAGE_DEFAULT, LEDGER_PAGE_MAX, readLedger, type LedgerFilter } from "../browser/browser.ledger.ts";
import { fail, STATUS } from "./policy.api.ts";

// GET /api/browser/ledger?agent=&profile=&session=&from=&to=&limit=&offset=  -> { rows, total, limit, offset }
// Newest first. `from` and `to` are epoch ms or an ISO date. A row holds the verb word, host+path and a result code; never typed text or a URL query.

export const LEDGER_PATH = "/api/browser/ledger";
export const NAME_RE =/^[A-Za-z0-9_.:-]{1,64}$/;

/** Epoch ms from a number or a date string; undefined when absent, null when unreadable. */
export function parseWhen(v: string | null): number | undefined | null {
  if (v === null || v === "") return undefined;
  const n = /^\d+$/.test(v) ? Number(v) : Date.parse(v);
  return Number.isFinite(n) ? n : null;
}

/** The filter named by the query, or the 400 text for the first bad value. */
export function filterOf(q: URLSearchParams): LedgerFilter | string {
  const f: LedgerFilter = {};
  for (const k of ["agent", "profile", "session"] as const) {
    const v = q.get(k);
    if (v === null || v === "") continue;
    if (!NAME_RE.test(v)) return `${k}: letters, digits and - _ . : only, up to 64`;
    f[k] = v;
  }
  for (const k of ["from", "to"] as const) {
    const v = parseWhen(q.get(k));
    if (v === null) return `${k}: expected epoch milliseconds or a date`;
    if (v !== undefined) f[k] = v;
  }
  return f;
}

/** A non-negative integer query value, `fallback` when absent; null when it is not one. */
export function intOf(v: string | null, fallback: number): number | null {
  if (v === null || v === "") return fallback;
  return /^\d{1,9}$/.test(v) ? Number(v) : null;
}

/** The paginated ledger as a response. */
export async function ledgerResponse(url: URL): Promise<Response> {
  const f = filterOf(url.searchParams);
  if (typeof f === "string") return fail(STATUS.badRequest, f);
  const limit = intOf(url.searchParams.get("limit"), LEDGER_PAGE_DEFAULT);
  const offset = intOf(url.searchParams.get("offset"), 0);
  if (limit === null || offset === null) return fail(STATUS.badRequest, "limit and offset: whole numbers");
  const page = await readLedger(f, limit, offset);
  return Response.json({ ...page, limit: Math.min(Math.max(1, limit), LEDGER_PAGE_MAX), offset });
}
