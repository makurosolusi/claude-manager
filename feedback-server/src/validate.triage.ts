import { ADMIN_PAGE_DEFAULT, ADMIN_PAGE_MAX, BULK_MAX } from "./config.ts";
import { CATEGORIES, PRIORITIES, type Category, type Priority } from "./triage.classify.ts";
import { isObj, KINDS, MAX_PROJECT, PROJECT_RE, type Kind, type Result } from "./validate.ts";

const MAX_TEXT = 100;
const MAX_NAME = 64;
const MAX_LABEL = 40;

export interface RuleMatch { project?: string; kind?: Kind; textContains?: string; category?: Category }
export interface RuleAction { category?: Category; priority?: Priority; assign?: string; status?: "spam"; label?: string }
export interface NewRule { match: RuleMatch; action: RuleAction }

const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });
const inList = (list: readonly string[], v: unknown): v is string => typeof v === "string" && list.includes(v);
const shortText = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length >= 1 && v.length <= max;

/** The rule body `{match, action}`: each needs at least one known key; an unknown key or a bad value is a 400. */
export function parseRule(input: unknown): Result<NewRule> {
  if (!isObj(input) || !isObj(input.match) || !isObj(input.action)) return bad("body must be {match, action}");
  const m = input.match;
  const match: RuleMatch = {};
  for (const [k, v] of Object.entries(m)) {
    if (k === "project" && typeof v === "string" && PROJECT_RE.test(v)) match.project = v;
    else if (k === "kind" && inList(KINDS, v)) match.kind = v as Kind;
    else if (k === "textContains" && shortText(v, MAX_TEXT)) match.textContains = v.trim();
    else if (k === "category" && inList(CATEGORIES, v)) match.category = v as Category;
    else return bad(`match.${k} is not valid: use project (<=${MAX_PROJECT}), kind, textContains (<=${MAX_TEXT}) or category`);
  }
  if (!Object.keys(match).length) return bad("match needs at least one of project, kind, textContains, category");
  const action: RuleAction = {};
  for (const [k, v] of Object.entries(input.action)) {
    if (k === "category" && inList(CATEGORIES, v)) action.category = v as Category;
    else if (k === "priority" && inList(PRIORITIES, v)) action.priority = v as Priority;
    else if (k === "assign" && shortText(v, MAX_NAME)) action.assign = v.trim();
    else if (k === "status" && v === "spam") action.status = "spam";
    else if (k === "label" && shortText(v, MAX_LABEL)) action.label = v.trim();
    else return bad(`action.${k} is not valid: use category, priority, assign, status (spam) or label`);
  }
  if (!Object.keys(action).length) return bad("action needs at least one of category, priority, assign, status, label");
  return { ok: true, value: { match, action } };
}

export interface TriageFilter { category?: Category; priority?: Priority; assignedTo?: string; groupId?: number }

/** The triage fields of a list, clean or export filter (query string or JSON object); empty strings count as absent. */
export function parseTriageFilter(src: Record<string, unknown>): Result<TriageFilter> {
  const f: TriageFilter = {};
  const set = (k: string): unknown => (src[k] === "" ? undefined : src[k]);
  const [category, priority, assignedTo, group] = [set("category"), set("priority"), set("assignedTo"), set("groupId")];
  if (category !== undefined) { if (!inList(CATEGORIES, category)) return bad(`category must be one of ${CATEGORIES.join(", ")}`); f.category = category as Category; }
  if (priority !== undefined) { if (!inList(PRIORITIES, priority)) return bad(`priority must be one of ${PRIORITIES.join(", ")}`); f.priority = priority as Priority; }
  if (assignedTo !== undefined) { if (!shortText(assignedTo, MAX_NAME)) return bad(`assignedTo must be a name of at most ${MAX_NAME} characters`); f.assignedTo = assignedTo; }
  if (group !== undefined) {
    const n = typeof group === "number" ? group : typeof group === "string" && /^[1-9]\d*$/.test(group) ? Number(group) : NaN;
    if (!Number.isSafeInteger(n)) return bad("groupId must be a positive integer");
    f.groupId = n;
  }
  return { ok: true, value: f };
}

export interface TriagePatch { category?: Category | null; priority?: Priority | null; assignedTo?: string | null }

/** The triage fields of an item PATCH; `null` clears a field. */
export function parseTriagePatch(src: Record<string, unknown>): Result<TriagePatch> {
  const p: TriagePatch = {};
  if (src.category !== undefined) { if (src.category !== null && !inList(CATEGORIES, src.category)) return bad(`category must be null or one of ${CATEGORIES.join(", ")}`); p.category = src.category as Category | null; }
  if (src.priority !== undefined) { if (src.priority !== null && !inList(PRIORITIES, src.priority)) return bad(`priority must be null or one of ${PRIORITIES.join(", ")}`); p.priority = src.priority as Priority | null; }
  if (src.assignedTo !== undefined) { if (src.assignedTo !== null && !shortText(src.assignedTo, MAX_NAME)) return bad(`assignedTo must be null or a name of at most ${MAX_NAME} characters`); p.assignedTo = (src.assignedTo as string | null)?.trim() ?? null; }
  return { ok: true, value: p };
}

/** The toggle body `{enabled}`. */
export function parseToggle(input: unknown): Result<boolean> {
  return isObj(input) && typeof input.enabled === "boolean" ? { ok: true, value: input.enabled } : bad("body must be {enabled: true|false}");
}

/** The merge body `{into, ids}`: ids are 1-BULK_MAX other items, folded into `into`. */
export function parseMerge(input: unknown): Result<{ into: number; ids: number[] }> {
  if (!isObj(input) || !Number.isInteger(input.into) || (input.into as number) < 1) return bad("body must be {into, ids}");
  const ids = input.ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > BULK_MAX || !ids.every((n) => Number.isInteger(n) && n > 0)) return bad(`ids must be a list of 1-${BULK_MAX} positive integers`);
  const into = input.into as number;
  const rest = [...new Set(ids as number[])].filter((n) => n !== into);
  return rest.length ? { ok: true, value: { into, ids: rest } } : bad("ids needs at least one item other than into");
}

/** A page query: `limit` (1-ADMIN_PAGE_MAX) and an id cursor named `cursorKey` (`before` for audit, newest first; `after` for rules, oldest first). */
export function parsePage<K extends "before" | "after">(src: Record<string, string | undefined>, cursorKey: K): Result<{ limit: number } & { [P in K]?: number }> {
  const limit = src.limit;
  const cursor = src[cursorKey];
  if (limit !== undefined && limit !== "" && !/^[1-9]\d*$/.test(limit)) return bad(`limit must be an integer 1-${ADMIN_PAGE_MAX}`);
  if (cursor !== undefined && cursor !== "" && !/^\d+$/.test(cursor)) return bad(`${cursorKey} must be a non-negative integer`);
  return { ok: true, value: { limit: Math.min(limit ? Number(limit) : ADMIN_PAGE_DEFAULT, ADMIN_PAGE_MAX), ...(cursor ? { [cursorKey]: Number(cursor) } : {}) } as { limit: number } & { [P in K]?: number } };
}

/** The audit query: a page plus an optional `itemId`. */
export function parseAuditQuery(src: Record<string, string | undefined>): Result<{ limit: number; before?: number; itemId?: number }> {
  const page = parsePage(src, "before");
  if (!page.ok) return page;
  if (src.itemId === undefined || src.itemId === "") return page;
  return /^[1-9]\d*$/.test(src.itemId) ? { ok: true, value: { ...page.value, itemId: Number(src.itemId) } } : bad("itemId must be a positive integer");
}
