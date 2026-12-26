import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { assertAlias } from "./nodes.ssh.ts";

// The `Host` names of the owner's ssh config, to pick from when adding a remote. Names only: nothing else of the file
// leaves this module, and `Include` is not followed.

/** Most names offered; a longer list is no help to pick from. */
export const SSH_HOSTS_MAX = 50;

/** A bigger file is not a hand-written ssh config. */
export const SSH_CONFIG_MAX_BYTES = 256 * 1024;

const HOST_LINE = /^\s*host(?:\s*=\s*|\s+)(.+)$/i;
const WILDCARD = /[*?!]/;

const usable = (name: string): boolean => {
  if (WILDCARD.test(name)) return false;
  try {
    assertAlias(name);
    return true;
  } catch {
    return false; // not a name "Test connection" accepts, so it is not offered
  }
};

/** The plain `Host` names in `path`, in file order; a missing or unreadable file has none. */
export async function sshHostNames(path: string = join(process.env.HOME || homedir(), ".ssh", "config")): Promise<string[]> {
  let text: string;
  try {
    const info = await stat(path); // follows a link; a pipe or a device could be read for ever
    if (!info.isFile() || info.size > SSH_CONFIG_MAX_BYTES) return [];
    text = await Bun.file(path).text();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`read ssh host names: ${(err as NodeJS.ErrnoException).code ?? "failed"}`);
    return [];
  }
  const names = text.split("\n").flatMap((line) => {
    const words = HOST_LINE.exec(line.trimEnd())?.[1]?.split(/\s+/) ?? [];
    const comment = words.findIndex((w) => w.startsWith("#"));
    return (comment < 0 ? words : words.slice(0, comment)).map((w) => w.replace(/^"(.*)"$/, "$1")).filter(usable);
  });
  return [...new Set(names)].slice(0, SSH_HOSTS_MAX);
}
