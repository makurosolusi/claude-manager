import { ADMIN_PAGE_DEFAULT, ADMIN_PAGE_MAX, BULK_MAX } from "./config.ts";
import { parseTriageFilter, parseTriagePatch, type TriageFilter, type TriagePatch } from "./validate.triage.ts";
import { isObj, KINDS, MAX_BODY, MAX_NOTE, MAX_PROJECT, MAX_TITLE, parseNewFeedback, PROJECT_RE, STATUSES, type Kind, type NewFeedback, type Result, type Status } from "./validate.ts";

export const MAX_LABELS = 20;
export const MAX_LABEL = 40;
const MAX_QUERY = 200;
const MAX_MACHINE = 64;
const MAX_AGE_DAYS = 3650;
/** The most occurrences one imported item may claim (the counter is otherwise unbounded input). */
export const IMPORT_MAX_COUNT = 100_000;

export const SORTS = ["createdAt", "updatedAt", "count"] as const;
export type SortKey = (typeof SORTS)[number];

/** What the console filters by; the same shape drives list, export and clean. */
export interface ItemFilter extends TriageFilter { q?: string; status?: Status; kind?: Kind; project?: string; machine?: string; label?: string; olderThanDays?: number }
export interface ListQuery { filter: ItemFilter; sort: SortKey; order: "asc" | "desc"; limit: number; cursor: string | null }

const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });
/** `trash` is the console's word for the stored status `trashed`. */
const statusOf = (s: string): Status | null => ((STATUSES as readonly string[]).includes(s === "trash" ? "trashed" : s) ? ((s === "trash" ? "trashed" : s) as Status) : null);

/** Reads the filter fields of a query string or a JSON object; empty strings count as absent. */
export function parseFilter(src: Record<string, unknown>): Result<ItemFilter> {
  const triage = parseTriageFilter(src);
  if (!triage.ok) return triage;
  const f: ItemFilter = { ...triage.value };
  const str = (k: string, max: number): string | undefined | null => {
    const v = src[k];
    if (v === undefined || v === "") return undefined;
    return typeof v === "string" && v.length <= max ? v : null;
  };
  const q = str("q", MAX_QUERY);
  if (q === null) return bad(`q must be a string of at most ${MAX_QUERY} characters`);
  if (q) f.q = q;
  const status = str("status", 16);
  if (status === null || (status && !statusOf(status))) return bad(`status must be one of ${[...STATUSES, "trash"].join(", ")}`);
  if (status) f.status = statusOf(status)!;
  const kind = str("kind", 16);
  if (kind === null || (kind && !(KINDS as readonly string[]).includes(kind))) return bad(`kind must be one of ${KINDS.join(", ")}`);
  if (kind) f.kind = kind as Kind;
  const project = str("project", MAX_PROJECT);
  if (project === null || (project && !PROJECT_RE.test(project))) return bad("project must be a project key");
  if (project) f.project = project;
  const machine = str("machine", MAX_MACHINE);
  if (machine === null) return bad(`machine must be a string of at most ${MAX_MACHINE} characters`);
  if (machine) f.machine = machine;
  const label = str("label", MAX_LABEL);
  if (label === null) return bad(`label must be a string of at most ${MAX_LABEL} characters`);
  if (label) f.label = label;
  const age = src.olderThanDays;
  if (age !== undefined && age !== "") {
    const n = typeof age === "number" ? age : typeof age === "string" && /^\d+$/.test(age) ? Number(age) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > MAX_AGE_DAYS) return bad(`olderThanDays must be an integer 1-${MAX_AGE_DAYS}`);
    f.olderThanDays = n;
  }
  return { ok: true, value: f };
}

/** The query string of GET /v1/admin/items: filter, sort, order, limit and cursor. */
export function parseListQuery(src: Record<string, string>): Result<ListQuery> {
  const filter = parseFilter(src);
  if (!filter.ok) return filter;
  const sort = src.sort || "createdAt";
  if (!(SORTS as readonly string[]).includes(sort)) return bad(`sort must be one of ${SORTS.join(", ")}`);
  const order = src.order || "desc";
  if (order !== "asc" && order !== "desc") return bad("order must be asc or desc");
  if (src.limit !== undefined && src.limit !== "" && !/^[1-9]\d*$/.test(src.limit)) return bad(`limit must be an integer 1-${ADMIN_PAGE_MAX}`);
  const limit = Math.min(src.limit ? Number(src.limit) : ADMIN_PAGE_DEFAULT, ADMIN_PAGE_MAX);
  return { ok: true, value: { filter: filter.value, sort: sort as SortKey, order, limit, cursor: src.cursor || null } };
}

