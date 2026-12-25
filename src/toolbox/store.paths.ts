import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";

export const ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;

export const toolboxDir = () => join(appDir(), "toolbox");

export function toolDir(id: string): string {
  if (!ID_RE.test(id)) throw new Error(`bad tool id ${JSON.stringify(id.slice(0, 60))}: use 2 to 40 of a-z, 0-9 and "-"`);
  const dir = join(toolboxDir(), id);
  refuseLink(toolboxDir());
  refuseLink(dir);
  return dir;
}

export const versionsDir = (id: string) => {
  const dir = join(toolDir(id), "versions");
  refuseLink(dir);
  return dir;
};

export function versionDir(id: string, version: number): string {
  if (!Number.isSafeInteger(version) || version < 1) throw new Error(`${id}: bad version number ${version}`);
  const dir = join(versionsDir(id), String(version));
  refuseLink(dir);
  return dir;
}

/** A link could point the store anywhere; a missing path is fine. */
export function refuseLink(path: string): void {
  try {
    if (lstatSync(path).isSymbolicLink()) throw new Error(`${path} is a symbolic link; the toolbox does not follow links`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

function names(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`cannot list ${dir}`, { cause: err });
  }
}

export const listTools = (): string[] => names(toolboxDir()).filter((n) => ID_RE.test(n)).sort();

/** Version numbers that have a folder, ascending. */
export const listVersions = (id: string): number[] =>
  names(versionsDir(id)).filter((n) => /^[1-9]\d*$/.test(n)).map(Number).sort((a, b) => a - b);
