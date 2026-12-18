import { CliError } from "../cli.error.ts";

// Nested set and delete inside a parsed settings object, for dot-path keys like `sandbox.enabled`.

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Sets `path` to `value`, creating parent objects; 409 when a parent exists but is not an object (never overwritten). */
export function setAt(obj: Record<string, unknown>, path: string[], value: unknown): void {
  let at = obj;
  for (const part of path.slice(0, -1)) {
    const next = Object.hasOwn(at, part) ? at[part] : undefined;
    if (next === undefined) at[part] = {};
    else if (!isObj(next)) throw new CliError(`${path.join(".")}: "${part}" is not an object in this file; edit the file by hand`, 1, "conflict");
    at = at[part] as Record<string, unknown>;
  }
  at[path[path.length - 1]!] = value;
}

/** Deletes `path` and the parent objects that become empty by it; a missing path is a no-op. */
export function deleteAt(obj: Record<string, unknown>, path: string[]): void {
  const parents: Record<string, unknown>[] = [obj];
  for (const part of path.slice(0, -1)) {
    const next = Object.hasOwn(parents[parents.length - 1]!, part) ? parents[parents.length - 1]![part] : undefined;
    if (!isObj(next)) return;
    parents.push(next);
  }
  delete parents[parents.length - 1]![path[path.length - 1]!];
  for (let i = parents.length - 1; i > 0 && Object.keys(parents[i]!).length === 0; i--) delete parents[i - 1]![path[i - 1]!];
}