const labelList = (v: unknown): string[] | null => {
  if (!Array.isArray(v) || v.length > MAX_LABELS) return null;
  if (!v.every((l) => typeof l === "string" && l.trim().length >= 1 && l.trim().length <= MAX_LABEL)) return null;
  return [...new Set((v as string[]).map((l) => l.trim()))];
};

export interface ItemPatch extends TriagePatch { title?: string; body?: string; status?: Status; labels?: string[]; kind?: Kind; note?: string }

/** The PATCH body: any of title, body, status, labels, kind, note, category, priority and assignedTo; at least one. */
export function parseItemPatch(input: unknown): Result<ItemPatch> {
  if (!isObj(input)) return bad("body must be a JSON object");
  const triage = parseTriagePatch(input);
  if (!triage.ok) return triage;
  const p: ItemPatch = { ...triage.value };
  const { title, body, status, labels, kind, note } = input;
  if (title !== undefined) {
    if (typeof title !== "string" || !title.trim() || title.length > MAX_TITLE) return bad(`title must be 1-${MAX_TITLE} characters`);
    p.title = title.trim();
  }
  if (body !== undefined) {
    if (typeof body !== "string" || body.length > MAX_BODY) return bad(`body must be a string of at most ${MAX_BODY} characters`);
    p.body = body;
  }
  if (status !== undefined) {
    const s = typeof status === "string" ? statusOf(status) : null;
    if (!s) return bad(`status must be one of ${[...STATUSES, "trash"].join(", ")}`);
    p.status = s;
  }
  if (labels !== undefined) {
    const l = labelList(labels);
    if (!l) return bad(`labels must be a list of at most ${MAX_LABELS} strings of 1-${MAX_LABEL} characters`);
    p.labels = l;
  }
  if (kind !== undefined) {
    if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind)) return bad(`kind must be one of ${KINDS.join(", ")}`);
    p.kind = kind as Kind;
  }
  if (note !== undefined) {
    if (typeof note !== "string" || note.length > MAX_NOTE) return bad(`note must be a string of at most ${MAX_NOTE} characters`);
    p.note = note;
  }
  return Object.keys(p).length ? { ok: true, value: p } : bad("nothing to change: send title, body, status, labels, kind, note, category, priority or assignedTo");
}

/** `ids`: 1 to BULK_MAX positive integers, de-duplicated. */
export function parseIds(v: unknown): Result<number[]> {
  if (!Array.isArray(v) || v.length < 1 || v.length > BULK_MAX || !v.every((n) => Number.isInteger(n) && n > 0)) return bad(`ids must be a list of 1-${BULK_MAX} positive integers`);
  return { ok: true, value: [...new Set(v as number[])] };
}

export type BulkAction =
  | { action: "status"; ids: number[]; status: Status }
  | { action: "label"; ids: number[]; label: string; remove: boolean }
  | { action: "trash" | "restore" | "delete-forever"; ids: number[] };

/** The bulk body: `{ids, action}` plus `status` for status and `label` (and `remove`) for label. */
export function parseBulk(input: unknown): Result<BulkAction> {
  if (!isObj(input)) return bad("body must be a JSON object");
  const ids = parseIds(input.ids);
  if (!ids.ok) return ids;
  const a = input.action;
  if (a === "trash" || a === "restore" || a === "delete-forever") return { ok: true, value: { action: a, ids: ids.value } };
  if (a === "status") {
    const s = typeof input.status === "string" ? statusOf(input.status) : null;
    return s ? { ok: true, value: { action: a, ids: ids.value, status: s } } : bad(`status must be one of ${[...STATUSES, "trash"].join(", ")}`);
  }
  if (a === "label") {
    const l = typeof input.label === "string" ? input.label.trim() : "";
    if (!l || l.length > MAX_LABEL) return bad(`label must be 1-${MAX_LABEL} characters`);
    if (input.remove !== undefined && typeof input.remove !== "boolean") return bad("remove must be true or false");
    return { ok: true, value: { action: a, ids: ids.value, label: l, remove: input.remove === true } };
  }
  return bad("action must be one of status, label, trash, restore, delete-forever");
}

