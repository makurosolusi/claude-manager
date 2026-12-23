import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { localDate } from "../config/config.smart.ts";
import type { Cause, Numbers } from "./token.watch.ts";

// What the token watch found (`token-watch.json`): written by the host (host/token.tick.ts), read by the agent-launch hook,
// which then holds the finding's project to the cheaper model until midnight. Kept light: the hook imports it.

export interface Finding {
  project: string;
  /** Local date; the saving ends with it. */
  day: string;
  /** ISO time it was found. */
  at: string;
  cause: Cause;
  numbers: Numbers;
  done: string;
  /** The project's manager got the note. */
  told: boolean;
}

export const findingsPath = () => join(appDir(), "token-watch.json");

/** A worktree of a project counts as the project. */
export const projectOf = (cwd: string): string => cwd.replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/, "");

/** The kept findings; none before the first one. Throws for a file that can't be read or understood. */
export function readFindings(): Finding[] {
  try {
    const list: unknown = JSON.parse(readFileSync(findingsPath(), "utf8"));
    if (!Array.isArray(list)) throw new Error("not a list");
    return list as Finding[];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`read ${findingsPath()}: ${(err as Error).message}`, { cause: err });
  }
}

/** True while `cwd` lies in a project with a finding of today. */
export function saverOn(cwd: string, now: number): boolean {
  const day = localDate(new Date(now));
  const at = projectOf(cwd);
  return readFindings().some((f) => f.day === day && (at === f.project || at.startsWith(`${f.project}/`) || at.startsWith(`${f.project}\\`)));
}
