import { readFileSync, renameSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { atomicWrite } from "../server/workspace.atomic.ts";
import { readHistory, recordedSha, type Announce } from "./store.history.ts";
import { listVersions, refuseLink, toolDir, versionDir, versionsDir } from "./store.paths.ts";

// The host keeps the hash of each tool's history as of its own last write, outside the store. Every history write by
// the host goes through `recordHistory`. It is synchronous end to end, so two requests can never interleave inside it.

export const historyStatePath = () => join(appDir(), "toolbox-history.json");

/** Null when the file does not exist. */
function read(file: string): Buffer | null {
  try {
    return readFileSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`cannot read ${file}`, { cause: err });
  }
}

/** A write that was announced and not yet seen done: the hash before it (null for no file) and the one after it. */
interface Pending { was: string | null; next: string }
type Entry = string | Pending;

function state(): Record<string, Entry> {
  const file = historyStatePath();
  refuseLink(file);
  const bytes = read(file);
  if (!bytes) return {};
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch (err) {
    throw new Error(`cannot understand ${file}: ${(err as Error).message}`, { cause: err });
  }
}

function save(id: string, entry: Entry): void {
  const file = historyStatePath();
  assertTestWriteSafe(file);
  atomicWrite(file, Buffer.from(JSON.stringify({ ...state(), [id]: entry })), { mode: 0o600 });
}

const sha = (data: string | Buffer) => new Bun.CryptoHasher("sha256").update(data).digest("hex");

function history(id: string): { file: string; bytes: Buffer | null } {
  const file = join(toolDir(id), "history.jsonl");
  refuseLink(file);
  return { file, bytes: read(file) };
}

function historyHash(id: string): string | null {
  const { bytes } = history(id);
  return bytes && sha(bytes);
}

/** An id such as `constructor` must not find what every object has. */
function entryOf(id: string): Entry | undefined {
  const all = state();
  return Object.hasOwn(all, id) ? all[id] : undefined;
}

/** Why the tool's history cannot be trusted, else null. A tool the host never wrote is not trusted. */
export function historyProblem(id: string): string | null {
  const known = entryOf(id);
  const now = historyHash(id);
  if (typeof known === "object" ? now === known.was || now === known.next : known !== undefined && now === known) return null;
  return `tool ${id} was changed without the app, or the app did not make it, so it is not used.`;
}

/** A version whose "created" was never recorded would hide the good one before it: it is set aside, not deleted. */
function setAsideUnrecorded(id: string): void {
  const { events } = readHistory(id);
  for (const version of listVersions(id)) {
    if (recordedSha(events, version)) continue;
    const dir = versionDir(id, version);
    assertTestWriteSafe(dir);
    renameSync(dir, join(versionsDir(id), `.unrecorded-${version}-${crypto.randomUUID()}`));
  }
}

/**
 * Host only: ends an announced write that a crash or a full disk interrupted, by what the history holds now: as before
 * or as announced. The host's own half-written line is cut off; anything else stays as it is and is refused.
 * A failure is logged only, as the announced write stays valid until the next try.
 */
export function settleHistory(id: string): void {
  try {
    const known = entryOf(id);
    if (typeof known !== "object") return;
    const { file, bytes } = history(id);
    if (!bytes) return known.was === null ? setAsideUnrecorded(id) : undefined;
    const was = known.was ?? sha("");
    let now = sha(bytes);
    const whole = bytes.subarray(0, bytes.lastIndexOf("\n") + 1);
    if (now !== was && now !== known.next && sha(whole) === was) {
      assertTestWriteSafe(file);
      truncateSync(file, whole.length);
      now = was;
    }
    if (now === was) setAsideUnrecorded(id);
    if (now === was || now === known.next) save(id, now);
  } catch (err) {
    console.error(`toolbox: tool ${id}: could not settle its last history write: ${(err as Error).message}`);
  }
}

/**
 * The one place the host writes a tool's history: checks it first (a tool not there yet passes) and saves the hash the
 * file will have before `write` changes anything, so an interruption at any point leaves a history the host knows.
 */
export function recordHistory<T>(id: string, write: (announce: Announce) => T): T {
  settleHistory(id);
  const was = historyHash(id);
  const fresh = entryOf(id) === undefined && was === null && listVersions(id).length === 0;
  const problem = fresh ? null : historyProblem(id);
  if (problem) throw new Error(problem);
  let announced = false;
  try {
    const result = write((next) => {
      save(id, { was, next: sha(next) });
      announced = true;
    });
    if (!announced) throw new Error(`tool ${id}: its history was written without announcing it`);
    return result;
  } finally {
    settleHistory(id);
  }
}
