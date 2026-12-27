import { appendFileSync, chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { maskText } from "../claude/secret.mask.ts";
import { appendEvent } from "../events/events.log.ts";
import { projectRootOf } from "../host/pins.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { readJson, writeJson } from "../storage/json.file.ts";
import { sameFolder } from "../storage/path.same.ts";
import { readTail, type TailPage } from "../storage/jsonl.tail.ts";
import type { ChannelOrigin } from "../telegram/telegram.types.ts";
import {
  NEXT_SESSION, REMINDER_STATUSES, REMINDER_TEXT_MAX,
  type Actor, type HistoryLine, type HistoryOp, type Reminder, type ReminderPage, type ReminderStatus,
} from "./reminder.types.ts";

// Reminders: a small JSON file plus an append-only history. No sqlite, so hooks can read it. Every change runs under one
// file lock; a delete is soft (status "deleted") so the history stays traceable.

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;
const ACTOR_RE = /^(owner|manager:[A-Za-z0-9._-]{1,64})$/;

interface Doc { nextId: number; items: Reminder[] }

export const remindersDir = () => join(appDir(), "reminders");
export const remindersFile = () => join(remindersDir(), "reminders.json");
export const reminderHistoryFile = () => join(remindersDir(), "history.jsonl");
const lockFile = () => join(remindersDir(), "reminders.lock");

export interface ReminderInput { text: string; due: string; scope: "project" | "global"; project?: string; origin?: ChannelOrigin | null; telegram?: boolean }
export interface ReminderPatch { text?: string; due?: string; scope?: "project" | "global"; project?: string }

/** Owner can change anything; a manager only the reminders it authored (it may read all of them). */
export function canChange(actor: Actor, r: Reminder): boolean {
  return actor === "owner" || (actor.startsWith("manager:") && r.author === actor);
}

const fail = (m: string): never => { throw new CliError(m); };
const checkActor = (a: string) => { if (!ACTOR_RE.test(a)) fail(`invalid actor ${JSON.stringify(String(a).slice(0, 60))}: expected "owner" or "manager:<id>"`); };

function cleanText(text: string): string {
  if (typeof text !== "string" || !text.trim()) return fail("reminder text is required");
  if (text.trim().length > REMINDER_TEXT_MAX) fail(`reminder text is ${text.trim().length} characters; the limit is ${REMINDER_TEXT_MAX}`);
  return maskText(text.trim(), { prose: true }).text.slice(0, REMINDER_TEXT_MAX);
}

function checkDue(due: string): string {
  if (due === NEXT_SESSION) return due;
  if (typeof due !== "string" || Number.isNaN(Date.parse(due))) fail(`invalid due ${JSON.stringify(String(due).slice(0, 60))}: expected an ISO time or "${NEXT_SESSION}" (parse human input with parseDue)`);
  return due;
}

function checkScope(scope: string, project: string | undefined): void {
  if (scope !== "project" && scope !== "global") fail(`scope must be "project" or "global"`);
  if (scope === "project" && !project?.trim()) fail("a project-scoped reminder needs a project path");
}

// Project keys are git roots (what the hooks and the brain use), so a reminder added from a subdirectory still matches.
const rootOf = (p: string) => projectRootOf(p.trim());

async function load(): Promise<Doc> {
  const d = await readJson<Doc>(remindersFile());
  return d && Array.isArray(d.items) ? d : { nextId: 1, items: [] };
}

function history(by: Actor | "system", op: HistoryOp, id: string, at: Date, before?: Reminder, after?: Reminder): void {
  const line: HistoryLine = { at: at.toISOString(), by, op, id, ...(before ? { before } : {}), ...(after ? { after } : {}) };
  try {
    appendFileSync(reminderHistoryFile(), `${JSON.stringify(line)}\n`, { mode: 0o600 });
  } catch (err) {
    throw new Error(`could not append ${op} history for reminder ${id}: ${(err as Error).message}`, { cause: err });
  }
}

/** Runs `fn` on the loaded doc under the lock; `fn` mutates the doc, which is then saved if it returns true. */
async function mutate<T>(fn: (d: Doc) => { save: boolean; result: T }): Promise<T> {
  mkdirSync(remindersDir(), { recursive: true, mode: 0o700 });
  chmodSync(remindersDir(), 0o700);
  return withFileLock(lockFile(), async () => {
    const d = await load();
    const { save, result } = fn(d);
    if (save) await writeJson(remindersFile(), d);
    return result;
  });
}

function find(d: Doc, id: string, by: Actor, change: boolean): Reminder {
  const r = d.items.find((x) => x.id === id);
  if (!r || r.status === "deleted") return fail(`reminder ${id} not found`);
  if (change && !canChange(by, r)) throw new CliError(`${by} cannot change reminder ${id}: it was written by ${r.author}`, 1, "invalid");
  return r;
}

/** Adds an open reminder. `due` is an ISO time or "next-session" (see parseDue). */
export async function addReminder(input: ReminderInput, by: Actor, now: Date = new Date()): Promise<Reminder> {
  checkActor(by);
  checkScope(input.scope, input.project);
  const text = cleanText(input.text);
  const due = checkDue(input.due);
  return mutate((d) => {
    const at = now.toISOString();
    const r: Reminder = {
      id: `r${d.nextId++}`, text, due, scope: input.scope, ...(input.scope === "project" ? { project: rootOf(input.project!) } : {}),
      author: by, status: "open", createdAt: at, updatedAt: at, ...(input.origin ? { origin: input.origin } : {}),
      ...(input.telegram === false ? { telegram: false as const } : {}),
    };
    d.items.push(r);
    history(by, "add", r.id, now, undefined, r);
    return { save: true, result: r };
  });
}

/**
 * Edits text, due, scope or project. Any due reopens the reminder; a changed due also re-arms it (not yet notified), while
 * the same due, or the one its last snooze moved it from, keeps its notification, so an undo of "done" or of a snooze does not fire it twice.
 */
export async function editReminder(id: string, patch: ReminderPatch, by: Actor, now: Date = new Date()): Promise<Reminder> {
  checkActor(by);
  return mutate((d) => {
    const r = find(d, id, by, true);
    const before = { ...r };
    const scope = patch.scope ?? r.scope;
    const project = patch.project ?? r.project;
    checkScope(scope, project);
    if (patch.text !== undefined) r.text = cleanText(patch.text);
    if (patch.due !== undefined) {
      const due = checkDue(patch.due);
      if (due !== r.due && Date.parse(due) !== Date.parse(r.due)) { // same instant in another ISO spelling = unchanged
        delete r.notifiedAt;
        delete r.fromNextSession;
        const was = r.snoozedFrom;
        if (was && (due === was.due || Date.parse(due) === Date.parse(was.due))) Object.assign(r, was); // the snooze undone
      }
      delete r.snoozedFrom;
      r.due = due;
      r.status = "open";
    }
    r.scope = scope;
    if (scope === "project") r.project = rootOf(project!);
    else delete r.project;
    r.updatedAt = now.toISOString();
    history(by, "edit", id, now, before, r);
    return { save: true, result: r };
  });
}

/** Moves a reminder to a new due time: status snoozed, not yet notified. */
export async function snoozeReminder(id: string, due: string, by: Actor, now: Date = new Date()): Promise<Reminder> {
  checkActor(by);
  const newDue = checkDue(due);
  return mutate((d) => {
    const r = find(d, id, by, true);
    const before = { ...r };
    const { due, notifiedAt, fromNextSession } = r;
    Object.assign(r, { due: newDue, status: "snoozed" as const, updatedAt: now.toISOString(), snoozedFrom: { due, ...(notifiedAt ? { notifiedAt } : {}), ...(fromNextSession ? { fromNextSession } : {}) } });
    delete r.notifiedAt;
    delete r.fromNextSession;
    history(by, "snooze", id, now, before, r);
    return { save: true, result: r };
  });
}

async function setStatus(id: string, status: "done" | "deleted", op: "done" | "rm", by: Actor, now: Date): Promise<Reminder> {
  checkActor(by);
  return mutate((d) => {
    const r = find(d, id, by, true);
    const before = { ...r };
    Object.assign(r, { status, updatedAt: now.toISOString() });
    history(by, op, id, now, before, r);
    return { save: true, result: r };
  });
}

/** Marks a reminder done. */
export const doneReminder = (id: string, by: Actor, now: Date = new Date()) => setStatus(id, "done", "done", by, now);
/** Soft delete: status "deleted", kept in the file and the history. */
export const removeReminder = (id: string, by: Actor, now: Date = new Date()) => setStatus(id, "deleted", "rm", by, now);

export interface ReminderFilter { status?: ReminderStatus; project?: string; limit?: number; before?: number }
const idNum = (r: Reminder) => Number(r.id.slice(1));

/**
 * Newest first. Without `status`, deleted reminders are hidden. `project` keeps that project's reminders plus global
 * ones. `next` is the id number to pass as `before` for the older page.
 */
export async function listReminders(f: ReminderFilter = {}): Promise<ReminderPage> {
  if (f.status && !REMINDER_STATUSES.includes(f.status)) fail(`status must be one of: ${REMINDER_STATUSES.join(", ")}`);
  const limit = Math.min(Math.max(1, f.limit ?? DEFAULT_LIMIT), MAX_LIMIT);
  const project = f.project ? rootOf(f.project) : undefined;
  const all = (await load()).items
    .filter((r) => (f.status ? r.status === f.status : r.status !== "deleted"))
    .filter((r) => !project || r.scope === "global" || (r.project !== undefined && sameFolder(r.project, project)))
    .filter((r) => f.before === undefined || idNum(r) < f.before)
    .sort((a, b) => idNum(b) - idNum(a));
  const items = all.slice(0, limit);
  return { items, ...(all.length > limit ? { next: idNum(items[items.length - 1]!) } : {}) };
}

export interface HistoryFilter { id?: string; limit?: number; before?: number }

/** History lines newest first; `next` is the byte offset to pass as `before` for the older page. */
export function reminderHistory(f: HistoryFilter = {}): TailPage<HistoryLine> {
  const limit = Math.min(Math.max(1, f.limit ?? DEFAULT_LIMIT), MAX_LIMIT);
  return readTail<HistoryLine>(reminderHistoryFile(), {
    parse: (line) => {
      try {
        const v = JSON.parse(line) as HistoryLine;
        return typeof v?.id === "string" && typeof v.op === "string" ? v : null;
      } catch {
        return null; // a torn line: skipped
      }
    },
    match: (h) => !f.id || h.id === f.id,
    limit,
    before: f.before,
  });
}

/**
 * Fires every open or snoozed reminder whose time has come and that has not fired: under the lock it sets `notifiedAt`,
 * appends a `reminder.due` event and a `due` history line, so each reminder fires exactly once even with concurrent sweeps.
 * Returns the reminders that fired.
 */
export async function sweepDue(now: Date = new Date()): Promise<Reminder[]> {
  mkdirSync(remindersDir(), { recursive: true, mode: 0o700 });
  return withFileLock(lockFile(), async () => {
    const d = await load();
    const fired: Reminder[] = [];
    for (const r of d.items) {
      if ((r.status !== "open" && r.status !== "snoozed") || r.notifiedAt || r.due === NEXT_SESSION || Date.parse(r.due) > now.getTime()) continue;
      const before = { ...r };
      r.notifiedAt = now.toISOString();
      r.updatedAt = r.notifiedAt;
      history("system", "due", r.id, now, before, r);
      fired.push(r);
    }
    if (!fired.length) return fired;
    await writeJson(remindersFile(), d);
    // Events after the save: a crash between the two loses a notification rather than repeating it.
    for (const r of fired) await appendEvent("reminder.due", r.scope === "project" ? r.project! : null, `${r.id} ${r.text}`, now);
    return fired;
  });
}

/**
 * Turns the next-session reminders of `project` (and global ones) due now, so the next `sweepDue` fires them.
 * Returns the reminders it changed.
 */
export async function markNextSession(project: string, now: Date = new Date()): Promise<Reminder[]> {
  return mutate((d) => {
    const hit = d.items.filter((r) => r.due === NEXT_SESSION && (r.status === "open" || r.status === "snoozed") && (r.scope === "global" || (r.project !== undefined && sameFolder(r.project, project))));
    for (const r of hit) {
      const before = { ...r };
      r.due = now.toISOString();
      r.updatedAt = r.due;
      r.fromNextSession = true;
      history("system", "edit", r.id, now, before, r);
    }
    return { save: hit.length > 0, result: hit };
  });
}
