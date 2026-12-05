import { CliError, REASON_STATUS } from "../cli.error.ts";
import {
  addReminder, doneReminder, editReminder, listReminders, MAX_LIMIT, DEFAULT_LIMIT, removeReminder, reminderHistory, snoozeReminder,
  type ReminderPatch,
} from "../reminders/reminder.store.ts";
import { DUE_FORMS, parseDue } from "../reminders/reminder.time.ts";
import { NEXT_SESSION, type HistoryLine, type Reminder, type ReminderPage } from "../reminders/reminder.types.ts";
import type { ApiModule } from "./api.routes.ts";
import { isObject } from "./managers.service.ts";
import { isPrivacy, privatePath } from "./privacy.state.ts";
import { checkWrite } from "./write.guard.ts";

// /api/reminders: GET list (?status=open|done|all&limit=&before=), GET /history (?id=&limit=&before=), POST add,
// PATCH /:id {text?, at?, status?: done|open, global?, project?}, POST /:id/snooze {at}, DELETE /:id (soft). Every dashboard write is the owner's.

const BASE = "/api/reminders";
const HISTORY = `${BASE}/history`;
const ITEM = /^\/api\/reminders\/(r\d{1,9})$/;
const SNOOZE = /^\/api\/reminders\/(r\d{1,9})\/snooze$/;
const OWNER = "owner";
const STATUSES = ["open", "done", "all"] as const;
const clean = (p: string) => p.replace(/\/+$/, "") || "/";
const bad = (error: string, status = REASON_STATUS.invalid) => Response.json({ error }, { status });
const uint = (v: string | null) => (v === null || v === "" ? undefined : /^\d+$/.test(v) ? Number(v) : NaN);
const idNum = (r: Reminder) => Number(r.id.slice(1));
const isDue = (r: Reminder, now: number) => r.due !== NEXT_SESSION && Date.parse(r.due) <= now;
const live = (r: Reminder) => r.status === "open" || r.status === "snoozed";

function isWritePath(method: string, p: string): boolean {
  const path = clean(p);
  if (method === "POST") return path === BASE || SNOOZE.test(path);
  return (method === "PATCH" || method === "DELETE") && ITEM.test(path);
}

/** An ISO time stays as it is; anything else is read as a human form. A bad value is a CliError that lists DUE_FORMS. */
function dueOf(v: unknown, field: string): string {
  if (typeof v !== "string" || !v.trim()) throw new CliError(`${field}: expected a time; accepted forms: ISO time | ${DUE_FORMS}`);
  return /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : parseDue(v);
}

const shown = (r: Reminder): Reminder => (isPrivacy() && r.project ? { ...r, project: privatePath(r.project) } : r);
const shownLine = (h: HistoryLine): HistoryLine => (isPrivacy() ? { ...h, ...(h.before ? { before: shown(h.before) } : {}), ...(h.after ? { after: shown(h.after) } : {}) } : h);

/** Every non-deleted reminder, newest first (the store pages by id; the file is small, so this walks it). */
async function everything(): Promise<Reminder[]> {
  const out: Reminder[] = [];
  for (let before: number | undefined; ;) {
    const page: ReminderPage = await listReminders({ limit: MAX_LIMIT, before });
    out.push(...page.items);
    if (page.next === undefined) return out;
    before = page.next;
  }
}

/** GET /api/reminders: a page, `due` (open reminders whose time has come: the nav badge) and `counts` per filter. */
async function list(q: URLSearchParams): Promise<Response> {
  const status = q.get("status") ?? "open";
  if (!STATUSES.includes(status as (typeof STATUSES)[number])) return bad(`status must be one of: ${STATUSES.join(", ")}`);
  const limit = uint(q.get("limit")) ?? DEFAULT_LIMIT;
  if (Number.isNaN(limit) || limit < 1 || limit > MAX_LIMIT) return bad(`limit must be 1 to ${MAX_LIMIT}`);
  const before = uint(q.get("before"));
  if (Number.isNaN(before)) return bad("before must be the next value of the previous page");
  const all = await everything();
  const now = Date.now();
  const rows = all.filter((r) => (status === "open" ? live(r) : status === "done" ? r.status === "done" : true) && (before === undefined || idNum(r) < before));
  const items = rows.slice(0, limit);
  return Response.json({ items: items.map(shown), ...(rows.length > limit ? { next: idNum(items.at(-1)!) } : {}), due: all.filter((r) => live(r) && isDue(r, now)).length,
    counts: { open: all.filter(live).length, done: all.filter((r) => r.status === "done").length, all: all.length } });
}

function history(q: URLSearchParams): Response {
  const limit = uint(q.get("limit")) ?? DEFAULT_LIMIT;
  if (Number.isNaN(limit) || limit < 1 || limit > MAX_LIMIT) return bad(`limit must be 1 to ${MAX_LIMIT}`);
  const before = uint(q.get("before"));
  if (Number.isNaN(before)) return bad("before must be the next value of the previous page");
  const id = q.get("id") || undefined;
  if (id !== undefined && !/^r\d{1,9}$/.test(id)) return bad("id must look like r12");
  const page = reminderHistory({ id, limit, before });
  return Response.json({ ...page, items: page.items.map(shownLine) });
}

