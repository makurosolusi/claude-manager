// The projects whose documents and tasks are read.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { projectRootOf } from "../host/pins.ts";
import { pathEnv } from "../server/project.env.ts";
import { describeProject } from "../server/project.path.ts";
import { memoryKey } from "./memory.index.ts";

export interface Project { key: string; root: string; documents: boolean }

/** The shown projects of the folders, each once by key; `each` runs after every folder, to let the pages in. */
export async function memoryProjects(
  folders: readonly string[],
  shown: (folder: string) => boolean,
  fail: (what: string, err: Error) => void,
  each: () => Promise<void>,
): Promise<Map<string, Project>> {
  const out = new Map<string, Project>();
  const env = { ...pathEnv(), home: process.env.HOME || homedir() };
  for (const cwd of folders) {
    try {
      const root = projectRootOf(cwd);
      if (!existsSync(cwd) || !shown(cwd) || !shown(root)) continue;
      const key = memoryKey(cwd);
      // A linked worktree holds a copy of its project's documents: only its tasks are its own.
      if (!out.has(key)) out.set(key, { key, root, documents: describeProject(root, env).kind !== "worktree" });
    } catch (err) {
      fail(`project ${cwd}`, err as Error);
    }
    await each();
  }
  return out;
}
