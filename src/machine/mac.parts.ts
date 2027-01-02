// Known parts of macOS, so the Machine card can name them in plain words instead of by program (docs/plans/machine-card-t2783.md).
import { basename } from "node:path";

export type MacPart = "screen-sharing" | "display" | "spotlight" | "photos" | "updates" | "icloud" | "backup" | "security";

const PROGRAMS: Record<MacPart, readonly string[]> = {
  "screen-sharing": ["ScreensharingAgent", "screensharingd", "replayd", "SSMenuAgent", "ScreenSharingSubscriber"],
  display: ["WindowServer"],
  spotlight: ["mds", "mds_stores", "mdworker", "mdworker_shared", "corespotlightd", "spotlightknowledged", "mdbulkimport"],
  photos: ["mediaanalysisd", "mediaanalysisd-access", "photoanalysisd", "photolibraryd"],
  updates: ["softwareupdated", "mobileassetd", "installd", "system_installd"],
  icloud: ["bird", "cloudd", "syncdefaultsd", "fileproviderd"],
  backup: ["backupd", "backupd-helper"],
  security: ["XprotectService", "syspolicyd", "trustd", "transparencyd"],
};
const BY_NAME = new Map(Object.entries(PROGRAMS).flatMap(([part, names]) => names.map((name) => [name, part as MacPart] as const)));
/** One program per kind of malware, all named alike. */
const REMEDIATOR = "XProtectRemediator";
/** Only macOS's own folders: a program of the user's with such a name keeps it. */
const SYSTEM_DIRS = ["/System/", "/usr/libexec/", "/usr/sbin/"];

/** The part of macOS a program belongs to, by its path; null for everything else. */
export function macPart(path: string): MacPart | null {
  if (!SYSTEM_DIRS.some((dir) => path.startsWith(dir))) return null;
  const name = basename(path);
  return BY_NAME.get(name) ?? (name.startsWith(REMEDIATOR) ? "security" : null);
}