/** The clean body: `{filter, dryRun?}`; the filter needs at least one criterion and cannot name the trash. A missing dryRun means preview. */
export function parseClean(input: unknown): Result<{ filter: ItemFilter; dryRun: boolean }> {
  if (!isObj(input) || !isObj(input.filter)) return bad("body must be {filter, dryRun}");
  if (input.dryRun !== undefined && typeof input.dryRun !== "boolean") return bad("dryRun must be true or false");
  const filter = parseFilter(input.filter);
  if (!filter.ok) return filter;
  if (filter.value.status === "trashed") return bad("clean does not work on the trash");
  if (!Object.keys(filter.value).length) return bad("filter needs at least one of q, status, kind, project, machine, label, category, priority, assignedTo, groupId, olderThanDays");
  return { ok: true, value: { filter: filter.value, dryRun: input.dryRun !== false } };
}

/** One imported item (an export line or any submit-shaped object); ids and hashes are never taken over. */
export interface ImportItem extends NewFeedback {
  exportId: number | null;
  device: string;
  status: Status;
  note: string | null;
  count: number;
  labels: string[];
  createdAt: number | null;
  updatedAt: number | null;
  claimedBy: string | null;
  claimedAt: number | null;
  trashedAt: number | null;
}

const optInt = (v: unknown): number | null | undefined => (v === undefined || v === null ? null : Number.isInteger(v) && (v as number) >= 0 ? (v as number) : undefined);

/** Validates one import entry: the submit rules plus the export fields. Returns an error text for an invalid one. */
export function parseImportItem(input: unknown): Result<ImportItem> {
  if (!isObj(input)) return bad("body must be a JSON object");
  // An export writes null (or "" for a project-less item) where a field is empty; the submit rules want it absent.
  const x = Object.fromEntries(Object.entries(input).filter(([k, v]) => v !== null && !(k === "project" && v === "")));
  const base = parseNewFeedback(x);
  if (!base.ok) return base;
  const status = x.status === undefined ? "new" : typeof x.status === "string" ? statusOf(x.status) : null;
  if (!status) return bad("status is not valid");
  const labels = x.labels === undefined ? [] : labelList(x.labels);
  if (!labels) return bad("labels are not valid");
  const [exportId, createdAt, updatedAt, claimedAt, trashedAt] = [x.id, x.createdAt, x.updatedAt, x.claimedAt, x.trashedAt].map(optInt);
  if ([exportId, createdAt, updatedAt, claimedAt, trashedAt].includes(undefined)) return bad("id and timestamps must be non-negative integers");
  if (x.count !== undefined && (!Number.isInteger(x.count) || (x.count as number) < 1 || (x.count as number) > IMPORT_MAX_COUNT)) return bad(`count must be an integer 1-${IMPORT_MAX_COUNT}`);
  const str = (k: string, max: number): string | null | undefined => (x[k] === undefined || x[k] === null ? null : typeof x[k] === "string" && (x[k] as string).length <= max ? (x[k] as string) : undefined);
  const [device, note, claimedBy] = [str("device", MAX_MACHINE), str("note", MAX_NOTE), str("claimedBy", MAX_MACHINE)];
  if ([device, note, claimedBy].includes(undefined)) return bad("device, note and claimedBy must be short strings");
  // The claim follows the status: a claimed item needs its claimer; any other status carries none (a trashed item restores as new).
  if (status === "claimed" && !claimedBy) return bad("a claimed item needs claimedBy");
  const claimed = status === "claimed";
  return {
    ok: true,
    value: {
      ...base.value,
      exportId: exportId as number | null,
      device: (device as string | null) || "import",
      status: status as Status,
      note: note as string | null,
      count: (x.count as number | undefined) ?? 1,
      labels,
      createdAt: createdAt as number | null,
      updatedAt: updatedAt as number | null,
      claimedBy: claimed ? (claimedBy as string) : null,
      claimedAt: claimed ? ((claimedAt as number | null) ?? (updatedAt as number | null) ?? (createdAt as number | null)) : null,
      trashedAt: trashedAt as number | null,
    },
  };
}
