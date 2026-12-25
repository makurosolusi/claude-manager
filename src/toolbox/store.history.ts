import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { refuseLink, toolDir } from "./store.paths.ts";
import { assertClean, isReach } from "./store.schema.ts";
import { EVENT_NAMES, type BrokenLine, type History, type HistoryEvent } from "./store.types.ts";

const historyFile = (id: string) => {
  const file = join(toolDir(id), "history.jsonl");
  refuseLink(file);
  return file;
};

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw new Error(`cannot read ${file}`, { cause: err });
  }
}

function problem(e: Partial<HistoryEvent> | null, id: string): string | null {
  if (!e || typeof e !== "object") return "not an event";
  if (!EVENT_NAMES.includes(e.event!)) return "unknown event name";
  if (e.id !== id) return "belongs to another tool";
  if (!Number.isSafeInteger(e.version) || e.version! < 1) return "bad version";
  if (typeof e.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(e.sha256)) return "bad sha256";
  const by = e.by;
  if (!by || typeof by.agentType !== "string" || typeof by.managerId !== "string" || typeof by.device !== "string" || !["undefined", "string"].includes(typeof by.name)) return "bad \"by\"";
  if (typeof e.at !== "string" || typeof e.project !== "string" || typeof e.why !== "string") return "bad at, project or why";
  if (!isReach(e.reach)) return "bad reach";
  if (e.unconfined !== undefined && (e.unconfined !== true || e.event !== "approved")) return "bad \"unconfined\"";
  return null;
}

/** All events in file order; damaged lines are reported by number, never dropped silently. */
export function readHistory(id: string): History {
  const events: HistoryEvent[] = [];
  const broken: BrokenLine[] = [];
  readText(historyFile(id)).split("\n").forEach((text, i) => {
    if (!text) return;
    let parsed: HistoryEvent | null = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      broken.push({ line: i + 1, why: "not valid JSON" });
      return;
    }
    const why = problem(parsed, id);
    if (why) broken.push({ line: i + 1, why });
    else events.push(parsed!);
  });
  return { events, broken };
}

/** The content hash recorded when a version was written. */
export const recordedSha = (events: HistoryEvent[], version: number): string | undefined =>
  events.find((e) => e.event === "created" && e.version === version)?.sha256;

export function assertEventClean(e: Pick<HistoryEvent, "why" | "project">): void {
  if (isAbsolute(e.project)) throw new Error("history: project must be a name or id, not an absolute path");
  assertClean({}, { why: e.why, project: e.project });
}

/** Told the whole history as it will be, before anything of the tool is written. */
export type Announce = (next: string) => void;

/** The checked event as it goes into the file, and the text already there. */
function lineOf(event: HistoryEvent): { file: string; before: string; line: string } {
  const why = problem(event, event.id);
  if (why) throw new Error(`${event.id} v${event.version}: cannot record "${event.event}": ${why}`);
  assertEventClean(event);
  const file = historyFile(event.id);
  const before = readText(file);
  // A line cut off by a crash must not swallow this one.
  const lead = before && !before.endsWith("\n") ? "\n" : "";
  return { file, before, line: `${lead}${JSON.stringify(event)}\n` };
}

/** The whole history file once `event` is written. */
export function historyWith(event: HistoryEvent): string {
  const { before, line } = lineOf(event);
  return before + line;
}

/** Writes one line. Only the store calls this for "created"; everything else goes through `appendEvent`. */
export function writeEvent(event: HistoryEvent): void {
  const { file, line } = lineOf(event);
  assertTestWriteSafe(file);
  mkdirSync(toolDir(event.id), { recursive: true, mode: 0o700 });
  try {
    appendFileSync(file, line, { mode: 0o600 });
  } catch (err) {
    throw new Error(`${event.id} v${event.version}: could not record "${event.event}" in ${file}`, { cause: err });
  }
}

/** Records what happened to a written version (tested, reviewed, approved, archived, restored…). */
export function appendEvent(event: Omit<HistoryEvent, "at"> & { at?: string }, announce?: Announce): HistoryEvent {
  const full: HistoryEvent = { ...event, at: event.at ?? new Date().toISOString() };
  if (full.event === "created") throw new Error(`${full.id}: "created" is recorded by writing a version`);
  const sha = recordedSha(readHistory(full.id).events, full.version);
  if (!sha) throw new Error(`${full.id} v${full.version}: no such recorded version`);
  if (sha !== full.sha256) throw new Error(`${full.id} v${full.version}: sha256 differs from the recorded one`);
  announce?.(historyWith(full));
  writeEvent(full);
  return full;
}
