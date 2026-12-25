import { appendFileSync, chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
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
    if (!id || line.id === id) out.push(line);
  }
  return out;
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

/** Removes a run's code and scratch project; its work folder stays. */
export function removeRunCode(dir: string): void {
  for (const name of ["tool", "project"]) rmSync(join(dir, name), { recursive: true, force: true });
}

/**
 * Removes run folders older than a day, and code a crash left behind. Only plain folders directly in `.runs` are
 * entered and `rm` never follows a link. A folder that cannot be removed is reported and left.
 */
export function sweepRuns(active: ReadonlySet<string> = new Set(), log: (line: string) => void = console.error, now = Date.now()): void {
  const root = runsDir();
  refuseLink(toolboxDir());
  refuseLink(root);
  let names: string[];
  try {
    names = readdirSync(root);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error(`cannot list ${root}`, { cause: err });
  }
  for (const name of names) {
    if (active.has(name)) continue;
    const dir = join(root, name);
    assertTestWriteSafe(dir);
    try {
      const info = lstatSync(dir);
      if (!info.isDirectory()) continue;
      if (now - info.mtimeMs > WORK_TTL_MS) rmSync(dir, { recursive: true, force: true });
      else removeRunCode(dir);
    } catch (err) {
      log(`toolbox: could not clean the run folder ${dir}: ${(err as Error).message}`);
    }
  }
}
