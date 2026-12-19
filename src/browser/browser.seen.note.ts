import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { seenDir } from "./browser.paths.ts";

// The note the PreToolUse hook leaves for an allowed Playwright test run, so the process scan (browser.seen.ts) can say
// which worker started a browser it finds. node:fs only: this runs on the hook's hot path.

export interface SeenNote {
  /** Claude session id of the call. */
  session: string | null;
  /** The worker type (tester, reviewer...), null for the main session. */
  agentType: string | null;
  cwd: string | null;
  /** When the hook saw the call (epoch ms). */
  at: number;
  /** The hook's parent pid: the claude process (or its shell) the browser will descend from. */
  ppid: number;
}

/** Notes older than this say nothing about a browser found now. */
export const NOTE_MAX_AGE_MS = 30 * 60_000;
/** Past this size the file keeps only its newest half. */
const NOTES_MAX_BYTES = 64 * 1024;
const FIELD_MAX = 200;

export const notesFile = () => join(seenDir(), "notes.jsonl");

const text = (v: unknown) => (typeof v === "string" && v ? v.slice(0, FIELD_MAX) : null);

/** Appends one note; trims the file to its newest half once it passes NOTES_MAX_BYTES. */
export function writeSeenNote(input: { session_id?: unknown; agent_type?: unknown; cwd?: unknown }, ppid: number, now: number = Date.now()): void {
  const note: SeenNote = { session: text(input.session_id), agentType: text(input.agent_type), cwd: text(input.cwd), at: now, ppid };
  mkdirSync(seenDir(), { recursive: true });
  appendFileSync(notesFile(), `${JSON.stringify(note)}\n`);
  if ((statSync(notesFile(), { throwIfNoEntry: false })?.size ?? 0) <= NOTES_MAX_BYTES) return;
  const lines = readFileSync(notesFile(), "utf8").split("\n").filter(Boolean);
  writeFileSync(notesFile(), `${lines.slice(Math.floor(lines.length / 2)).join("\n")}\n`);
}

/** The notes younger than NOTE_MAX_AGE_MS; a missing file is none, a bad line is skipped. */
export function readSeenNotes(now: number = Date.now()): SeenNote[] {
  let raw: string;
  try {
    raw = readFileSync(notesFile(), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`cannot read browser notes ${notesFile()}: ${(e as Error).message}`);
  }
  const out: SeenNote[] = [];
  for (const line of raw.split("\n")) {
    if (!line) continue;
    try {
      const n = JSON.parse(line) as SeenNote;
      if (typeof n.at === "number" && typeof n.ppid === "number" && now - n.at <= NOTE_MAX_AGE_MS) out.push(n);
    } catch {
      continue; // a half-written line from a concurrent hook; the next note is whole
    }
  }
  return out;
}
