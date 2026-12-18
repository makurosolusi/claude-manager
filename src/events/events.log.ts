import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { maskText } from "../claude/secret.mask.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { readTail } from "../storage/jsonl.tail.ts";

// Shared app-event log: one append-only JSONL that managers are told about at session start. A due reminder is one kind.

export const EVENT_TEXT_MAX = 500;
export const EVENTS_ROTATE_BYTES = 1024 * 1024;

/** Fixed templates; `{detail}` is replaced by the caller's short detail (masked, so no free-form text is logged). */
export const EVENT_TEMPLATES = {
  "reminder.due": "Reminder due: {detail}",
  "sleep.on": "Owner sleep mode turned on {detail}",
  "sleep.off": "Owner sleep mode turned off {detail}",
  "preset.changed": "Permission preset changed: {detail}",
  "cells.changed": "Worker cells changed: {detail}",
  "budget.level": "Budget level changed: {detail}",
  "grant.added": "Grant added: {detail}",
  "autopilot.recovered": "Autopilot recovered: {detail}",
  "autopilot.cleaned": "Autopilot cleaned up: {detail}",
  "autopilot.driven": "Autopilot kept a manager going: {detail}",
  "job.created": "Job {detail}",
  "job.edited": "Job {detail}",
  "job.finished": "Job {detail} finished",
  "job.failed": "Job {detail} failed",
  "job.paused": "Job {detail} paused",
  "job.expired": "Job {detail} expired",
  "job.done": "Job {detail} done",
  "job.run-now": "Job {detail} set to run now",
  "market.update": "Market update: {detail}",
  "market.revoked": "Market revoked: {detail}",
  "machine.added": "Machine added: {detail}. Reach it with claude-manager nodes list, then nodes send; never via git remotes or ~/.ssh/config",
  "machine.removed": "Machine removed: {detail}",
  bug: "Host bug: {detail}",
} as const;
export type EventKind = keyof typeof EVENT_TEMPLATES;

export interface AppEvent { seq: number; at: string; kind: EventKind; project: string | null; text: string }

export const eventsPath = () => join(appDir(), "events.jsonl");
export const eventsRotatedPath = () => `${eventsPath()}.1`;
const lockPath = () => `${eventsPath()}.lock`;

/** Builds the event text from its fixed template, masked and capped at EVENT_TEXT_MAX. */
export function eventText(kind: EventKind, detail = ""): string {
  const tpl = EVENT_TEMPLATES[kind];
  if (!tpl) throw new CliError(`unknown event kind ${JSON.stringify(String(kind).slice(0, 40))}; expected one of: ${Object.keys(EVENT_TEMPLATES).join(", ")}`);
  const d = maskText(detail.replace(/\s+/g, " ").trim(), { prose: true }).text;
  return tpl.replace("{detail}", d).trim().slice(0, EVENT_TEXT_MAX);
}

const parseEvent = (line: string): AppEvent | null => {
  try {
    const v = JSON.parse(line) as AppEvent;
    return typeof v?.seq === "number" ? v : null;
  } catch {
    return null; // a torn line: skipped, the rest of the log still reads
  }
};

/**
 * Appends one event (text from the kind's template plus `detail`) under a file lock so `seq` is unique, and rotates the
 * file to `events.jsonl.1` once it passes 1 MB. `project` null means global (every session hears it).
 */
export async function appendEvent(kind: EventKind, project: string | null, detail = "", now: Date = new Date()): Promise<AppEvent> {
  const text = eventText(kind, detail);
  const path = eventsPath();
  mkdirSync(appDir(), { recursive: true, mode: 0o700 });
  return withFileLock(lockPath(), async () => {
    let size = 0;
    try {
      size = statSync(path).size;
    } catch {
      size = 0; // no log yet: first event starts the file
    }
    if (size > EVENTS_ROTATE_BYTES) {
      renameSync(path, eventsRotatedPath());
    }
    const last = readTail<AppEvent>(path, { parse: parseEvent, limit: 1 }).items[0];
    // After a rotation the new file is empty, so continue from the rotated file's last seq to keep seq monotonic.
    const prev = last ?? readTail<AppEvent>(eventsRotatedPath(), { parse: parseEvent, limit: 1 }).items[0];
    const ev: AppEvent = { seq: (prev?.seq ?? 0) + 1, at: now.toISOString(), kind, project, text };
    try {
      appendFileSync(path, `${JSON.stringify(ev)}\n`, { mode: 0o600 });
    } catch (err) {
      throw new Error(`could not append event ${kind} to ${path}: ${(err as Error).message}`, { cause: err });
    }
    return ev;
  });
}
