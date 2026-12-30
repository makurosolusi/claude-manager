import { autoMarkerPath, readMarker, writeMarker } from "./update.auto.ts";
import type { HeldBackWhy } from "./update.offer.types.ts";

// The versions not offered on this computer again: they did not work here (`failed`), or the owner went back from them
// (`left`, also in `failed` so that 3.35.0, which knows only `failed`, does not take them again).

/** Why `version` is held back, or null when it may be offered. */
export function heldBackOf(version: string, path: string = autoMarkerPath()): HeldBackWhy | null {
  const m = readMarker(path);
  if (m.left?.includes(version)) return "left";
  return m.failed?.includes(version) ? "failed" : null;
}

/** The sentence for someone who asks to update to a held-back version. */
export const heldBackMessage = (version: string, why: HeldBackWhy): string => (why === "left" ? `You went back from ${version}` : `${version} did not work on this computer`);

/** Holds `version` back; the returned function takes out again exactly what this call added. */
export function holdBack(version: string, why: HeldBackWhy, path: string = autoMarkerPath()): () => void {
  const m = readMarker(path);
  const addFailed = !m.failed?.includes(version);
  const addLeft = why === "left" && !m.left?.includes(version);
  writeMarker({ ...m, failed: [...(m.failed ?? []), ...(addFailed ? [version] : [])], left: [...(m.left ?? []), ...(addLeft ? [version] : [])] }, path);
  return () => {
    const now = readMarker(path);
    writeMarker({ ...now, failed: (now.failed ?? []).filter((v) => !addFailed || v !== version), left: (now.left ?? []).filter((v) => !addLeft || v !== version) }, path);
  };
}

/** The owner wants `version` after all: out of both lists. */
export function allowAgain(version: string, path: string = autoMarkerPath()): void {
  const m = readMarker(path);
  writeMarker({ ...m, failed: (m.failed ?? []).filter((v) => v !== version), left: (m.left ?? []).filter((v) => v !== version) }, path);
}
