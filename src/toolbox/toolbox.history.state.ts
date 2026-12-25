import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { atomicWrite } from "../server/workspace.atomic.ts";
import { listVersions, refuseLink, toolDir } from "./store.paths.ts";

// The host keeps the hash of each tool's history after its own last write, outside the store. Every history write by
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

function state(): Record<string, string> {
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

function historyHash(id: string): string | null {
  const file = join(toolDir(id), "history.jsonl");
  refuseLink(file);
  const bytes = read(file);
  return bytes ? new Bun.CryptoHasher("sha256").update(bytes).digest("hex") : null;
}

/** An id such as `constructor` must not find what every object has. */
function knownHash(id: string): string | undefined {
  const all = state();
  return Object.hasOwn(all, id) ? all[id] : undefined;
}

/** Why the tool's history cannot be trusted, else null. A tool the host never wrote is not trusted. */
export function historyProblem(id: string): string | null {
  const known = knownHash(id);
  if (known !== undefined && historyHash(id) === known) return null;
  return `tool ${id} was changed without the app, or the app did not make it, so it is not used.`;
}

/** The one place the host writes a tool's history: checks it first (a tool not there yet passes), writes, notes the hash. */
export function recordHistory<T>(id: string, write: () => T): T {
  const fresh = knownHash(id) === undefined &&historyHash(id) === null && listVersions(id).length === 0;
  const problem = fresh ? null : historyProblem(id);
  if (problem) throw new Error(problem);
  const result = write();
  const hash = historyHash(id);
  if (!hash) throw new Error(`tool ${id}: its history is missing after writing it`);
  const file = historyStatePath();
  assertTestWriteSafe(file);
  atomicWrite(file, Buffer.from(JSON.stringify({ ...state(), [id]: hash })), { mode: 0o600 });
  return result;
}
