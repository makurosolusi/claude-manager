import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

// The macOS folders behind a privacy (TCC) prompt that doctor and the alert name. Lexical only: it never touches the disk.

export type Area = "documents" | "desktop" | "downloads";
export const AREAS: readonly Area[] = ["documents", "desktop", "downloads"];
/** Folder name under the home folder. */
const FOLDER: Record<Area, string> = { documents: "Documents", desktop: "Desktop", downloads: "Downloads" };

/** The folder of `area` under `home`. */
export const areaPath = (area: Area, home: string = homedir()): string => join(home, FOLDER[area]);

/** The protected area `p` is, or is inside; null for any other path. */
export function areaOf(p: string, home: string = homedir()): Area | null {
  const full = resolve(p);
  return AREAS.find((a) => full === areaPath(a, home) || full.startsWith(areaPath(a, home) + sep)) ?? null;
}
