import { EMPTY_FILTER, type Filter, type ListQuery } from "./types.ts";

/** The set filter fields as a query string part (empty fields are left out). */
export function filterParams(f: Filter): URLSearchParams {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v.trim()) p.set(k, v.trim());
  return p;
}

/** The filter as the JSON object the clean endpoint takes (olderThanDays becomes a number). */
export function filterBody(f: Filter): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of filterParams(f)) out[k] = k === "olderThanDays" ? Number(v) : v;
  return out;
}

/** The path of GET /v1/admin/items for a query. */
export function listPath(q: ListQuery): string {
  const p = filterParams(q.filter);
  p.set("sort", q.sort);
  p.set("order", q.order);
  p.set("limit", String(q.limit ?? 50));
  if (q.cursor) p.set("cursor", q.cursor);
  return `/v1/admin/items?${p}`;
}

/** The path of the export download for a filter. */
export const exportPath = (f: Filter): string => `/v1/admin/export?${filterParams(f)}`;

export const hasFilter = (f: Filter): boolean => Object.keys(filterBody(f)).length > 0;
export const trashFilter = (f: Filter): Filter => ({ ...EMPTY_FILTER, ...f, status: "trash" });

/** Adds or removes one id from a selection (a new Set, so React sees the change). */
export function toggle(sel: ReadonlySet<number>, id: number): Set<number> {
  const next = new Set(sel);
  if (!next.delete(id)) next.add(id);
  return next;
}

/** Selects every id of the page, or clears the selection when they are all selected already. */
export function toggleAll(sel: ReadonlySet<number>, ids: readonly number[]): Set<number> {
  return ids.every((id) => sel.has(id)) ? new Set() : new Set(ids);
}
