import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { maskText } from "../claude/secret.mask.ts";
import { atomicWrite } from "../server/workspace.atomic.ts";
import { refuseLink, toolboxDir } from "./store.paths.ts";

// What ran: `toolbox/runs.jsonl` (a start and an end line per run) and the private folders under `toolbox/.runs`.

export const RUNS_MAX_BYTES = 1_000_000;
const ARGS_MAX = 500;
/** How long a run's work folder stays for the agent to read. */
export const WORK_TTL_MS = 24 * 3600_000;

export const runsLog = () => join(toolboxDir(), "runs.jsonl");
export const runsDir = () => join(toolboxDir(), ".runs");

export interface RunLine {
  at: string;
  runId: string;
  phase: "start" | "end";
  verb?: "run" | "test";
  id: string;
  version: number;
  session?: string;
  managerId?: string;
  agentType?: string;
  agentId?: string;
  project?: string;
  args?: string;
  ok?: boolean;
  exitCode?: number;
  ms?: number;
  timedOut?: boolean;
  refused?: string;
  /** With `refused`: the tool had already started. */
  ran?: true;
  /** The host went away before the run ended; the next one wrote this line. */
  interrupted?: true;
  /** How many of its processes could not be ended; `true` for some, in a test whose output is hidden. */
  survivors?: number | true;
}

/** The tool's arguments as one masked, short text. */
export const maskArgs = (args: string[]): string => maskText(args.join(" ")).text.slice(0, ARGS_MAX);

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw new Error(`cannot read ${file}`, { cause: err });
  }
}

/** Appends one line; over the size limit the older half goes. */
export function appendRun(line: RunLine): void {
  const file = runsLog();
  refuseLink(toolboxDir());
  refuseLink(file);
  assertTestWriteSafe(file);
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
    const text = readText(file);
    if (Buffer.byteLength(text) <= RUNS_MAX_BYTES) return;
    const lines = text.split("\n").filter(Boolean);
    let keep = lines.length;
    for (let size = 0; keep > 0 && (size += Buffer.byteLength(lines[keep - 1]!) + 1) <= RUNS_MAX_BYTES / 2; ) keep--;
    atomicWrite(file, Buffer.from(lines.slice(keep).map((l) => `${l}\n`).join("")), { mode: 0o600 });
  } catch (err) {
    throw new Error(`run ${line.runId}: could not record its ${line.phase} in ${file}: ${(err as Error).message}`, { cause: err });
  }
}

/** Every readable line, oldest first; of one tool when `id` is given. */
export function readRuns(id?: string): RunLine[] {
  const out: RunLine[] = [];
  for (const text of readText(runsLog()).split("\n")) {
    if (!text) continue;
    let line: RunLine;
    try {
      line = JSON.parse(text);
    } catch (err) {
      if (err instanceof SyntaxError) continue; // a line cut off by a crash
      throw err;
    }
    if (line && (!id || line.id === id)) out.push(line);
  }
  return out;
}

/**
 * When each tool was last run or tested, and since when the log misses nothing: the first line after the last damaged
 * one, as a cut log keeps its newest lines whole. Infinity when that is not known, also without a log: one never
 * written and one somebody removed look the same.
 */
export function readUses(): { since: number; last: Map<string, number> } {
  const file = runsLog();
  refuseLink(toolboxDir());
  refuseLink(file);
  let since = Infinity;
  const last = new Map<string, number>();
  for (const text of readText(file).split("\n")) {
    if (!text) continue;
    let line: Partial<RunLine> | null = null;
    try {
      line = JSON.parse(text);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err; // a damaged line is judged below
    }
    const at = Date.parse(line?.at ?? "");
    if (typeof line?.id !== "string" || Number.isNaN(at)) {
      since = Infinity;
      continue;
    }
    if (since === Infinity) since = at;
    last.set(line.id, Math.max(at, last.get(line.id) ?? 0));
  }
  return { since, last };
}

/** The start lines that have no end line, by run. */
export function openRuns(): Map<string, RunLine> {
  const open = new Map<string, RunLine>();
  for (const line of readRuns()) {
    if (line.phase === "start") open.set(line.runId, line);
    else open.delete(line.runId);
  }
  return open;
}

/** The private folder of one run. */
export function makeRunDir(runId: string): string {
  const root = runsDir();
  refuseLink(toolboxDir());
  refuseLink(root);
  const dir = join(root, runId);
  assertTestWriteSafe(dir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}

/** In a run's folder: the work folders of a test whose output is hidden. They go with the code, also after a crash. */
export const HIDDEN_WORK = "hidden";

/** A tool can leave folders nobody may write in; what is in them could not be removed. */
function unlock(dir: string): void {
  chmodSync(dir, 0o700);
  for (const entry of readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) unlock(join(dir, entry.name));
}

function remove(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    unlock(dir);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Removes a run's code, scratch project and hidden work; an open work folder stays. */
export function removeRunCode(dir: string): void {
  for (const name of [HIDDEN_WORK, "project", "tool"]) remove(join(dir, name));
}

/** Why a clean-up failed, without the message: that can hold a file name the tool made up from what it read. */
export const codeOf = (err: unknown): string => (err as NodeJS.ErrnoException).code ?? "unknown error";

// While a run's processes may live, its folder holds the path of their mark (see confine.survivors.ts).
const markFile = (dir: string) => join(dir, "mark");

export const saveMark = (dir: string, mark: string): void => writeFileSync(markFile(dir), mark, { mode: 0o600 });
export const dropMark = (dir: string): void => rmSync(markFile(dir), { recursive: true, force: true });

function runNames(): string[] {
  const root = runsDir();
  refuseLink(toolboxDir());
  refuseLink(root);
  try {
    return readdirSync(root);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`cannot list ${root}`, { cause: err });
  }
}

/** The marks still saved, by run; empty text for one that is damaged. One that cannot be read now waits for the next host. */
export function savedMarks(log: (line: string) => void): Map<string, string> {
  const marks = new Map<string, string>();
  for (const name of runNames()) {
    const dir = join(runsDir(), name);
    try {
      if (!lstatSync(dir).isDirectory()) continue;
      marks.set(name, readFileSync(markFile(dir), "utf8"));
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code === "ENOENT") continue;
      log(`toolbox: could not read the mark in ${dir}: ${(err as Error).message}`);
      if (code === "EISDIR") marks.set(name, "");
    }
  }
  return marks;
}

/**
 * Removes run folders older than a day, and code a crash left behind; a folder with a mark waits until its processes
 * were looked for. Only plain folders directly in `.runs` are entered and `rm` never follows a link. A folder that
 * cannot be removed is reported and left.
 */
export function sweepRuns(active: ReadonlySet<string> = new Set(), log: (line: string) => void = console.error, now = Date.now()): void {
  for (const name of runNames()) {
    if (active.has(name)) continue;
    const dir = join(runsDir(), name);
    assertTestWriteSafe(dir);
    try {
      const info = lstatSync(dir);
      if (!info.isDirectory() || existsSync(markFile(dir))) continue;
      if (now - info.mtimeMs > WORK_TTL_MS) rmSync(dir, { recursive: true, force: true });
      else removeRunCode(dir);
    } catch (err) {
      log(`toolbox: could not clean the run folder ${dir}: ${codeOf(err)}`);
    }
  }
}
