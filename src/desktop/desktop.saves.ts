import { home } from "../app.paths.ts";

// Where a file given to an Open or Save window lies. Judged by the path as text: the disk is not read, so links are not followed. Pure but for the home folder.

const OURS = ["/.claude", "/.claude-manager"];
/** Outside the home folder, as `plain` writes them: without /private. */
const FREE = ["/volumes", "/tmp", "/var/folders"];
/** In ~/Library: iCloud Drive and the other clouds. */
const CLOUDS = ["/library/mobile documents", "/library/cloudstorage"];

const isIn = (path: string, dirs: string[]): boolean => dirs.some((d) => path === d || path.startsWith(`${d}/`));

/** From /, without "." and ".." and double slashes, in lower case and without the other names macOS has for the same place. */
function plain(path: string): string {
  const parts: string[] = [];
  for (const part of path.replace(/\p{Default_Ignorable_Code_Point}/gu, "").normalize("NFC").toLowerCase().normalize("NFC").split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return `/${parts.join("/")}`.replace(/^\/system\/volumes\/data(?=\/)/, "").replace(/^\/private(?=\/(?:tmp|var)(?:\/|$))/, "");
}

/** never: the settings of Claude Code and claude-manager. ask: a place that programs read or run by themselves, such as ~/Library or ~/.ssh. */
export function pathRule(path: string): "never" | "ask" | "go" {
  const own = plain(home());
  let p = plain(path.replace(/^~(?=\/|$)/, () => home()));
  // The start disk is also at /Volumes/<its name>.
  const onDisk = p.replace(/^\/volumes\/[^/]+(?=\/)/, "");
  if (isIn(onDisk, [own])) p = onDisk;
  const inHome = isIn(p, [own]);
  const rest = inHome ? p.slice(own.length) : p;
  if (inHome && isIn(rest, OURS)) return "never";
  if (rest.includes("/.")) return "ask";
  if (inHome) return isIn(rest, ["/library"]) && !isIn(rest, CLOUDS) ? "ask" : "go";
  return isIn(p, FREE) ? "go" : "ask";
}