async function add(b: Record<string, unknown>): Promise<Reminder> {
  if (typeof b.text !== "string") throw new CliError("text: expected a string");
  if (b.global !== undefined && typeof b.global !== "boolean") throw new CliError("global: expected true or false");
  if (b.project !== undefined && typeof b.project !== "string") throw new CliError("project: expected a folder path");
  const global = b.global === true;
  if (!global && !b.project) throw new CliError("pick a project, or tick Global to remind in every project");
  const due = b.nextSession === true ? NEXT_SESSION : dueOf(b.at, "at");
  return addReminder({ text: b.text, due, scope: global ? "global" : "project", ...(global ? {} : { project: b.project as string }) }, OWNER);
}

/** The scope part of a PATCH: `global: true`, or a `project` path; nothing when neither is sent. */
function scopeOf(b: Record<string, unknown>): Pick<ReminderPatch, "scope" | "project"> {
  if (b.global !== undefined && typeof b.global !== "boolean") throw new CliError("global: expected true or false");
  if (b.project !== undefined && (typeof b.project !== "string" || !b.project.trim())) throw new CliError("project: expected a folder path");
  if (b.global === true && b.project !== undefined) throw new CliError("send either global or project, not both");
  return b.global === true ? { scope: "global" } : typeof b.project === "string" ? { scope: "project", project: b.project } : {};
}

/** PATCH: edit text, time and scope, mark done, or reopen (keeps its time unless that has passed: then next session). */
async function patch(id: string, b: Record<string, unknown>): Promise<Reminder> {
  const { text, at, status } = b;
  const scope = scopeOf(b);
  // A project sent back masked (privacy mode) is the reminder's own: dropped, so the masked name is never stored.
  if (isPrivacy() && scope.project !== undefined) {
    const cur = (await everything()).find((r) => r.id === id);
    if (cur?.project && scope.project === privatePath(cur.project)) { delete scope.scope; delete scope.project; }
  }
  if (text === undefined && at === undefined && status === undefined && !scope.scope) throw new CliError("send text, at, status, global or project");
  if (status !== undefined && status !== "done" && status !== "open") throw new CliError(`status: expected "done" or "open"`);
  if (text !== undefined && typeof text !== "string") throw new CliError("text: expected a string");
  const edit: ReminderPatch = { ...(text !== undefined ? { text: text as string } : {}), ...(at !== undefined ? { due: dueOf(at, "at") } : {}), ...scope };
  if (status === "open" && edit.due === undefined) {
    const cur = (await everything()).find((r) => r.id === id);
    if (!cur) throw new CliError(`reminder ${id} not found`);
    // A past time would fire again at once, so a reopened reminder with a passed time waits for the next session.
    edit.due = isDue(cur, Date.now()) ? NEXT_SESSION : cur.due;
  }
  let out: Reminder | undefined;
  if (Object.keys(edit).length) out = await editReminder(id, edit, OWNER);
  return status === "done" ? doneReminder(id, OWNER) : out!;
}

async function apply(method: string, path: string, b: Record<string, unknown>): Promise<Reminder> {
  const snooze = SNOOZE.exec(path);
  if (snooze) return snoozeReminder(snooze[1]!, dueOf(b.at, "at"), OWNER);
  const id = ITEM.exec(path)?.[1];
  if (!id) return add(b);
  return method === "DELETE" ? removeReminder(id, OWNER) : patch(id, b);
}

export const remindersModule: ApiModule = {
  matches: (p) => clean(p) === BASE || clean(p).startsWith(`${BASE}/`),
  isWrite: isWritePath,
  read: (_db, url) => {
    const path = clean(url.pathname);
    if (path === BASE) return list(url.searchParams);
    return path === HISTORY ? history(url.searchParams) : bad("no such route", REASON_STATUS.not_found);
  },
  async write(req, _db, pathname, session, port) {
    const checked = await checkWrite(req, { ...session, port, isWriteRoute: isWritePath(req.method, pathname) });
    if (!checked.ok) return checked.res;
    if (req.method !== "DELETE" && !isObject(checked.body)) return bad("body must be a JSON object");
    try {
      return Response.json({ reminder: shown(await apply(req.method, clean(pathname), (checked.body ?? {}) as Record<string, unknown>)) });
    } catch (err) {
      // The store reports a missing reminder as a plain "not found" CliError.
      if (err instanceof CliError) return bad(err.message, / not found$/.test(err.message) ? REASON_STATUS.not_found : REASON_STATUS[err.reason]);
      return bad(`Could not change the reminder: ${(err as Error).message}`, REASON_STATUS.server);
    }
  },
};
