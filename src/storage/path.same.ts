import { statSync } from "node:fs";
import { neverLookUp } from "./path.real.ts";

/**
 * True when `a` and `b` name one folder: equal text, or equal but for letter case on a disk that folds case (same device
 * and inode). Only such a pair is looked at; a never-look-up path, a missing folder and any error answer false.
 */
export function sameFolder(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.toLowerCase() !== b.toLowerCase() || neverLookUp(a) || neverLookUp(b)) return false;
  try {
    const x = statSync(a, { bigint: true });
    const y = statSync(b, { bigint: true });
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false; // missing or unreadable: not known to be one folder, so the two stay apart
  }
}
