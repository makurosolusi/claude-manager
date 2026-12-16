import { join } from "node:path";
import { importedChanged, type Aliases } from "./test.imports.ts";

/**
 * The files among `candidates` (relative paths) that import one of `targets` (absolute paths) directly. Used one level at a
 * time: the modules that import a changed file, then the tests that import those modules.
 */
export function importersOf(root: string, targets: Set<string>, candidates: string[], aliases: Aliases): string[] {
  return candidates.filter((f) => !targets.has(join(root, f)) && importedChanged(join(root, f), root, targets, aliases).length > 0);
}
